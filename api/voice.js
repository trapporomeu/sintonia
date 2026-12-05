// POST /api/voice { channelId | null, muted, deaf }
// Marca em qual sala de voz você está. O navegador repete a cada ~10 s;
// quem some por mais de 30 s deixa de aparecer na sala.
// POST /api/voice { action: "token", channelId }
// Devolve a chave de acesso do LiveKit para essa sala (áudio, câmera e tela).
import { getSql } from '../lib/db.js';
import { route, send, readJson, uuid, HttpError } from '../lib/http.js';
import { requireUser, requireChannelAccess } from '../lib/auth.js';
import { hasLiveKit, liveKitToken } from '../lib/livekit.js';

export default route({
  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);
    if (body.action === 'token') {
      if (!hasLiveKit()) throw new HttpError(503, 'livekit_missing', 'O áudio das salas ainda não foi configurado (LiveKit).');
      const channelId = uuid(body.channelId, 'sala');
      const channel = await requireChannelAccess(me.id, channelId);
      if (channel.kind !== 'voice') throw new HttpError(400, 'invalid', 'Isso não é uma sala de voz.');
      const out = await liveKitToken({ room: channelId, identity: me.id, name: me.display_name || me.handle || 'Alguém' });
      return send(res, 200, out);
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
