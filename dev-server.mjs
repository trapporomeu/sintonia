// Servidor local para desenvolver sem a CLI da Vercel.
// Serve public/ e manda /api/<nome> para api/<nome>.js, como a Vercel faz.
// Uso: npm run dev   (lê o .env se existir; sem ele o app abre em modo demonstração)
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(root, 'public');
const port = Number(process.env.PORT) || 5173;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    const api = url.pathname.match(/^\/api\/([a-z-]+)\/?$/);
    if (api) {
      const file = path.join(root, 'api', `${api[1]}.js`);
      await stat(file);
      // ?t= força recarregar o módulo a cada pedido, para pegar edições sem reiniciar
      const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
      return await mod.default(req, res);
    }
    let file = path.normalize(path.join(pub, decodeURIComponent(url.pathname)));
    if (!file.startsWith(pub)) { res.writeHead(403); return res.end(); }
    if ((await stat(file).catch(() => null))?.isDirectory()) file = path.join(file, 'index.html');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch (err) {
    if (err.code === 'ENOENT') { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Não encontrado'); }
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

server.listen(port, () => {
  const db = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  console.log(`Sintonia em http://localhost:${port}`);
  console.log(db ? 'Banco: DATABASE_URL encontrada.' : 'Banco: sem DATABASE_URL, o app abre em modo demonstração.');
});
