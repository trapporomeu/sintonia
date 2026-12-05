// POST /api/voice { channelId | null, muted, deaf }
// Marca em qual sala de voz você está. O navegador repete a cada ~10 s;
// quem some por mais de 30 s deixa de aparecer na sala.
// POST /api/voice { action: "token", channelId }
// Devolve o endereço da sinalização e a chave de entrada para essa sala.
// Áudio, câmera e tela vão direto entre os navegadores (P2P), como no Ecoa.
import { getSql } from '../lib/db.js';
import { route, send, readJson, uuid, HttpError } from '../lib/http.js';
import { requireUser, requireChannelAccess } from '../lib/auth.js';
import { hasSignal, signalToken } from '../lib/signal.js';

export default route({
  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    if (body.action === 'token') {
      if (!hasSignal()) throw new HttpError(503, 'signal_missing', 'O áudio das salas ainda não foi configurado (sinalização).');
      const channelId = uuid(body.channelId, 'sala');
      const channel = await requireChannelAccess(me.id, channelId);
      if (channel.kind !== 'voice') throw new HttpError(400, 'invalid', 'Isso não é uma sala de voz.');
      return send(res, 200, signalToken({ user: me.id, channel: channelId, name: me.display_name || me.handle || 'Alguém' }));
    }
    if (body.channelId === null || body.channelId === undefined) {
      await sql`delete from voice_presence where user_id = ${me.id}`;
      return send(res, 200, { channelId: null });
    }
    const channelId = uuid(body.channelId, 'sala');
    const channel = await requireChannelAccess(me.id, channelId);
    if (channel.kind !== 'voice') throw new HttpError(400, 'invalid', 'Isso não é uma sala de voz.');
    const muted = !!body.muted;
    const deaf = !!body.deaf;
    await sql`
      insert into voice_presence (user_id, channel_id, muted, deaf, updated_at)
      values (${me.id}, ${channelId}, ${muted}, ${deaf}, now())
      on conflict (user_id) do update
        set channel_id = excluded.channel_id, muted = excluded.muted, deaf = excluded.deaf, updated_at = now()`;
    send(res, 200, { channelId });
  },
});
