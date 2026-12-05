// GET  /api/groups?code=CONVITE                  -> nome do grupo do convite (para a tela de entrada)
// POST /api/groups { action: "create", name, pal }
// POST /api/groups { action: "join", code }
// POST /api/groups { action: "leave", groupId }   -> dono não sai; dono apaga
// POST /api/groups { action: "delete", groupId }  -> só o dono
// POST /api/groups { action: "update", groupId, name, pal }  -> só o dono
// POST /api/groups { action: "kick", groupId, userId }       -> só o dono
import { randomBytes } from 'node:crypto';
import { getSql } from '../lib/db.js';
import { route, send, readJson, query, text, uuid, HttpError } from '../lib/http.js';
import { requireUser, requireMembership } from '../lib/auth.js';

const CODE = /^[a-z0-9]{8}$/;
const inviteCode = () => randomBytes(6).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(8, '0').slice(0, 8);

const actions = {
  async create(me, body) {
    const sql = getSql();
    const name = text(body.name, { field: 'o nome do grupo', max: 40 });
    const pal = Number.isInteger(body.pal) && body.pal >= 0 && body.pal <= 7 ? body.pal : 0;
    const [g] = await sql`
      with g as (
        insert into groups (name, palette, owner_id, invite_code)
        values (${name}, ${pal}, ${me.id}, ${inviteCode()})
        returning id
      ), m as (
        insert into group_members (group_id, user_id, role) select id, ${me.id}, 'owner' from g
      ), k as (
        insert into categories (group_id, name, position)
        select id, 'Canais de texto', 0 from g
        union all
        select id, 'Canais de voz', 1 from g
        returning id, name
      ), c as (
        insert into channels (group_id, kind, name, topic, position, category_id)
        select g.id, 'text', 'geral', 'Primeiro canal do grupo', 0, k.id from g, k where k.name = 'Canais de texto'
        union all
        select g.id, 'voice', 'Sala', '', 1, k.id from g, k where k.name = 'Canais de voz'
      )
      select id from g`;
    return { status: 201, body: { groupId: g.id } };
  },

  async join(me, body) {
    const sql = getSql();
    const code = String(body.code || '').trim().toLowerCase();
    if (!CODE.test(code)) throw new HttpError(400, 'invalid', 'Código de convite inválido.');
    const [g] = await sql`select id, name from groups where invite_code = ${code}`;
    if (!g) throw new HttpError(404, 'not_found', 'Esse convite não existe mais.');
    await sql`insert into group_members (group_id, user_id) values (${g.id}, ${me.id}) on conflict do nothing`;
    return { status: 200, body: { groupId: g.id, name: g.name } };
  },

  async leave(me, body) {
    const sql = getSql();
    const groupId = uuid(body.groupId, 'grupo');
    const { role } = await requireMembership(me.id, groupId);
    if (role === 'owner') throw new HttpError(400, 'owner_cannot_leave', 'Você é dono deste grupo. Para sair, apague o grupo.');
    await sql.transaction([
      sql`delete from voice_presence where user_id = ${me.id} and channel_id in (select id from channels where group_id = ${groupId})`,
      sql`delete from group_members where group_id = ${groupId} and user_id = ${me.id}`,
    ]);
    return { status: 200, body: { ok: true } };
  },

  async update(me, body) {
    const sql = getSql();
    const groupId = uuid(body.groupId, 'grupo');
    const { role } = await requireMembership(me.id, groupId);
    if (role !== 'owner') throw new HttpError(403, 'forbidden', 'Só o dono pode mudar o grupo.');
    const name = text(body.name, { field: 'o nome do grupo', max: 40 });
    const pal = Number.isInteger(body.pal) && body.pal >= 0 && body.pal <= 7 ? body.pal : 0;
    await sql`update groups set name = ${name}, palette = ${pal} where id = ${groupId}`;
    return { status: 200, body: { ok: true } };
  },

  async kick(me, body) {
    const sql = getSql();
    const groupId = uuid(body.groupId, 'grupo');
    const userId = uuid(body.userId, 'pessoa');
    const { role } = await requireMembership(me.id, groupId);
    if (role !== 'owner') throw new HttpError(403, 'forbidden', 'Só o dono pode remover pessoas.');
    if (userId === me.id) throw new HttpError(400, 'invalid', 'Você não pode se remover do próprio grupo.');
    await sql.transaction([
      sql`delete from voice_presence where user_id = ${userId} and channel_id in (select id from channels where group_id = ${groupId})`,
      sql`delete from group_members where group_id = ${groupId} and user_id = ${userId}`,
    ]);
    return { status: 200, body: { ok: true } };
  },

  async delete(me, body) {
    const sql = getSql();
    const groupId = uuid(body.groupId, 'grupo');
    const { role } = await requireMembership(me.id, groupId);
    if (role !== 'owner') throw new HttpError(403, 'forbidden', 'Só o dono pode apagar o grupo.');
    await sql`delete from groups where id = ${groupId}`;
    return { status: 200, body: { ok: true } };
  },
};

export default route({
  async GET(req, res) {
    const code = String(query(req).get('code') || '').trim().toLowerCase();
    if (!CODE.test(code)) throw new HttpError(400, 'invalid', 'Código de convite inválido.');
    const sql = getSql();
    const [g] = await sql`
      select g.name, count(m.user_id)::int as members
      from groups g left join group_members m on m.group_id = g.id
      where g.invite_code = ${code} group by g.id`;
    if (!g) throw new HttpError(404, 'not_found', 'Esse convite não existe mais.');
    send(res, 200, { name: g.name, members: g.members });
  },
  async POST(req, res) {
    const me = await requireUser(req);
    const body = await readJson(req);
    const fn = actions[body.action];
    if (!fn) throw new HttpError(400, 'invalid', 'Ação desconhecida.');
    const out = await fn(me, body);
    send(res, out.status, out.body);
  },
});
