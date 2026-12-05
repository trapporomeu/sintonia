// Salas de voz P2P, como o Ecoa: cada navegador conecta direto nos outros da
// sala (WebRTC em malha). Para se acharem, eles trocam oferta, resposta e
// candidatos ICE por um "transporte":
//   httpTransport   pela API da Vercel e o banco Neon (padrão, sem servidor extra)
//   socketTransport pelo servidor Socket.IO em signal/ (opcional, mais rápido)
//
// Uso:
//   const mesh = SintoniaP2P.connect({ transport, iceServers, me, state, local, on... })
//   mesh.setTrack('mic' | 'camera' | 'screen', stream | null)
//   mesh.sendState()   // depois de silenciar, ligar câmera etc.
//   mesh.close()
(function () {
  'use strict';

  // Opus: correção de perdas (FEC) e um teto de bitrate bom para voz
  function tuneOpus(desc) {
    let sdp = desc.sdp;
    const m = sdp.match(/a=rtpmap:(\d+) opus\/48000/i);
    if (m) {
      const pt = m[1];
      const re = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
      const extra = { useinbandfec: '1', usedtx: '1', maxaveragebitrate: '64000' };
      if (re.test(sdp)) {
        sdp = sdp.replace(re, (line, params) => {
          const have = new Set(params.split(';').map((p) => p.split('=')[0].trim()));
          const add = Object.entries(extra).filter(([k]) => !have.has(k)).map(([k, v]) => `${k}=${v}`);
          return add.length ? `${line};${add.join(';')}` : line;
        });
      }
    }
    return { type: desc.type, sdp };
  }

  // ---------- Transporte pelo Socket.IO (servidor em signal/) ----------
  function socketTransport({ url, token }) {
    let socket = null;
    return {
      start(h) {
        socket = window.io(url, {
          auth: (cb) => cb({ token, state: h.state() }),
          transports: ['websocket', 'polling'],
          reconnectionDelay: 800,
          reconnectionDelayMax: 6000,
        });
        socket.on('connect', () => h.status('connected'));
        socket.io.on('reconnect_attempt', () => h.status('reconnecting'));
        socket.on('connect_error', (err) => {
          if (err?.message === 'unauthorized') h.error('A chave da sala expirou. Saia e entre de novo.');
          else h.status('reconnecting');
        });
        socket.on('voice:welcome', ({ peers }) => h.welcome(peers));
        socket.on('voice:peer-joined', ({ id, state }) => h.joined(id, state));
        socket.on('voice:peer-left', ({ id }) => h.left(id));
        socket.on('voice:state', ({ id, state }) => h.peerState(id, state));
        socket.on('voice:signal', ({ from, data }) => h.signal(from, data));
        socket.on('voice:replaced', () => h.error('Você entrou nesta sala em outra aba.'));
      },
      send(to, data) { socket?.emit('voice:signal', { to, data }); },
      sendState(state) { socket?.emit('voice:state', state); },
      close() {
        if (!socket) return;
        socket.removeAllListeners();
        socket.io.removeAllListeners?.();
        socket.disconnect();
      },
    };
  }

  // ---------- Transporte pela API (Vercel + Neon), sem servidor extra ----------
  // Cada navegador consulta /api/voice: a cada 0,6 s enquanto as ligações se
  // acertam, a cada 2,5 s depois. O que tem para mandar vai junto na consulta.
  function httpTransport({ post, channelId }) {
    const session = (crypto.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^\w-]/g, '');
    const known = new Map();   // id -> { session, sig }
    let h = null;
    let closed = false;
    let busy = false;
    let timer = null;
    let fastUntil = 0;
    let failures = 0;
    let out = [];

    const sigOf = (st) => JSON.stringify(st || {});
    function syncPeers(list, first = false) {
      const seen = new Set();
      for (const p of list) {
        seen.add(p.id);
        const k = known.get(p.id);
        if (!k) { known.set(p.id, { session: p.session, sig: sigOf(p.state) }); if (!first) h.joined(p.id, p.state); continue; }
        if (k.session !== p.session) {
          // Saiu e voltou: começa uma ligação nova
          h.left(p.id);
          known.set(p.id, { session: p.session, sig: sigOf(p.state) });
          h.joined(p.id, p.state);
          fastUntil = Date.now() + 15000;
        } else if (k.sig !== sigOf(p.state)) {
          k.sig = sigOf(p.state);
          h.peerState(p.id, p.state);
        }
      }
      for (const id of [...known.keys()]) if (!seen.has(id)) { known.delete(id); h.left(id); }
    }

    function schedule(ms) {
      if (closed) return;
      clearTimeout(timer);
      const base = out.length ? 40 : Date.now() < fastUntil ? 600 : 2500;
      timer = setTimeout(tick, ms ?? base * Math.min(1 + failures, 5));
    }

    async function tick() {
      if (closed || busy) return;
      busy = true;
      clearTimeout(timer);
      const items = out.splice(0, 60);
      try {
        const r = await post({ action: 'rtc-poll', channelId, session, state: h.state(), out: items });
        if (closed) return;
        if (r.replaced) { h.error('Você saiu da sala ou entrou nela em outra aba.'); return; }
        if (failures) h.status('connected');
        failures = 0;
        const before = known.size;
        syncPeers(r.peers || []);
        if (known.size !== before) fastUntil = Date.now() + 15000;
        for (const sgl of r.signals || []) {
          // recado de uma sessão que já acabou não serve
          if (known.get(sgl.from)?.session === sgl.fromSession) h.signal(sgl.from, sgl.data);
        }
        if ((r.signals || []).length || items.length) fastUntil = Math.max(fastUntil, Date.now() + 8000);
      } catch (err) {
        if (closed) return;
        out = items.concat(out);
        failures++;
        if (failures === 2) h.status('reconnecting');
      } finally {
        busy = false;
        schedule();
      }
    }

    return {
      async start(handlers) {
        h = handlers;
        fastUntil = Date.now() + 15000;
        try {
          const r = await post({ action: 'rtc-join', channelId, session, state: h.state() });
          if (closed) return;
          syncPeers(r.peers || [], true);
          h.status('connected');
          h.welcome(r.peers || [], { iceServers: r.iceServers });
          schedule(300);
        } catch (err) {
          if (!closed) h.error(err?.message || 'Não deu para conectar à sala. Tente de novo.');
        }
      },
      send(to, data) {
        const k = known.get(to);
        if (!k) return;
        out.push({ to, toSession: k.session, data });
        if (!busy) schedule(40);
      },
      sendState() {
        fastUntil = Math.max(fastUntil, Date.now() + 4000);
        if (!busy) schedule(40);
      },
      close() { closed = true; clearTimeout(timer); },
    };
  }

  function connect(opts) {
    const {
      transport, iceServers, me,
      state,          // () => { muted, deaf }
      local,          // () => { mic, camera, screen } (MediaStreams ou null)
      onPeers,        // (ids[]) quem está conectado na sala agora
      onVideo,        // (peerId, 'camera' | 'screen', stream | null)
      onAudio,        // (peerId, streamId, stream | null)
      onPeerState,    // (peerId, { muted, deaf })
      onStatus,       // ('connecting' | 'connected' | 'reconnecting')
      onError,        // (mensagem) erro que encerra a conexão
    } = opts;

    const peers = new Map();
    // STUN do Google, como o Ecoa; a API pode mandar outra lista (ICE_SERVERS)
    let ice = iceServers?.length ? iceServers : [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
    let closed = false;
    let welcomed = false;

    const fullState = () => {
      const s = state();
      const l = local();
      return { muted: !!s.muted, deaf: !!s.deaf, streams: { camera: l.camera?.id || null, screen: l.screen?.id || null } };
    };

    const joinTimer = setTimeout(() => {
      if (!welcomed && !closed) { close(); onError?.('Não deu para conectar à sala. Tente de novo.'); }
    }, 10000);

    const emitPeers = () => onPeers?.([...peers.keys()]);

    function send(to, data) { transport.send(to, data); }

    function addLocalTracks(peer) {
      const l = local();
      const mic = l.mic?.getAudioTracks()[0];
      if (mic) peer.senders.mic = peer.pc.addTrack(mic, l.mic);
      const cam = l.camera?.getVideoTracks()[0];
      if (cam) peer.senders.camera = [peer.pc.addTrack(cam, l.camera)];
      if (l.screen) peer.senders.screen = l.screen.getTracks().map((t) => peer.pc.addTrack(t, l.screen));
    }

    // Decide se um vídeo que chegou é câmera ou tela pelo id que a pessoa anunciou
    function routeVideo(peer) {
      for (const kind of ['camera', 'screen']) {
        const sid = peer.state?.streams?.[kind] || null;
        const stream = sid ? peer.streams.get(sid) : null;
        const live = stream && stream.getVideoTracks().some((t) => t.readyState === 'live') ? stream : null;
        if (peer.video[kind] !== live) {
          peer.video[kind] = live;
          onVideo?.(peer.id, kind, live);
        }
      }
    }

    // Quem já estava na sala abre a ligação; quem chega espera a oferta.
    // Se os dois oferecessem juntos, um teria de desfazer a própria oferta, e
    // alguns Chromium param de juntar candidatos ICE depois disso.
    function createPeer(id, initiator = false) {
      const pc = new RTCPeerConnection({ iceServers: ice });
      const peer = {
        id, pc,
        ready: initiator,         // pode mandar oferta
        polite: me > id,          // um lado cede na colisão de ofertas, o outro não
        makingOffer: false,
        ignoreOffer: false,
        senders: {},
        streams: new Map(),       // streamId -> MediaStream recebido
        audio: new Set(),         // streamIds de áudio já entregues
        video: { camera: null, screen: null },
        state: null,
        chain: Promise.resolve(),  // mensagens de sinal processadas uma de cada vez, na ordem
        pending: [],               // candidatos que chegaram antes da descrição remota
      };
      peers.set(id, peer);

      pc.onnegotiationneeded = async () => {
        if (!peer.ready) return;  // volta a disparar quando a sinalização estabilizar
        try {
          peer.makingOffer = true;
          const offer = await pc.createOffer();
          if (pc.signalingState !== 'stable') return;
          await pc.setLocalDescription(tuneOpus(offer));
          send(id, { description: pc.localDescription });
        } catch (err) {
          console.warn('[voz] oferta', err);
        } finally {
          peer.makingOffer = false;
        }
      };
      pc.onicecandidate = (e) => { if (e.candidate) send(id, { candidate: e.candidate }); };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') pc.restartIce();
      };
      pc.ontrack = (e) => {
        const stream = e.streams[0] || new MediaStream([e.track]);
        peer.streams.set(stream.id, stream);
        if (e.track.kind === 'audio') {
          if (!peer.audio.has(stream.id)) { peer.audio.add(stream.id); onAudio?.(id, stream.id, stream); }
          stream.addEventListener('removetrack', () => {
            if (!stream.getAudioTracks().length && peer.audio.delete(stream.id)) onAudio?.(id, stream.id, null);
          });
        } else {
          const recheck = () => routeVideo(peer);
          e.track.addEventListener('ended', recheck);
          e.track.addEventListener('unmute', recheck);
          stream.addEventListener('removetrack', recheck);
          routeVideo(peer);
        }
      };

      addLocalTracks(peer);
      emitPeers();
      return peer;
    }

    function dropPeer(id) {
      const peer = peers.get(id);
      if (!peer) return;
      peers.delete(id);
      try { peer.pc.close(); } catch {}
      for (const sid of peer.audio) onAudio?.(id, sid, null);
      for (const kind of ['camera', 'screen']) if (peer.video[kind]) onVideo?.(id, kind, null);
      emitPeers();
    }

    function onSignal({ from, data }) {
      if (!data) return;
      const peer = peers.get(from) || createPeer(from);
      peer.chain = peer.chain.then(() => handleSignal(peer, from, data));
    }

    async function handleSignal(peer, from, data) {
      if (peers.get(from) !== peer) return;
      const { pc } = peer;
      try {
        if (data.description) {
          const desc = data.description;
          const collision = desc.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
          peer.ignoreOffer = !peer.polite && collision;
          if (peer.ignoreOffer) return;
          await pc.setRemoteDescription(desc);   // o lado educado desfaz a própria oferta sozinho
          for (const c of peer.pending.splice(0)) { try { await pc.addIceCandidate(c); } catch {} }
          if (desc.type === 'offer') {
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(tuneOpus(answer));
            send(from, { description: pc.localDescription });
            peer.ready = true;
          }
        } else if (data.candidate) {
          if (!pc.remoteDescription) { peer.pending.push(data.candidate); return; }
          try { await pc.addIceCandidate(data.candidate); } catch (err) { if (!peer.ignoreOffer) throw err; }
        }
      } catch (err) {
        console.warn('[voz] sinal', err);
      }
    }

    function setPeerState(id, st) {
      const peer = peers.get(id);
      if (!peer) return;
      peer.state = st;
      onPeerState?.(id, { muted: !!st?.muted, deaf: !!st?.deaf });
      routeVideo(peer);
    }

    function welcome(list, extra) {
      if (extra?.iceServers?.length) ice = extra.iceServers;
      welcomed = true;
      clearTimeout(joinTimer);
      const ids = new Set(list.map((p) => p.id));
      for (const id of [...peers.keys()]) if (!ids.has(id)) dropPeer(id);
      for (const p of list) {
        // Depois de uma queda, recomeça a ligação com quem ainda está na sala
        if (peers.has(p.id)) dropPeer(p.id);
        createPeer(p.id, false);
        setPeerState(p.id, p.state);
      }
      emitPeers();
    }

    transport.start({
      state: fullState,
      welcome,
      joined(id, st) {
        if (peers.has(id)) dropPeer(id);
        createPeer(id, true);
        setPeerState(id, st);
      },
      left: dropPeer,
      peerState: setPeerState,
      signal: (from, data) => onSignal({ from, data }),
      status: (st) => onStatus?.(st),
      error(msg) { if (closed) return; close(); onError?.(msg); },
    });

    function setTrack(kind, stream) {
      for (const peer of peers.values()) {
        const { pc, senders } = peer;
        if (kind === 'mic') {
          const track = stream?.getAudioTracks()[0] || null;
          if (senders.mic) senders.mic.replaceTrack(track).catch(() => {});
          else if (track) senders.mic = pc.addTrack(track, stream);
          continue;
        }
        for (const s of senders[kind] || []) { try { pc.removeTrack(s); } catch {} }
        senders[kind] = stream ? stream.getTracks().map((t) => pc.addTrack(t, stream)) : [];
      }
      sendState();
    }

    function sendState() {
      if (!closed) transport.sendState(fullState());
    }

    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(joinTimer);
      for (const id of [...peers.keys()]) dropPeer(id);
      transport.close();
    }

    onStatus?.('connecting');
    return { setTrack, sendState, close, get peers() { return [...peers.keys()]; } };
  }

  window.SintoniaP2P = { connect, socketTransport, httpTransport };
})();
