// POST   /api/channels { groupId, kind: "text" | "voice", name, topic? }
// DELETE /api/channels?id=ID   -> só o dono do grupo; o grupo precisa manter ao menos 1 canal de texto
import { getSql } from '../lib/db.js';
import { route, send, readJson, query, text, uuid, HttpError } from '../lib/http.js';
import { requireUser, requireMembership } from '../lib/auth.js';

export default route({
  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    const groupId = uuid(body.groupId, 'grupo');
    await requireMembership(me.id, groupId);
    const kind = body.kind === 'voice' ? 'voice' : 'text';
    let name = text(body.name, { field: 'o nome', max: 32 });
    if (kind === 'text') {
      name = name.toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\d_-]/gu, '');
      if (!name) throw new HttpError(400, 'invalid', 'Use letras ou números no nome do canal.');
    }
    const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 120) : '';
    const [c] = await sql`
      insert into channels (group_id, kind, name, topic, position)
      values (${groupId}, ${kind}, ${name}, ${topic},
              (select coalesce(max(position), 0) + 1 from channels where group_id = ${groupId}))
      returning id`;
    send(res, 201, { channelId: c.id });
  },

  async DELETE(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const id = uuid(query(req).get('id'), 'canal');
    const [c] = await sql`select group_id, kind from channels where id = ${id}`;
    if (!c) throw new HttpError(404, 'not_found', 'Canal não encontrado.');
    const { role } = await requireMembership(me.id, c.group_id);
    if (role !== 'owner') throw new HttpError(403, 'forbidden', 'Só o dono do grupo apaga canais.');
    if (c.kind === 'text') {
      const [{ n }] = await sql`select count(*)::int as n from channels where group_id = ${c.group_id} and kind = 'text'`;
      if (n <= 1) throw new HttpError(400, 'last_channel', 'O grupo precisa de pelo menos um canal de texto.');
    }
    await sql`delete from channels where id = ${id}`;
    send(res, 200, { ok: true });
  },
});
