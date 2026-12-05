// GET  /api/auth                    -> { user } (null se não entrou)
// POST /api/auth { action, ... }    -> signup | login | guest | upgrade | profile | presence | logout
import { randomBytes } from 'node:crypto';
import { getSql } from '../lib/db.js';
import { route, send, readJson, text, HttpError } from '../lib/http.js';
import {
  hashPassword, verifyPassword, createSession, destroySession,
  currentUser, requireUser, publicUser, PROFILE_COLS,
} from '../lib/auth.js';

const HANDLE = /^[a-z0-9._-]{2,32}$/;

function handleFrom(value) {
  const h = (typeof value === 'string' ? value : '').trim().toLowerCase().replace(/\s+/g, '.');
  if (!HANDLE.test(h)) {
    throw new HttpError(400, 'invalid', 'Usuário precisa ter de 2 a 32 caracteres: letras sem acento, números, ponto, hífen ou sublinhado.');
  }
  return h;
}

function password(value) {
  if (typeof value !== 'string' || value.length < 6) throw new HttpError(400, 'invalid', 'A senha precisa de pelo menos 6 caracteres.');
  if (value.length > 200) throw new HttpError(400, 'invalid', 'Senha longa demais.');
  return value;
}

const palette = (v) => (Number.isInteger(v) && v >= 0 && v <= 7 ? v : Math.floor(Math.random() * 8));

const actions = {
  async signup(req, res, body) {
    const sql = getSql();
    const handle = handleFrom(body.handle);
    const pass = password(body.password);
    const name = body.name ? text(body.name, { field: 'o nome', max: 32 }) : handle;
    const taken = await sql`select 1 from users where handle = ${handle}`;
    if (taken.length) throw new HttpError(409, 'handle_taken', 'Esse usuário já existe. Escolha outro ou entre com ele.');
    const [user] = await sql`
      insert into users (handle, display_name, password_hash, palette)
      values (${handle}, ${name}, ${await hashPassword(pass)}, ${palette(body.pal)})
      returning id, handle, display_name, is_guest, palette`;
    await createSession(res, user.id);
    send(res, 201, { user: publicUser(user) });
  },

  async login(req, res, body) {
    const sql = getSql();
    const handle = handleFrom(body.handle);
    const pass = typeof body.password === 'string' ? body.password : '';
    const [user] = await sql`select id, handle, display_name, is_guest, palette, password_hash from users where handle = ${handle}`;
    if (!user || !(await verifyPassword(pass, user.password_hash))) {
      throw new HttpError(401, 'bad_credentials', 'Usuário ou senha incorretos.');
    }
    await createSession(res, user.id);
    send(res, 200, { user: publicUser(user) });
  },

  async guest(req, res, body) {
    const sql = getSql();
    const name = text(body.name || 'Visitante', { field: 'o nome', max: 32 });
    const handle = `visitante.${randomBytes(3).toString('hex')}`;
    const [user] = await sql`
      insert into users (handle, display_name, is_guest, palette)
      values (${handle}, ${name}, true, ${palette(body.pal)})
      returning id, handle, display_name, is_guest, palette`;
    await createSession(res, user.id);
    send(res, 201, { user: publicUser(user) });
  },

  // Visitante vira conta com usuário e senha, sem perder grupos e mensagens.
  async upgrade(req, res, body) {
    const sql = getSql();
    const me = await requireUser(req);
    if (!me.is_guest) throw new HttpError(400, 'invalid', 'Sua conta já tem usuário e senha.');
    const handle = handleFrom(body.handle);
    const pass = password(body.password);
    const taken = await sql`select 1 from users where handle = ${handle} and id <> ${me.id}`;
    if (taken.length) throw new HttpError(409, 'handle_taken', 'Esse usuário já existe. Escolha outro.');
    const [user] = await sql`
      update users set handle = ${handle}, password_hash = ${await hashPassword(pass)}, is_guest = false
      where id = ${me.id}
      returning id, handle, display_name, is_guest, palette`;
    send(res, 200, { user: publicUser(user) });
  },

  async profile(req, res, body) {
    const sql = getSql();
    const me = await requireUser(req);
    const name = text(body.name, { field: 'o nome', max: 32 });
    const pal = palette(body.pal);
    const about = typeof body.about === 'string' ? body.about.trim().slice(0, 190) : null;
    const banner = Number.isInteger(body.banner) && body.banner >= 0 && body.banner <= 7 ? body.banner : null;
    const extras = about !== null || body.banner !== undefined;
    try {
      const [user] = extras
        ? await sql`
            update users u set display_name = ${name}, palette = ${pal},
              about = coalesce(${about}, u.about), banner = ${banner}
            where id = ${me.id}
            returning id, handle, display_name, is_guest, palette, about, banner, presence`
        : await sql`
            update users u set display_name = ${name}, palette = ${pal}
            where id = ${me.id}
            returning id, handle, display_name, is_guest, palette, ${sql.unsafe(PROFILE_COLS)}`;
      send(res, 200, { user: publicUser(user) });
    } catch (err) {
      if (err.code !== '42703') throw err;
      throw new HttpError(503, 'migration_missing', 'Falta atualizar o banco: rode npm run db:migrate para salvar "Sobre mim" e o banner.');
    }
  },

  async presence(req, res, body) {
    const sql = getSql();
    const me = await requireUser(req);
    const presence = ['online', 'idle', 'dnd', 'invisible'].includes(body.presence) ? body.presence : 'online';
    try {
      await sql`update users set presence = ${presence} where id = ${me.id}`;
    } catch (err) {
      if (err.code !== '42703') throw err;
      throw new HttpError(503, 'migration_missing', 'Falta atualizar o banco: rode npm run db:migrate para mudar o status.');
    }
    send(res, 200, { presence });
  },

  async logout(req, res) {
    const sql = getSql();
    const me = await currentUser(req);
    if (me) await sql`delete from voice_presence where user_id = ${me.id}`;
    await destroySession(req, res);
    send(res, 200, { ok: true });
  },
};

export default route({
  async GET(req, res) {
    const user = await currentUser(req);
    send(res, 200, { user: user ? publicUser(user) : null });
  },
  async POST(req, res) {
    const body = await readJson(req);
    const fn = actions[body.action];
    if (!fn) throw new HttpError(400, 'invalid', 'Ação desconhecida.');
    await fn(req, res, body);
  },
});
