// Chave de entrada na sinalização das salas de voz (ver signal/server.mjs).
// O segredo só existe nas variáveis de ambiente; nunca no código.
import { createHmac } from 'node:crypto';

const env = () => ({
  url: (process.env.SIGNAL_URL || '').trim(),
  secret: process.env.SIGNAL_SECRET || '',
});

export function hasSignal() {
  const { url, secret } = env();
  return Boolean(url && secret.length >= 32);
}

// Servidores STUN do Google, como o Ecoa. Dá para trocar (ou somar um TURN)
// pela variável ICE_SERVERS com um JSON no formato do RTCPeerConnection.
export function iceServers() {
  try {
    const custom = JSON.parse(process.env.ICE_SERVERS || 'null');
    if (Array.isArray(custom) && custom.length) return custom;
  } catch {}
  return [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
}

export function signalToken({ user, channel, name, ttlMs = 12 * 60 * 60 * 1000 }) {
  const { url, secret } = env();
  const body = Buffer.from(JSON.stringify({ u: user, c: channel, n: name, exp: Date.now() + ttlMs })).toString('base64url');
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return { url, token: `${body}.${sig}`, iceServers: iceServers() };
}
