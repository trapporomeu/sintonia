// GET /api/embed?url=https://...  -> { url, site, title, description, image } ou { none: true }
// Prévia de link nas mensagens (título, descrição e imagem da página).
//
// Segurança (SSRF): só http/https nas portas 80/443, sem usuário e senha na URL,
// e o endereço IP é conferido na hora de conectar (inclusive depois de cada
// redirecionamento), então nada da rede interna ou da nuvem é acessado.
// Lê no máximo 512 KB, desiste em 5 s e só entende HTML.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { route, send, query, HttpError } from '../lib/http.js';
import { requireUser } from '../lib/auth.js';

const MAX_BYTES = 512 * 1024;
const TIMEOUT = 5000;
const MAX_REDIRECTS = 3;

function privateV4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)   // CGNAT
    || (a === 169 && b === 254)             // link-local e metadados da nuvem
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19));
}
function blockedIp(ip) {
  if (net.isIPv4(ip)) return privateV4(ip);
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd')
    || v6.startsWith('fe8') || v6.startsWith('fe9') || v6.startsWith('fea') || v6.startsWith('feb')
    || v6.startsWith('ff') || v6.startsWith('64:ff9b') || v6.startsWith('2001:db8');
}

// Resolve o nome e recusa endereços internos; usado pelo próprio http.request
function safeLookup(hostname, options, cb) {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = addrs.filter((a) => !blockedIp(a.address));
    if (!ok.length || ok.length !== addrs.length) return cb(new Error('blocked_address'));
    if (options && options.all) return cb(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
}

function checkUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && blockedIp(host)) return null;
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) return null;
  return u;
}

function fetchHtml(u, redirects = 0, type = /text\/html|application\/xhtml/i) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'GET',
      lookup: safeLookup,
      timeout: TIMEOUT,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SintoniaPreview/1.0)',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.6',
      },
    }, (res) => {
      const { statusCode: code, headers } = res;
      if (code >= 300 && code < 400 && headers.location) {
        res.resume();
        if (redirects >= MAX_REDIRECTS) return reject(new Error('too_many_redirects'));
        const next = checkUrl(new URL(headers.location, u).href);
        if (!next) return reject(new Error('blocked_redirect'));
        return fetchHtml(next, redirects + 1, type).then(resolve, reject);
      }
      if (code !== 200 || !type.test(headers['content-type'] || '')) {
        res.resume();
        return resolve({ url: u, html: '' });
      }
      let size = 0;
      const chunks = [];
      res.on('data', (c) => {
        size += c.length;
        chunks.push(c);
        if (size >= MAX_BYTES) res.destroy();
      });
      const done = () => resolve({ url: u, html: Buffer.concat(chunks).toString('utf8') });
      res.on('end', done);
      res.on('close', done);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };
const decode = (s) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z0-9#]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);

function meta(html, names) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1]?.toLowerCase();
    if (!key || !names.includes(key)) continue;
    const val = (tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i) || [])[1];
    if (val && val.trim()) return decode(val.trim());
  }
  return '';
}

export default route({
  async GET(req, res) {
    await requireUser(req);   // só quem tem conta usa (não vira um proxy aberto)
    const u = checkUrl(String(query(req).get('url') || '').slice(0, 2000));
    if (!u) throw new HttpError(400, 'invalid', 'Link inválido.');

    // YouTube: a página é pesada e pede consentimento; o oEmbed dá o título direto
    const yt = /(^|\.)(youtube\.com|youtu\.be)$/i.test(u.hostname);
    if (yt) {
      try {
        const o = await fetchHtml(new URL('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(u.href)), 0, /json/i);
        const j = JSON.parse(o.html || 'null');
        if (j?.title) {
          return send(res, 200, { url: u.href, site: 'YouTube', title: String(j.title).slice(0, 200), description: String(j.author_name || '').slice(0, 100), image: '' },
            { 'Cache-Control': 'private, max-age=86400' });
        }
      } catch {}
    }

    let page;
    try { page = await fetchHtml(u); } catch { page = { url: u, html: '' }; }
    const head = page.html.slice(0, MAX_BYTES);
    const title = meta(head, ['og:title', 'twitter:title']) || decode((head.match(/<title[^>]*>([^<]{1,300})<\/title>/i) || [])[1] || '').trim();
    const description = meta(head, ['og:description', 'twitter:description', 'description']);
    let image = meta(head, ['og:image', 'og:image:url', 'twitter:image']);
    try { image = image ? new URL(image, page.url).href : ''; } catch { image = ''; }
    if (!image.startsWith('https://')) image = '';   // nada de http misturado na página
    const site = meta(head, ['og:site_name']) || page.url.hostname.replace(/^www\./, '');

    const body = title || description
      ? { url: u.href, site: site.slice(0, 80), title: title.slice(0, 200), description: description.slice(0, 300), image }
      : { url: u.href, none: true };
    send(res, 200, body, { 'Cache-Control': 'private, max-age=86400' });
  },
});
