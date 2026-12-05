// GET /api/health  ->  { db: "ok" | "missing" | "schema_missing" | "error", livekit: bool }
// Sempre responde 200 para o front-end saber em que modo abrir.
import { getSql, hasDatabase } from '../lib/db.js';
import { route, send } from '../lib/http.js';
import { hasLiveKit } from '../lib/livekit.js';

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
      const [{ ok }] = await sql`select to_regclass('public.messages') is not null as ok`;
      if (!ok) return send(res, 200, { db: 'schema_missing', message: 'Banco conectado, mas sem tabelas. Rode npm run db:migrate.' });
      return send(res, 200, { db: 'ok', livekit: hasLiveKit() });
    } catch (err) {
      console.error('[health]', err);
      return send(res, 200, { db: 'error', message: 'Não foi possível falar com o banco.' });
    }
  },
});
