// Aplica as migrações de db/migrations em ordem, uma vez cada.
// Uso:  npm run db:migrate
// Lê a conexão de DATABASE_URL_UNPOOLED ou DATABASE_URL (arquivo .env local ou ambiente).
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { neon } from '@neondatabase/serverless';
import { connectionString } from '../lib/db.js';

const url = connectionString({ unpooled: true });
if (!url) {
  console.error('\nFalta a variável DATABASE_URL.');
  console.error('Rode "vercel env pull .env" depois de conectar o banco Neon na Vercel, ou crie o .env a partir do .env.example.\n');
  process.exit(1);
}

const sql = neon(url);
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');

// Divide o arquivo em comandos. As migrações deste projeto não usam
// funções com corpo $$...$$ nem "--" dentro de textos, então dá para tirar
// os comentários (inteiros ou no fim da linha) e cortar em ";" no fim da linha.
function statements(source) {
  return source
    .split(/\r?\n/)
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

await sql`create table if not exists schema_migrations (
  version text primary key,
  applied_at timestamptz not null default now()
)`;
const done = new Set((await sql`select version from schema_migrations`).map((r) => r.version));
const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();

let applied = 0;
for (const file of files) {
  if (done.has(file)) { console.log(`= ${file} (já aplicada)`); continue; }
  const cmds = statements(await readFile(path.join(dir, file), 'utf8'));
  await sql.transaction([
    ...cmds.map((c) => sql.query(c)),
    sql`insert into schema_migrations (version) values (${file})`,
  ]);
  console.log(`+ ${file} (${cmds.length} comandos)`);
  applied++;
}
console.log(applied ? `\nPronto: ${applied} migração(ões) aplicada(s).` : '\nNada novo para aplicar.');
