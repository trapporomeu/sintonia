// POST /api/reactions { messageId, emoji } -> liga/desliga a sua reação
import { getSql } from '../lib/db.js';
import { route, send, readJson, uuid, HttpError } from '../lib/http.js';
import { requireUser } from '../lib/auth.js';

const ALLOWED = new Set(['🔥', '❤️', '😂', '👍', '🙌', '😮', '😢', '🙏']);

export default route({
  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    const messageId = uuid(body.messageId, 'mensagem');
    const emoji = typeof body.emoji === 'string' ? body.emoji : '';
    if (!ALLOWED.has(emoji)) throw new HttpError(400, 'invalid', 'Reação não permitida.');

    const [m] = await sql`
      select msg.id from messages msg
      join channels c on c.id = msg.channel_id
      where msg.id = ${messageId}
        and (exists (select 1 from group_members gm where gm.group_id = c.group_id and gm.user_id = ${me.id})
          or exists (select 1 from dm_members d where d.channel_id = c.id and d.user_id = ${me.id}))`;
    if (!m) throw new HttpError(404, 'not_found', 'Mensagem não encontrada.');

    const removed = await sql`
      delete from reactions where message_id = ${messageId} and user_id = ${me.id} and emoji = ${emoji}
      returning 1`;
    if (!removed.length) {
      await sql`insert into reactions (message_id, user_id, emoji) values (${messageId}, ${me.id}, ${emoji})
                on conflict do nothing`;
    }
    send(res, 200, { on: !removed.length });
  },
});
