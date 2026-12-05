// POST /api/friends { action, ... }
//   request  { handle }  -> pede amizade pelo nome de usuário (se a pessoa já
//                           tinha pedido, vira amizade na hora)
//   accept   { userId }  -> aceita um pedido recebido
//   decline  { userId }  -> recusa um pedido recebido
//   cancel   { userId }  -> cancela um pedido que você mandou
//   remove   { userId }  -> desfaz a amizade
//   block    { userId }  -> bloqueia (e desfaz amizade ou pedido)
//   unblock  { userId }
//   dm       { userId }  -> abre (ou cria) a conversa direta -> { channelId }
// A lista de amigos e conversas vem junto do GET /api/bootstrap.
import { getSql } from '../lib/db.js';
import { route, send, readJson, uuid, HttpError } from '../lib/http.js';
import { requireUser } from '../lib/auth.js';

async function blockedBetween(sql, a, b) {
  const rows = await sql`
    select 1 from blocks
    where (blocker_id = ${a} and blocked_id = ${b}) or (blocker_id = ${b} and blocked_id = ${a})`;
  return rows.length > 0;
}

async function userExists(sql, id) {
  const rows = await sql`select id from users where id = ${id}`;
  if (!rows[0]) throw new HttpError(404, 'not_found', 'Usuário não encontrado.');
}

export default route({
  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    const action = body.action;

    if (action === 'request') {
      const handle = typeof body.handle === 'string' ? body.handle.trim().replace(/^@/, '').toLowerCase() : '';
      if (!handle) throw new HttpError(400, 'invalid', 'Digite o nome de usuário.');
      if (me.is_guest) throw new HttpError(403, 'guest', 'Visitantes não adicionam amigos. Crie usuário e senha no seu perfil.');
      const [other] = await sql`select id, display_name from users where handle = ${handle}`;
      if (!other) throw new HttpError(404, 'not_found', `Ninguém com o usuário @${handle}. Confira se digitou certo.`);
      if (other.id === me.id) throw new HttpError(400, 'self', 'Esse é você.');
      if (await blockedBetween(sql, me.id, other.id)) throw new HttpError(403, 'blocked', 'Não dá para adicionar essa pessoa.');

      const [rel] = await sql`
        select requester_id, status from friendships
        where (requester_id = ${me.id} and addressee_id = ${other.id})
           or (requester_id = ${other.id} and addressee_id = ${me.id})`;
      if (rel?.status === 'accepted') throw new HttpError(409, 'already_friends', `Você e ${other.display_name} já são amigos.`);
      if (rel && rel.requester_id === me.id) throw new HttpError(409, 'already_sent', 'Pedido já enviado. Agora é esperar.');
      if (rel) {
        await sql`update friendships set status = 'accepted'
                  where requester_id = ${other.id} and addressee_id = ${me.id}`;
        return send(res, 200, { status: 'friend', userId: other.id });
      }
      await sql`insert into friendships (requester_id, addressee_id) values (${me.id}, ${other.id})`;
      return send(res, 201, { status: 'outgoing', userId: other.id });
    }

    const userId = uuid(body.userId, 'usuário');
    if (userId === me.id) throw new HttpError(400, 'self', 'Esse é você.');

    if (action === 'accept') {
      const rows = await sql`
        update friendships set status = 'accepted'
        where requester_id = ${userId} and addressee_id = ${me.id} and status = 'pending'
        returning 1`;
      if (!rows.length) throw new HttpError(404, 'not_found', 'Pedido não encontrado.');
      return send(res, 200, { status: 'friend' });
    }

    if (action === 'decline' || action === 'cancel' || action === 'remove') {
      const rows = action === 'decline'
        ? await sql`delete from friendships where requester_id = ${userId} and addressee_id = ${me.id} and status = 'pending' returning 1`
        : action === 'cancel'
          ? await sql`delete from friendships where requester_id = ${me.id} and addressee_id = ${userId} and status = 'pending' returning 1`
          : await sql`delete from friendships
                      where status = 'accepted'
                        and ((requester_id = ${me.id} and addressee_id = ${userId})
                          or (requester_id = ${userId} and addressee_id = ${me.id}))
                      returning 1`;
      if (!rows.length) throw new HttpError(404, 'not_found', 'Nada para desfazer.');
      return send(res, 200, { status: null });
    }

    if (action === 'block') {
      await userExists(sql, userId);
      await sql.transaction([
        sql`delete from friendships
            where (requester_id = ${me.id} and addressee_id = ${userId})
               or (requester_id = ${userId} and addressee_id = ${me.id})`,
        sql`insert into blocks (blocker_id, blocked_id) values (${me.id}, ${userId}) on conflict do nothing`,
      ]);
      return send(res, 200, { status: 'blocked' });
    }

    if (action === 'unblock') {
      await sql`delete from blocks where blocker_id = ${me.id} and blocked_id = ${userId}`;
      return send(res, 200, { status: null });
    }

    if (action === 'dm') {
      await userExists(sql, userId);
      if (await blockedBetween(sql, me.id, userId)) {
        throw new HttpError(403, 'blocked', 'Não dá para conversar: há um bloqueio entre vocês.');
      }
      // Só com amigos ou com quem divide algum grupo com você
      const [ok] = await sql`
        select 1 where exists (
          select 1 from friendships where status = 'accepted'
            and ((requester_id = ${me.id} and addressee_id = ${userId}) or (requester_id = ${userId} and addressee_id = ${me.id}))
        ) or exists (
          select 1 from group_members a join group_members b on b.group_id = a.group_id
          where a.user_id = ${me.id} and b.user_id = ${userId}
        )`;
      if (!ok) throw new HttpError(403, 'forbidden', 'Para conversar, vocês precisam ser amigos ou estar num mesmo grupo.');

      const key = [me.id, userId].sort().join(':');
      const [existing] = await sql`select id from channels where dm_key = ${key}`;
      if (existing) return send(res, 200, { channelId: existing.id });
      const [, , [c]] = await sql.transaction([
        sql`insert into channels (kind, name, dm_key) values ('dm', 'dm', ${key}) on conflict (dm_key) do nothing`,
        sql`insert into dm_members (channel_id, user_id)
            select id, u from channels, unnest(array[${me.id}::uuid, ${userId}::uuid]) as u
            where dm_key = ${key}
            on conflict do nothing`,
        sql`select id from channels where dm_key = ${key}`,
      ]);
      return send(res, 201, { channelId: c.id });
    }

    throw new HttpError(400, 'invalid', 'Ação desconhecida.');
  },
});
