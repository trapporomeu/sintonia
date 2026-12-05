// Áudio e vídeo das salas de voz via LiveKit (https://livekit.io).
// As chaves só existem nas variáveis de ambiente da Vercel; nunca no código.
import { AccessToken } from 'livekit-server-sdk';

const env = () => ({
  url: process.env.LIVEKIT_URL,
  key: process.env.LIVEKIT_API_KEY,
  secret: process.env.LIVEKIT_API_SECRET,
});

export function hasLiveKit() {
  const { url, key, secret } = env();
  return !!(url && key && secret);
}

// Uma sala do LiveKit por sala de voz; a identidade é o id do usuário.
export async function liveKitToken({ room, identity, name }) {
  const { url, key, secret } = env();
  const at = new AccessToken(key, secret, { identity, name, ttl: '2h' });
  at.addGrant({ room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: false });
  return { url, token: await at.toJwt() };
}
