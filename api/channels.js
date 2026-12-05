// Canais e categorias de um grupo.
// POST   /api/channels { groupId, kind: "text" | "voice", name, topic?, categoryId? }   qualquer membro
// POST   /api/channels { groupId, kind: "category", name }                             só o dono
// PATCH  /api/channels { action: "channel", id, name?, topic?, categoryId? }           só o dono
// PATCH  /api/channels { action: "category", id, name }                                só o dono
// PATCH  /api/channels { action: "layout", groupId, layout: [{ category, channels }] } só o dono
//        layout: a lista inteira na ordem nova; category null = canais sem categoria (no topo)
// DELETE /api/channels?id=ID         só o dono; o grupo precisa manter ao menos 1 canal de texto
// DELETE /api/channels?category=ID   só o dono; os canais dela ficam sem categoria
import { getSql } from '../lib/db.js';
import { route, send, readJson, query, text, uuid, HttpError } from '../lib/http.js';
import { requireUser, requireMembership } from '../lib/auth.js';

function channelName(kind, raw) {
  let name = text(raw, { field: 'o nome', max: 32 });
  if (kind === 'text') {
    name = name.toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\d_-]/gu, '');
    if (!name) throw new HttpError(400, 'invalid', 'Use letras ou números no nome do canal.');
  }
  return name;
}

async function requireOwner(userId, groupId, what) {
  const { role } = await requireMembership(userId, groupId);
  if (role !== 'owner') throw new HttpError(403, 'forbidden', `Só o dono do grupo ${what}.`);
}

async function categoryOf(sql, id) {
  const [k] = await sql`select id, group_id from categories where id = ${id}`;
  if (!k) throw new HttpError(404, 'not_found', 'Categoria não encontrada.');
  return k;
}

export default route({
  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    const groupId = uuid(body.groupId, 'grupo');

    if (body.kind === 'category') {
      await requireOwner(me.id, groupId, 'cria categorias');
      const name = text(body.name, { field: 'o nome', max: 32 });
      const [k] = await sql`
        insert into categories (group_id, name, position)
        values (${groupId}, ${name}, (select coalesce(max(position), 0) + 1 from categories where group_id = ${groupId}))
        returning id`;
      return send(res, 201, { categoryId: k.id });
    }

    await requireMembership(me.id, groupId);
    const kind = body.kind === 'voice' ? 'voice' : 'text';
    const name = channelName(kind, body.name);
    const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 120) : '';
    // Sem categoria escolhida: vai para a mesma do último canal do mesmo tipo
    const category = body.categoryId ? uuid(body.categoryId, 'categoria') : null;
    const [c] = await sql`
      insert into channels (group_id, kind, name, topic, position, category_id)
      values (${groupId}, ${kind}, ${name}, ${topic},
              (select coalesce(max(position), 0) + 1 from channels where group_id = ${groupId}),
              coalesce(
                (select id from categories where id = ${category} and group_id = ${groupId}),
                case when ${category}::uuid is null then
                  (select category_id from channels where group_id = ${groupId} and kind = ${kind}
                   order by position desc, created_at desc limit 1)
                end))
      returning id`;
    send(res, 201, { channelId: c.id });
  },

  async PATCH(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);

    if (body.action === 'category') {
      const k = await categoryOf(sql, uuid(body.id, 'categoria'));
      await requireOwner(me.id, k.group_id, 'muda categorias');
      const name = text(body.name, { field: 'o nome', max: 32 });
      await sql`update categories set name = ${name} where id = ${k.id}`;
      return send(res, 200, { ok: true });
    }

    if (body.action === 'layout') {
      const groupId = uuid(body.groupId, 'grupo');
      await requireOwner(me.id, groupId, 'muda a ordem dos canais');
      if (!Array.isArray(body.layout) || body.layout.length > 200) throw new HttpError(400, 'invalid', 'Ordem inválida.');
      const [chs, cats] = await sql.transaction([
        sql`select id from channels where group_id = ${groupId}`,
        sql`select id from categories where group_id = ${groupId}`,
      ]);
      const okCh = new Set(chs.map((r) => r.id));
      const okCat = new Set(cats.map((r) => r.id));
      const seen = new Set();
      const updates = [];
      let catPos = 0, chPos = 0;
      for (const block of body.layout) {
        const cat = block?.category ?? null;
        if (cat !== null && !okCat.has(cat)) throw new HttpError(400, 'invalid', 'Categoria de outro grupo.');
        if (cat !== null) updates.push(sql`update categories set position = ${catPos++} where id = ${cat}`);
        for (const id of Array.isArray(block?.channels) ? block.channels : []) {
          if (!okCh.has(id) || seen.has(id)) throw new HttpError(400, 'invalid', 'Canal de outro grupo.');
          seen.add(id);
          updates.push(sql`update channels set position = ${chPos++}, category_id = ${cat} where id = ${id}`);
        }
      }
      if (updates.length) await sql.transaction(updates);
      return send(res, 200, { ok: true });
    }

    // action "channel"
    const id = uuid(body.id, 'canal');
    const [c] = await sql`select group_id, kind, name, topic, category_id from channels where id = ${id} and group_id is not null`;
    if (!c) throw new HttpError(404, 'not_found', 'Canal não encontrado.');
    await requireOwner(me.id, c.group_id, 'edita canais');
    const name = body.name === undefined ? c.name : channelName(c.kind, body.name);
    const topic = body.topic === undefined ? c.topic : String(body.topic ?? '').trim().slice(0, 120);
    let category = c.category_id;
    if (body.categoryId !== undefined) {
      category = body.categoryId ? (await categoryOf(sql, uuid(body.categoryId, 'categoria'))) : null;
      if (category && category.group_id !== c.group_id) throw new HttpError(400, 'invalid', 'Categoria de outro grupo.');
      category = category ? category.id : null;
    }
    await sql`update channels set name = ${name}, topic = ${topic}, category_id = ${category} where id = ${id}`;
    send(res, 200, { ok: true, name });
  },

  async DELETE(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const q = query(req);

    if (q.get('category')) {
      const k = await categoryOf(sql, uuid(q.get('category'), 'categoria'));
      await requireOwner(me.id, k.group_id, 'apaga categorias');
      await sql`delete from categories where id = ${k.id}`;
      return send(res, 200, { ok: true });
    }

    const id = uuid(q.get('id'), 'canal');
    const [c] = await sql`select group_id, kind from channels where id = ${id} and group_id is not null`;
    if (!c) throw new HttpError(404, 'not_found', 'Canal não encontrado.');
    await requireOwner(me.id, c.group_id, 'apaga canais');
    if (c.kind === 'text') {
      const [{ n }] = await sql`select count(*)::int as n from channels where group_id = ${c.group_id} and kind = 'text'`;
      if (n <= 1) throw new HttpError(400, 'last_channel', 'O grupo precisa de pelo menos um canal de texto.');
    }
    await sql`delete from channels where id = ${id}`;
    send(res, 200, { ok: true });
  },
});
