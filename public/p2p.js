// Salas de voz P2P, como o Ecoa: cada navegador conecta direto nos outros da
// sala (WebRTC em malha). O servidor de sinalização (signal/server.mjs) só
// apresenta as pessoas e repassa oferta, resposta e candidatos ICE.
//
// Uso:
//   const mesh = SintoniaP2P.connect({ url, token, iceServers, state, local, on... })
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

  function connect(opts) {
    const {
      url, token, iceServers, me,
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
    let closed = false;
    let welcomed = false;

    const fullState = () => {
      const s = state();
      const l = local();
      return { muted: !!s.muted, deaf: !!s.deaf, streams: { camera: l.camera?.id || null, screen: l.screen?.id || null } };
    };

    const socket = window.io(url, {
      auth: (cb) => cb({ token, state: fullState() }),
      transports: ['websocket', 'polling'],
      reconnectionDelay: 800,
      reconnectionDelayMax: 6000,
    });

    const joinTimer = setTimeout(() => {
      if (!welcomed && !closed) { close(); onError?.('Não deu para conectar à sala. Tente de novo.'); }
    }, 10000);

    const emitPeers = () => onPeers?.([...peers.keys()]);

    function send(to, data) { socket.emit('voice:signal', { to, data }); }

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
      const pc = new RTCPeerConnection({ iceServers });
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

    socket.on('connect', () => onStatus?.('connected'));
    socket.io.on('reconnect_attempt', () => onStatus?.('reconnecting'));
    socket.on('connect_error', (err) => {
      if (err?.message === 'unauthorized') { close(); onError?.('A chave da sala expirou. Saia e entre de novo.'); }
      else onStatus?.('reconnecting');
    });
    socket.on('voice:welcome', ({ peers: list }) => {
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
    });
    socket.on('voice:peer-joined', ({ id, state: st }) => {
      if (peers.has(id)) dropPeer(id);
      createPeer(id, true);
      setPeerState(id, st);
    });
    socket.on('voice:peer-left', ({ id }) => dropPeer(id));
    socket.on('voice:state', ({ id, state: st }) => setPeerState(id, st));
    socket.on('voice:signal', onSignal);
    socket.on('voice:replaced', () => { close(); onError?.('Você entrou nesta sala em outra aba.'); });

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
      if (!closed) socket.emit('voice:state', fullState());
    }

    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(joinTimer);
      for (const id of [...peers.keys()]) dropPeer(id);
      socket.removeAllListeners();
      socket.io.removeAllListeners?.();
      socket.disconnect();
    }

    onStatus?.('connecting');
    return { setTrack, sendState, close, get peers() { return [...peers.keys()]; } };
  }

  window.SintoniaP2P = { connect };
})();
