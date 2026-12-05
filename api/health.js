// GET /api/health  ->  { db: "ok" | "missing" | "schema_missing" | "error", voice: "socket" | "neon" }
// Sempre responde 200 para o front-end saber em que modo abrir.
import { getSql, hasDatabase } from '../lib/db.js';
import { route, send } from '../lib/http.js';
import { hasSignal } from '../lib/signal.js';

export default route({
  async GET(req, res) {
    if (!hasDatabase()) {
      return send(res, 200, {
        db: 'missing',
        message: 'DATABASE_URL não está definida. O app abre em modo demonstração (dados só neste navegador).',
      });
    }
    try {
      const sql = getSql();
      const [{ ok, current }] = await sql`
        select to_regclass('public.messages') is not null as ok,
               to_regclass('public.categories') is not null and to_regclass('public.voice_signals') is not null
               and exists (select 1 from information_schema.columns where table_name = 'messages' and column_name = 'edited_at') as current`;
      if (!ok) return send(res, 200, { db: 'schema_missing', message: 'Banco conectado, mas sem tabelas. Rode npm run db:migrate.' });
      // Código novo com banco antigo: avisa em vez de quebrar a tela
      if (!current) return send(res, 200, { db: 'schema_missing', message: 'O banco precisa das atualizações novas (categorias, mensagens editadas e voz). Rode npm run db:migrate.' });
      // voz: 'socket' com o servidor opcional em signal/; senão 'neon' (pela própria API)
      return send(res, 200, { db: 'ok', voice: hasSignal() ? 'socket' : 'neon' });
    } catch (err) {
      console.error('[health]', err);
      return send(res, 200, { db: 'error', message: 'Não foi possível falar com o banco.' });
    }
  },
});
