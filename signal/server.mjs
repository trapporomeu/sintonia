// Sinalização das salas de voz (igual à ideia do Ecoa): os navegadores se falam
// direto (WebRTC, P2P); este servidor só apresenta um ao outro e repassa as
// mensagens de "como me conectar" (oferta, resposta, candidatos ICE).
// Não passa áudio nem vídeo por aqui.
//
// Precisa de duas variáveis de ambiente:
//   SIGNAL_SECRET    o mesmo segredo cadastrado na Vercel (assina as chaves de entrada)
//   ALLOWED_ORIGINS  endereços do site separados por vírgula, ex.: https://sintonia.vercel.app
// Opcional: PORT (o Render define sozinho).
import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Server } from 'socket.io';

const SECRET = process.env.SIGNAL_SECRET || '';
const ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const PORT = Number(process.env.PORT) || 5181;

if (SECRET.length < 32) {
  console.error('SIGNAL_SECRET precisa ter pelo menos 32 caracteres.');
  process.exit(1);
}

// Chave de entrada: base64url(JSON {u, c, n, exp}) + "." + HMAC-SHA256 em base64url.
// Quem gera é a API da Vercel (/api/voice), depois de conferir que a pessoa é do grupo.
function verify(token) {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', SECRET).update(body).digest();
  let got;
  try { got = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!data || typeof data.u !== 'string' || typeof data.c !== 'string' || !(data.exp > Date.now())) return null;
  return data;
}

const server = http.createServer((req, res) => {
  // Página simples para o Render (e você) saberem que está no ar
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Sinalização da Sintonia no ar.');
});

const io = new Server(server, {
  cors: { origin: ORIGINS.length ? ORIGINS : false },
  maxHttpBufferSize: 64 * 1024,
  pingInterval: 20000,
  pingTimeout: 20000,
});

// sala -> Map(userId -> { socket, state })
const rooms = new Map();
const room = (id) => rooms.get(id) || rooms.set(id, new Map()).get(id);

const cleanState = (s) => ({
  muted: !!s?.muted,
  deaf: !!s?.deaf,
  streams: {
    camera: typeof s?.streams?.camera === 'string' ? s.streams.camera.slice(0, 100) : null,
    screen: typeof s?.streams?.screen === 'string' ? s.streams.screen.slice(0, 100) : null,
  },
});

io.use((socket, next) => {
  const data = verify(socket.handshake.auth?.token);
  if (!data) return next(new Error('unauthorized'));
  socket.data.user = data.u;
  socket.data.channel = data.c;
  next();
});

io.on('connection', (socket) => {
  const { user, channel } = socket.data;
  const peers = room(channel);

  // A mesma pessoa abriu outra aba: a conexão antiga sai
  const old = peers.get(user);
  if (old && old.socket.id !== socket.id) {
    old.socket.emit('voice:replaced');
    old.socket.disconnect(true);
  }

  const me = { socket, state: cleanState(socket.handshake.auth?.state) };
  peers.set(user, me);
  socket.join(channel);

  socket.emit('voice:welcome', {
    you: user,
    peers: [...peers].filter(([id]) => id !== user).map(([id, p]) => ({ id, state: p.state })),
  });
  socket.to(channel).emit('voice:peer-joined', { id: user, state: me.state });

  socket.on('voice:signal', (msg) => {
    if (!msg || typeof msg.to !== 'string') return;
    const target = peers.get(msg.to);
    if (!target) return;
    target.socket.emit('voice:signal', { from: user, data: msg.data });
  });

  socket.on('voice:state', (s) => {
    if (peers.get(user) !== me) return;
    me.state = cleanState(s);
    socket.to(channel).emit('voice:state', { id: user, state: me.state });
  });

  socket.on('disconnect', () => {
    if (peers.get(user) !== me) return;
    peers.delete(user);
    if (!peers.size) rooms.delete(channel);
    io.to(channel).emit('voice:peer-left', { id: user });
  });
});

server.listen(PORT, () => {
  console.log(`Sinalização em http://localhost:${PORT}`);
  console.log(ORIGINS.length ? `Aceitando: ${ORIGINS.join(', ')}` : 'ALLOWED_ORIGINS vazio: nenhum site pode conectar.');
});
