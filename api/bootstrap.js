// GET /api/bootstrap -> tudo que a barra lateral precisa: grupos, canais,
// membros (com quem está online), quem está em cada sala de voz, não lidas,
// amigos (e pedidos), bloqueios, conversas diretas e quem está numa sala agora.
import { getSql } from '../lib/db.js';
import { route, send } from '../lib/http.js';
import { requireUser, publicUser, PROFILE_COLS, shownStatus, shownPresence } from '../lib/auth.js';

export default route({
  async GET(req, res) {
    const me = await requireUser(req);
    const sql = getSql();

    const [groups, channels, categories, members, voice, unread, rels, blocked, dms, active] = await sql.transaction([
      sql`select g.id, g.name, g.palette, g.owner_id, g.invite_code, m.role
          from groups g join group_members m on m.group_id = g.id and m.user_id = ${me.id}
          order by m.joined_at`,
      sql`select c.id, c.group_id, c.kind, c.name, c.topic, c.category_id
          from channels c join group_members m on m.group_id = c.group_id and m.user_id = ${me.id}
          order by c.position, c.created_at`,
      sql`select k.id, k.group_id, k.name
          from categories k join group_members m on m.group_id = k.group_id and m.user_id = ${me.id}
          order by k.position, k.created_at`,
      sql`select gm.group_id, u.id, u.handle, u.display_name, u.palette, u.is_guest, ${sql.unsafe(PROFILE_COLS)},
                 (u.last_seen_at > now() - interval '2 minutes') as online
          from group_members gm join users u on u.id = gm.user_id
          where gm.group_id in (select group_id from group_members where user_id = ${me.id})`,
      sql`select vp.user_id, vp.channel_id, vp.muted, vp.deaf
          from voice_presence vp
          join channels c on c.id = vp.channel_id
          join group_members m on m.group_id = c.group_id and m.user_id = ${me.id}
          where vp.updated_at > now() - interval '30 seconds'`,
      sql`select c.id as channel_id, count(msg.id)::int as n
          from channels c
          join group_members m on m.group_id = c.group_id and m.user_id = ${me.id}
          left join read_state r on r.channel_id = c.id and r.user_id = ${me.id}
          join messages msg on msg.channel_id = c.id
               and msg.created_at > coalesce(r.last_read_at, m.joined_at)
               and msg.author_id is distinct from ${me.id}
          where c.kind = 'text'
          group by c.id
          union all
          select c.id, count(msg.id)::int
          from dm_members d
          join channels c on c.id = d.channel_id
          left join read_state r on r.channel_id = c.id and r.user_id = ${me.id}
          join messages msg on msg.channel_id = c.id
               and msg.created_at > coalesce(r.last_read_at, c.created_at)
               and msg.author_id is distinct from ${me.id}
          where d.user_id = ${me.id}
          group by c.id`,
      // amizades e pedidos, com os dados da outra pessoa
      sql`select f.status, (f.requester_id = ${me.id}) as mine,
                 u.id, u.handle, u.display_name, u.palette, u.is_guest, ${sql.unsafe(PROFILE_COLS)},
                 (u.last_seen_at > now() - interval '2 minutes') as online
          from friendships f
          join users u on u.id = case when f.requester_id = ${me.id} then f.addressee_id else f.requester_id end
          where f.requester_id = ${me.id} or f.addressee_id = ${me.id}`,
      sql`select u.id, u.handle, u.display_name, u.palette, u.is_guest, ${sql.unsafe(PROFILE_COLS)}, false as online
          from blocks b join users u on u.id = b.blocked_id
          where b.blocker_id = ${me.id}`,
      // conversas diretas: com quem e quando foi a última mensagem
      sql`select c.id, u.id as with_id, u.handle, u.display_name, u.palette, u.is_guest, ${sql.unsafe(PROFILE_COLS)},
                 (u.last_seen_at > now() - interval '2 minutes') as online,
                 coalesce((select max(created_at) from messages where channel_id = c.id), c.created_at) as last_at
          from dm_members d
          join channels c on c.id = d.channel_id
          join dm_members o on o.channel_id = c.id and o.user_id <> ${me.id}
          join users u on u.id = o.user_id
          where d.user_id = ${me.id}
          order by last_at desc`,
      // amigos numa sala de voz agora; nome da sala só se eu também estou no grupo
      sql`select vp.user_id, c.id as channel_id,
                 case when gm.user_id is not null then c.name end as room,
                 case when gm.user_id is not null then g.name end as group_name,
                 case when gm.user_id is not null then g.id end as group_id
          from voice_presence vp
          join friendships f on f.status = 'accepted'
               and ((f.requester_id = ${me.id} and f.addressee_id = vp.user_id)
                 or (f.addressee_id = ${me.id} and f.requester_id = vp.user_id))
          join channels c on c.id = vp.channel_id
          join groups g on g.id = c.group_id
          left join group_members gm on gm.group_id = g.id and gm.user_id = ${me.id}
          where vp.updated_at > now() - interval '30 seconds'`,
    ]);

    const toUser = (r) => ({
      name: r.display_name, handle: r.handle, pal: r.palette, guest: r.is_guest,
      about: r.about || '', banner: r.banner ?? null,
      status: shownStatus(r.online, r.presence), presence: shownPresence(r.online, r.presence),
    });
    const users = {};
    const membersByGroup = {};
    for (const r of members) {
      users[r.id] = toUser(r);
      (membersByGroup[r.group_id] ||= []).push(r.id);
    }
    const addUser = (r) => {
      users[r.id] ||= toUser(r);
    };
    const friends = {};
    for (const r of rels) {
      addUser(r);
      friends[r.id] = r.status === 'accepted' ? 'friend' : r.mine ? 'outgoing' : 'incoming';
    }
    for (const r of blocked) { addUser(r); friends[r.id] = 'blocked'; }
    for (const r of dms) addUser({ ...r, id: r.with_id });

    const occupants = {};
    const voiceState = {};
    for (const v of voice) {
      (occupants[v.channel_id] ||= []).push(v.user_id);
      voiceState[v.user_id] = { muted: v.muted, deaf: v.deaf };
    }

    send(res, 200, {
      me: publicUser(me),
      users,
      voiceState,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        pal: g.palette,
        owner: g.owner_id,
        invite: g.invite_code,
        members: membersByGroup[g.id] || [],
        categories: categories.filter((k) => k.group_id === g.id).map((k) => ({ id: k.id, name: k.name })),
        channels: channels.filter((c) => c.group_id === g.id).map((c) => ({
          id: c.id,
          type: c.kind,
          name: c.name,
          topic: c.topic,
          category: c.category_id || null,
          occupants: occupants[c.id] || [],
        })),
      })),
      unread: Object.fromEntries(unread.map((u) => [u.channel_id, Math.min(u.n, 99)])),
      friends,
      dms: dms.map((d) => ({ id: d.id, with: d.with_id, lastAt: new Date(d.last_at).getTime() })),
      activeNow: active.map((a) => ({ user: a.user_id, room: a.room, group: a.group_name, groupId: a.group_id, channelId: a.room ? a.channel_id : null })),
    });
  },
});
