// Contas, senhas e sessões.
// Senha: scrypt com sal aleatório. Sessão: token aleatório num cookie HttpOnly;
// no banco fica só o hash SHA-256 do token.
import { randomBytes, scrypt as scryptCb, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { getSql } from './db.js';
import { HttpError, parseCookies, cookie } from './http.js';

const scrypt = promisify(scryptCb);
export const SESSION_COOKIE = 'roda_session';
const SESSION_DAYS = 30;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, saltB64, hashB64] = stored.split('$');
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(expected, actual);
}

const tokenHash = (token) => createHash('sha256').update(token).digest('hex');

export async function createSession(res, userId) {
  const sql = getSql();
  const token = randomBytes(32).toString('base64url');
  await sql`
    insert into sessions (token_hash, user_id, expires_at)
    values (${tokenHash(token)}, ${userId}, now() + make_interval(days => ${SESSION_DAYS}))`;
  res.setHeader('Set-Cookie', cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400 }));
}

export async function destroySession(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) {
    const sql = getSql();
    await sql`delete from sessions where token_hash = ${tokenHash(token)}`;
  }
  res.setHeader('Set-Cookie', cookie(SESSION_COOKIE, '', { maxAge: 0 }));
}

/** Usuário da sessão atual, ou null. Atualiza last_seen_at no máximo uma vez por minuto. */
export async function currentUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const sql = getSql();
  const rows = await sql`
    select u.id, u.handle, u.display_name, u.is_guest, u.palette,
           coalesce(to_jsonb(u)->>'about', '') as about, (to_jsonb(u)->>'banner')::int as banner, coalesce(to_jsonb(u)->>'presence', 'online') as presence
    from sessions s join users u on u.id = s.user_id
    where s.token_hash = ${tokenHash(token)} and s.expires_at > now()`;
  const user = rows[0] || null;
  if (user) {
    await sql`update users set last_seen_at = now()
              where id = ${user.id} and last_seen_at < now() - interval '1 minute'`;
  }
  return user;
}

export async function requireUser(req) {
  const user = await currentUser(req);
  if (!user) throw new HttpError(401, 'unauthenticated', 'Sua sessão expirou. Entre de novo.');
  return user;
}

export const publicUser = (u) => ({
  id: u.id,
  handle: u.handle,
  name: u.display_name,
  guest: u.is_guest,
  pal: u.palette,
  about: u.about || '',
  banner: u.banner ?? null,
  presence: u.presence || 'online',
});

// Colunas extras do perfil (migração 003). Lidas com to_jsonb para o app
// continuar funcionando se a migração ainda não rodou.
export const PROFILE_COLS = "coalesce(to_jsonb(u)->>'about', '') as about, (to_jsonb(u)->>'banner')::int as banner, coalesce(to_jsonb(u)->>'presence', 'online') as presence";

// Como os outros veem a pessoa: invisível aparece offline.
export function shownStatus(online, presence) {
  if (!online || presence === 'invisible') return 'offline';
  return 'online';
}
export const shownPresence = (online, presence) => (!online || presence === 'invisible' ? 'offline' : presence || 'online');

/**
 * Confere se o usuário pode ver o canal: membro do grupo, ou uma das duas
 * pessoas da conversa direta. Devolve o canal.
 */
export async function requireChannelAccess(userId, channelId) {
  const sql = getSql();
  const rows = await sql`
    select c.id, c.kind, c.group_id
    from channels c
    where c.id = ${channelId}
      and (exists (select 1 from group_members m where m.group_id = c.group_id and m.user_id = ${userId})
        or exists (select 1 from dm_members d where d.channel_id = c.id and d.user_id = ${userId}))`;
  if (!rows[0]) throw new HttpError(404, 'not_found', 'Canal não encontrado.');
  return rows[0];
}

/** Numa conversa direta, recusa se uma das duas pessoas bloqueou a outra. */
export async function assertNotBlocked(userId, channelId) {
  const sql = getSql();
  const rows = await sql`
    select 1 from dm_members d
    join blocks b on (b.blocker_id = ${userId} and b.blocked_id = d.user_id)
                  or (b.blocked_id = ${userId} and b.blocker_id = d.user_id)
    where d.channel_id = ${channelId} and d.user_id <> ${userId}`;
  if (rows[0]) throw new HttpError(403, 'blocked', 'Não dá para mandar mensagem: há um bloqueio entre vocês.');
}

export async function requireMembership(userId, groupId) {
  const sql = getSql();
  const rows = await sql`select role from group_members where group_id = ${groupId} and user_id = ${userId}`;
  if (!rows[0]) throw new HttpError(404, 'not_found', 'Grupo não encontrado.');
  return rows[0];
}
