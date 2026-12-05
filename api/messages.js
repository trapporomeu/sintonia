// GET    /api/messages?channel=ID              -> últimas 100 mensagens (e marca o canal como lido)
// GET    /api/messages?channel=ID&before=MSG   -> as 100 anteriores a uma mensagem (histórico)
// GET    /api/messages?channel=ID&q=texto&from=nome -> busca (até 50, mais novas primeiro)
// GET    /api/messages?image=ID                -> imagem de uma mensagem (data URL)
// POST   /api/messages { channelId, body, image?, replyTo? }
// PATCH  /api/messages { id, pinned }  ou  { id, body }  (editar: só quem escreveu)
// DELETE /api/messages?id=ID              -> só quem escreveu ou o dono do grupo
// Vale para canais de grupo e para conversas diretas (canal do tipo 'dm').
import { getSql } from '../lib/db.js';
import { route, send, readJson, query, uuid, HttpError } from '../lib/http.js';
import { requireUser, requireChannelAccess, assertNotBlocked } from '../lib/auth.js';

const PAGE = 100;

function shape(m, reactions) {
  return {
    id: m.id,
    author: m.author_id,
    text: m.body,
    hasImage: m.has_image,
    replyTo: m.reply_to,
    pinned: m.pinned,
    ts: new Date(m.created_at).getTime(),
    edited: m.edited_at ? new Date(m.edited_at).getTime() : null,
    reactions: reactions[m.id] || {},
  };
}

async function messageWithAccess(sql, userId, id) {
  const [m] = await sql`
    select msg.id, msg.author_id, msg.channel_id, g.owner_id
    from messages msg
    join channels c on c.id = msg.channel_id
    left join groups g on g.id = c.group_id
    where msg.id = ${id}
      and (exists (select 1 from group_members gm where gm.group_id = c.group_id and gm.user_id = ${userId})
        or exists (select 1 from dm_members d where d.channel_id = c.id and d.user_id = ${userId}))`;
  if (!m) throw new HttpError(404, 'not_found', 'Mensagem não encontrada.');
  return m;
}

export default route({
  async GET(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const q = query(req);

    if (q.get('image')) {
      const m = await messageWithAccess(sql, me.id, uuid(q.get('image')));
      const [row] = await sql`select image_data from messages where id = ${m.id}`;
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return send(res, 200, { image: row.image_data }, { 'Cache-Control': 'private, max-age=86400' });
    }

    const channelId = uuid(q.get('channel'), 'canal');
    await requireChannelAccess(me.id, channelId);
    const COLS = sql.unsafe('id, author_id, body, image_data is not null as has_image, reply_to, pinned, created_at, edited_at');

    let rows;
    let search = false;
    const term = (q.get('q') || '').trim().slice(0, 100);
    const from = (q.get('from') || '').trim().toLowerCase().replace(/^@/, '').slice(0, 40);
    if (term || from) {
      // Busca no histórico inteiro do canal; "de:nome" filtra pelo autor
      search = true;
      const escLike = (v) => v.replace(/[\\%_]/g, (c) => '\\' + c);
      const like = '%' + escLike(term) + '%';
      const fromLike = escLike(from) + '%';
      rows = await sql`
        select ${COLS} from messages m
        where channel_id = ${channelId}
          and (${term} = '' or body ilike ${like})
          and (${from} = '' or author_id in (
                select id from users where handle = ${from} or lower(display_name) like ${fromLike}))
        order by created_at desc limit 50`;
      rows.reverse();
    } else if (q.get('before')) {
      const before = uuid(q.get('before'), 'mensagem');
      rows = await sql`
        select * from (
          select ${COLS} from messages
          where channel_id = ${channelId}
            and created_at < (select created_at from messages where id = ${before} and channel_id = ${channelId})
          order by created_at desc limit ${PAGE}
        ) t order by created_at`;
    } else {
      [rows] = await sql.transaction([
        sql`select * from (
              select ${COLS} from messages where channel_id = ${channelId}
              order by created_at desc limit ${PAGE}
            ) t order by created_at`,
        sql`insert into read_state (user_id, channel_id, last_read_at) values (${me.id}, ${channelId}, now())
            on conflict (user_id, channel_id) do update set last_read_at = now()`,
      ]);
    }

    const ids = rows.map((m) => m.id);
    const reacts = ids.length ? await sql`
      select r.message_id, r.emoji, array_agg(r.user_id order by r.created_at) as users
      from reactions r where r.message_id = any(${ids}::uuid[])
      group by r.message_id, r.emoji` : [];

    const reactions = {};
    for (const r of reacts) (reactions[r.message_id] ||= {})[r.emoji] = r.users;
    send(res, 200, {
      messages: rows.map((m) => shape(m, reactions)),
      more: !search && rows.length === PAGE,
    });
  },

  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    const channelId = uuid(body.channelId, 'canal');
    const channel = await requireChannelAccess(me.id, channelId);
    if (channel.kind === 'voice') throw new HttpError(400, 'invalid', 'Salas de voz não recebem mensagens.');
    if (channel.kind === 'dm') await assertNotBlocked(me.id, channelId);

    const text = typeof body.body === 'string' ? body.body.trim() : '';
    const image = typeof body.image === 'string' && body.image.startsWith('data:image/') ? body.image : null;
    if (!text && !image) throw new HttpError(400, 'invalid', 'Mensagem vazia.');
    if (text.length > 4000) throw new HttpError(400, 'invalid', 'Mensagem longa demais (máximo 4000 caracteres).');
    if (image && image.length > 1_500_000) throw new HttpError(413, 'too_large', 'Imagem grande demais.');
    const replyTo = body.replyTo ? uuid(body.replyTo, 'resposta') : null;

    const [m] = await sql`
      insert into messages (channel_id, author_id, body, image_data, reply_to)
      values (${channelId}, ${me.id}, ${text}, ${image},
              (select id from messages where id = ${replyTo} and channel_id = ${channelId}))
      returning id, author_id, body, image_data is not null as has_image, reply_to, pinned, created_at, edited_at`;
    await sql`insert into read_state (user_id, channel_id, last_read_at) values (${me.id}, ${channelId}, now())
              on conflict (user_id, channel_id) do update set last_read_at = now()`;
    send(res, 201, { message: shape(m, {}) });
  },

  async PATCH(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    const m = await messageWithAccess(sql, me.id, uuid(body.id));
    if (typeof body.body === 'string') {
      if (m.author_id !== me.id) throw new HttpError(403, 'forbidden', 'Só quem escreveu pode editar.');
      const text = body.body.trim();
      if (!text) throw new HttpError(400, 'invalid', 'Mensagem vazia.');
      if (text.length > 4000) throw new HttpError(400, 'invalid', 'Mensagem longa demais (máximo 4000 caracteres).');
      const [row] = await sql`update messages set body = ${text}, edited_at = now() where id = ${m.id} returning edited_at`;
      return send(res, 200, { ok: true, edited: new Date(row.edited_at).getTime() });
    }
    await sql`update messages set pinned = ${!!body.pinned} where id = ${m.id}`;
    send(res, 200, { ok: true });
  },

  async DELETE(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const m = await messageWithAccess(sql, me.id, uuid(query(req).get('id')));
    if (m.author_id !== me.id && m.owner_id !== me.id) {
      throw new HttpError(403, 'forbidden', 'Só quem escreveu (ou o dono do grupo) pode apagar.');
    }
    await sql`delete from messages where id = ${m.id}`;
    send(res, 200, { ok: true });
  },
});
