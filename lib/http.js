// Utilitários HTTP compartilhados pelas funções em /api.
// Funcionam com o runtime Node da Vercel e com o servidor local (dev-server.mjs).
import { DbMissingError } from './db.js';

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

const MAX_BODY = 2 * 1024 * 1024; // 2 MB (imagens já chegam reduzidas pelo navegador)

export async function readJson(req) {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body; // a Vercel já leu o JSON
  }
  let raw = typeof req.body === 'string' ? req.body : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!raw) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new HttpError(413, 'too_large', 'Conteúdo grande demais.');
      chunks.push(chunk);
    }
    raw = Buffer.concat(chunks).toString('utf8');
  }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'bad_json', 'JSON inválido.'); }
}

export function query(req) {
  return new URL(req.url, 'http://localhost').searchParams;
}

export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function cookie(name, value, { maxAge } = {}) {
  const secure = process.env.VERCEL ? '; Secure' : '';
  const age = maxAge === undefined ? '' : `; Max-Age=${maxAge}`;
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${secure}${age}`;
}

/** Texto obrigatório, aparado, com limite de tamanho. */
export function text(value, { field, max, min = 1 }) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length < min) throw new HttpError(400, 'invalid', `Preencha ${field}.`);
  if (s.length > max) throw new HttpError(400, 'invalid', `${field} pode ter no máximo ${max} caracteres.`);
  return s;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuid(value, field = 'id') {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, 'invalid', `${field} inválido.`);
  return value;
}

/**
 * Envolve um handler por método. Sem DATABASE_URL a resposta é um 503 claro
 * (code "db_missing"), que o front-end usa para entrar no modo demonstração.
 */
export function route(methods) {
  return async (req, res) => {
    const fn = methods[req.method];
    if (!fn) return send(res, 405, { error: 'method_not_allowed', message: 'Método não permitido.' }, { Allow: Object.keys(methods).join(', ') });
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof DbMissingError) {
        return send(res, 503, { error: 'db_missing', message: err.message });
      }
      if (err instanceof HttpError) {
        return send(res, err.status, { error: err.code, message: err.message });
      }
      if (err && err.code === '23505') {
        return send(res, 409, { error: 'conflict', message: 'Isso já existe.' });
      }
      if (err && err.code === '42P01') {
        console.error('[api] tabela ausente:', err.message);
        return send(res, 503, { error: 'db_schema_missing', message: 'O banco está conectado, mas o esquema ainda não foi aplicado (rode npm run db:migrate).' });
      }
      console.error('[api]', err);
      return send(res, 500, { error: 'server_error', message: 'Erro inesperado no servidor.' });
    }
  };
}
