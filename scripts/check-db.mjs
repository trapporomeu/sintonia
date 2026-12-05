// Confere se o banco responde e se as tabelas existem.
// Uso:  npm run db:check
import { neon } from '@neondatabase/serverless';
import { connectionString } from '../lib/db.js';

const url = connectionString();
if (!url) {
  console.error('\nFalta a variável DATABASE_URL. Veja o .env.example.\n');
  process.exit(1);
}

const sql = neon(url);
const [{ now, version }] = await sql`select now(), version()`;
console.log(`Conectado. Hora do servidor: ${new Date(now).toLocaleString('pt-BR')}`);
console.log(version.split(',')[0]);

const expected = ['users', 'sessions', 'groups', 'group_members', 'channels', 'messages', 'reactions', 'voice_presence', 'read_state', 'friendships', 'blocks', 'dm_members'];
const rows = await sql`select table_name from information_schema.tables where table_schema = 'public'`;
const have = new Set(rows.map((r) => r.table_name));
const missing = expected.filter((t) => !have.has(t));
if (missing.length) {
  console.error(`\nFaltam tabelas: ${missing.join(', ')}. Rode: npm run db:migrate\n`);
  process.exit(1);
}
const [{ users, groups, messages }] = await sql`
  select (select count(*) from users) as users,
         (select count(*) from groups) as groups,
         (select count(*) from messages) as messages`;
console.log(`Tabelas ok. ${users} usuário(s), ${groups} grupo(s), ${messages} mensagem(ns).`);
