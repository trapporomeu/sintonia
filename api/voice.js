// POST /api/voice { channelId | null, muted, deaf }
//   Marca em qual sala de voz você está. O navegador repete a cada ~10 s;
//   quem some por mais de 30 s deixa de aparecer na sala.
//
// Áudio, câmera e tela vão direto entre os navegadores (P2P), como no Ecoa.
// Para se acharem, eles trocam oferta, resposta e candidatos ICE. Isso passa
// por aqui, guardado no Neon (tabela voice_signals):
//   POST { action: "rtc-join", channelId, session, state }
//        -> { peers: [{ id, session, state }], iceServers }
//   POST { action: "rtc-poll", channelId, session, state, out: [{ to, toSession, data }] }
//        -> { peers, signals: [{ from, fromSession, data }] }
//        ou { replaced: true } se a pessoa saiu ou entrou na sala por outra aba
//   state = { muted, deaf, streams: { camera, screen } }
//
// Opcional: com SIGNAL_URL e SIGNAL_SECRET (servidor em signal/), a troca
// passa por Socket.IO, mais rápida. Aí vale { action: "token", channelId }.
import { getSql } from '../lib/db.js';
import { route, send, readJson, uuid, HttpError } from '../lib/http.js';
import { requireUser, requireChannelAccess } from '../lib/auth.js';
import { hasSignal, signalToken, iceServers } from '../lib/signal.js';

const ALIVE = '15 seconds';         // some da ligação quem não consulta há mais que isso
const MAX_OUT = 60;                 // mensagens por consulta
const MAX_SIGNAL = 32 * 1024;       // uma oferta com vídeo e tela fica bem abaixo disso

const session = (v) => {
  if (typeof v !== 'string' || !/^[\w-]{8,64}$/.test(v)) throw new HttpError(400, 'invalid', 'Sessão inválida.');
  return v;
};
const cleanState = (s) => ({
  muted: !!s?.muted,
  deaf: !!s?.deaf,
  streams: {
    camera: typeof s?.streams?.camera === 'string' ? s.streams.camera.slice(0, 100) : null,
    screen: typeof s?.streams?.screen === 'string' ? s.streams.screen.slice(0, 100) : null,
  },
});

async function voiceChannel(userId, id) {
  const channelId = uuid(id, 'sala');
  const channel = await requireChannelAccess(userId, channelId);
  if (channel.kind !== 'voice') throw new HttpError(400, 'invalid', 'Isso não é uma sala de voz.');
  return channelId;
}

async function peersOf(sql, channelId, me) {
  const rows = await sql`
    select user_id, session, muted, deaf, streams from voice_presence
    where channel_id = ${channelId} and user_id <> ${me} and session is not null
      and updated_at > now() - ${ALIVE}::interval`;
  return rows.map((r) => ({ id: r.user_id, session: r.session, state: { muted: r.muted, deaf: r.deaf, streams: r.streams || {} } }));
}

export default route({
  async POST(req, res) {
    const me = await requireUser(req);
    const sql = getSql();
    const body = await readJson(req);

    if (body.action === 'token') {
      if (!hasSignal()) throw new HttpError(503, 'signal_missing', 'A sinalização por Socket.IO não está configurada.');
      const channelId = await voiceChannel(me.id, body.channelId);
      return send(res, 200, signalToken({ user: me.id, channel: channelId, name: me.display_name || me.handle || 'Alguém' }));
    }

    if (body.action === 'rtc-join') {
      const channelId = await voiceChannel(me.id, body.channelId);
      const sid = session(body.session);
      const st = cleanState(body.state);
      await sql.transaction([
        sql`insert into voice_presence (user_id, channel_id, muted, deaf, session, streams, updated_at)
            values (${me.id}, ${channelId}, ${st.muted}, ${st.deaf}, ${sid}, ${JSON.stringify(st.streams)}::jsonb, now())
            on conflict (user_id) do update
              set channel_id = excluded.channel_id, muted = excluded.muted, deaf = excluded.deaf,
                  session = excluded.session, streams = excluded.streams, updated_at = now()`,
        // recados velhos (para mim ou de sessões que já acabaram) não servem mais
        sql`delete from voice_signals where to_user = ${me.id} or created_at < now() - interval '2 minutes'`,
      ]);
      return send(res, 200, { peers: await peersOf(sql, channelId, me.id), iceServers: iceServers() });
    }

    if (body.action === 'rtc-poll') {
      const channelId = uuid(body.channelId, 'sala');
      const sid = session(body.session);
      const st = cleanState(body.state);
      const [row] = await sql`select channel_id, session from voice_presence where user_id = ${me.id}`;
      // Entrou nesta sala por outra aba (ou foi para outra sala): esta ligação acaba
      if (row && row.session && (row.session !== sid || row.channel_id !== channelId)) return send(res, 200, { replaced: true });
      // Saiu da sala (uma consulta atrasada não pode recolocar a pessoa lá)
      if (!row) return send(res, 200, { replaced: true });

      const out = Array.isArray(body.out) ? body.out.slice(0, MAX_OUT) : [];
      const msgs = [];
      for (const m of out) {
        if (!m || typeof m.to !== 'string' || typeof m.toSession !== 'string') continue;
        const data = JSON.stringify(m.data ?? null);
        if (data.length > MAX_SIGNAL) continue;
        msgs.push({ to: uuid(m.to, 'pessoa'), toSession: session(m.toSession), data });
      }

      const [, , signals, peers] = await sql.transaction([
        sql`insert into voice_presence (user_id, channel_id, muted, deaf, session, streams, updated_at)
            values (${me.id}, ${channelId}, ${st.muted}, ${st.deaf}, ${sid}, ${JSON.stringify(st.streams)}::jsonb, now())
            on conflict (user_id) do update
              set channel_id = excluded.channel_id, muted = excluded.muted, deaf = excluded.deaf,
                  session = excluded.session, streams = excluded.streams, updated_at = now()`,
        // só entrega para quem está nesta sala, nesta sessão
        sql`insert into voice_signals (channel_id, from_user, from_session, to_user, to_session, data)
            select ${channelId}, ${me.id}, ${sid}, m.to_user, m.to_session, m.data
            from jsonb_to_recordset(${JSON.stringify(msgs.map((m) => ({ to_user: m.to, to_session: m.toSession, data: JSON.parse(m.data) })))}::jsonb)
                 as m(to_user uuid, to_session text, data jsonb)
            join voice_presence p on p.user_id = m.to_user and p.session = m.to_session and p.channel_id = ${channelId}`,
        sql`delete from voice_signals
            where to_user = ${me.id} and to_session = ${sid} and channel_id = ${channelId}
            returning id, from_user, from_session, data`,
        sql`select user_id, session, muted, deaf, streams from voice_presence
            where channel_id = ${channelId} and user_id <> ${me.id} and session is not null
              and updated_at > now() - ${ALIVE}::interval`,
      ]);
      signals.sort((a, b) => Number(a.id) - Number(b.id));
      return send(res, 200, {
        peers: peers.map((r) => ({ id: r.user_id, session: r.session, state: { muted: r.muted, deaf: r.deaf, streams: r.streams || {} } })),
        signals: signals.map((s) => ({ from: s.from_user, fromSession: s.from_session, data: s.data })),
      });
    }

    if (body.channelId === null || body.channelId === undefined) {
      await sql.transaction([
        sql`delete from voice_presence where user_id = ${me.id}`,
        sql`delete from voice_signals where to_user = ${me.id} or from_user = ${me.id}`,
      ]);
      return send(res, 200, { channelId: null });
    }
    const channelId = await voiceChannel(me.id, body.channelId);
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
