// Sintonia: app de grupos, canais de texto e salas de voz.
//
// Dois modos, escolhidos sozinhos ao abrir:
//   remoto: GET /api/health diz db "ok". Contas, grupos e mensagens vêm do
//           Postgres (Neon) pela API em /api. As mensagens se atualizam a cada
//           3 s e a barra lateral a cada 8 s.
//   demo:   sem banco. Tudo fica no localStorage, as outras pessoas são
//           simuladas e uma faixa no topo explica o motivo.
//
// Voz: a presença na sala (quem está, quem silenciou) passa pelo banco.
// Áudio, câmera e tela vão direto entre os navegadores (p2p.js, WebRTC),
// quando a sinalização está configurada (SIGNAL_URL na Vercel).

(() => {
  'use strict';

  const ICON = (name) => `assets/icons/${name}.png`;
  const icon = (name, cls = '') => `<span class="icon ${cls}" style="--src:url(${ICON(name)})"></span>`;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const PALETTES = [
    ['#ffb347', '#ff6b6b'], ['#ff8a5c', '#e0457b'], ['#f7c948', '#f08a24'],
    ['#5ee0a0', '#1fa67a'], ['#6ec6ff', '#4f7cff'], ['#c08cff', '#7a5cff'],
    ['#ff9ec7', '#ff5c8a'], ['#9be15d', '#3bb273'],
  ];
  const EMOJIS = ['😀','😂','🥲','😍','😎','🤔','😴','😭','🥳','😅','🙃','😬','🤯','🫡','👀','🙌','👏','👍','👎','🙏','💪','🔥','✨','❤️','💛','🧡','💯','🎉','☕','🍕','⚽','🎮'];
  const QUICK = ['🔥', '❤️', '😂', '👍'];
  const STORE = 'roda-state-v1';
  const ACTIVE = 'roda-active';

  let MODE = 'demo';      // 'remote' | 'demo'
  let ME = 'me';          // id do usuário atual
  let me = null;          // { name, handle, guest, pal }
  let state = null;
  let replyTo = null;
  let query = '';
  const imageCache = {};
  const lastSig = {};
  const voice = { cid: null, muted: false, deaf: false, cam: null, screen: null, mic: null, analyser: null, speaking: new Set(),
    mesh: null, remote: {}, meters: {} };   // mesh: ligações P2P; remote[id] = { cam, screen }; meters[id] = medidor de voz
  let P2P = false;        // como os navegadores se acham: 'neon' (pela API, padrão) ou 'socket' (servidor em signal/)
  let editing = null;     // { cid, mid, text } mensagem sendo editada
  const more = {};        // cid -> ainda há mensagens antigas no servidor
  const loadingOlder = {};
  const newMark = {};     // cid -> { count, id } onde começa o "Novas"
  const embedCache = {};  // url -> prévia do link (ou { none: true })
  const searchRes = {};   // cid -> { key, list } resultado da busca no servidor
  let stickBottom = true; // a conversa está no fim? (mantém no fim quando imagens carregam)

  // ---------- API ----------
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      location.replace('index.html?sair=1');
      throw new Error(data.message || 'Sessão expirada.');
    }
    if (!res.ok) {
      const err = new Error(data.message || 'Algo deu errado. Tente de novo.');
      err.code = data.error;
      throw err;
    }
    return data;
  }

  // Executa uma ação remota mostrando o erro em vez de quebrar a tela
  async function attempt(fn) {
    try { return await fn(); }
    catch (err) { toast(err.message || 'Algo deu errado.'); return undefined; }
  }

  // ---------- Dados de demonstração ----------
  function seed() {
    const now = Date.now();
    const min = 60e3, h = 60 * min, d = 24 * h;
    const users = {
      ana: { name: 'Ana Ribeiro', handle: 'ana.ribeiro', pal: 0, status: 'online', note: 'fazendo café' },
      bruno: { name: 'Bruno Kato', handle: 'bruno.kato', pal: 4, status: 'online', note: 'jogando' },
      carla: { name: 'Carla Nunes', handle: 'carla.nunes', pal: 5, status: 'online', note: '' },
      diego: { name: 'Diego Prates', handle: 'diego.p', pal: 3, status: 'online', note: 'no ônibus' },
      elisa: { name: 'Elisa Moura', handle: 'elisa.m', pal: 6, status: 'offline', note: '' },
      fabio: { name: 'Fábio Lins', handle: 'fabio.lins', pal: 2, status: 'offline', note: '' },
      helena: { name: 'Helena Duarte', handle: 'helena.d', pal: 7, status: 'offline', note: '' },
      igor: { name: 'Igor Sales', handle: 'igor.s', pal: 1, status: 'offline', note: '' },
      joana: { name: 'Joana Pires', handle: 'joana.p', pal: 5, status: 'online', note: '' },
    };
    const msg = (author, text, ago, extra = {}) => ({ id: uid(), author, text, ts: now - ago, reactions: {}, ...extra });

    const geral = [
      msg('ana', 'Bom dia, gente. Alguém viu o jogo ontem?', d + 3 * h),
      msg('bruno', 'Vi sim, que final de jogo', d + 3 * h - 2 * min),
      msg('bruno', 'Ainda tô processando aquele pênalti', d + 3 * h - 3 * min),
      msg('carla', 'Eu dormi no intervalo, nem me fala', d + 2 * h, { reactions: { '😂': ['ana', 'bruno'] } }),
      msg('diego', 'Sábado tem churrasco lá em casa. Quem topa?', 3 * h, { reactions: { '🔥': ['ana', 'carla', 'bruno'], '👍': ['elisa'] } }),
      msg('ana', 'Topo! Levo a farofa', 3 * h - 4 * min),
      msg('carla', 'Eu levo o violão, mas só sei tocar **duas** músicas', 2 * h + 40 * min),
      msg('bruno', 'Que horas? Saio do trabalho meio-dia', 2 * h),
      msg('diego', 'A partir das 13h. Endereço: `Rua das Acácias, 120`', 2 * h - 3 * min, { pinned: true }),
      msg('ana', '@todos confirmem até quinta pra gente calcular a carne', 50 * min, { pinned: true }),
      msg('carla', 'Sobremesa vai ser ||pudim da vó||', 20 * min, { reactions: { '❤️': ['ana', 'diego'] } }),
    ];
    const avisos = [
      msg('ana', 'Combinados do grupo:\n1. Respeito sempre\n2. Meme vai no #memes\n3. Áudio de mais de 2 minutos só com aviso antes', 5 * d, { pinned: true }),
    ];
    const memes = [
      msg('bruno', 'Quando o despertador toca no domingo achando que é segunda', 6 * h, { reactions: { '😂': ['carla', 'diego', 'ana'] } }),
      msg('diego', 'kkkkkkk real demais', 5 * h),
      msg('carla', 'Clássico da internet: https://youtu.be/dQw4w9WgXcQ', 4 * h, { reactions: { '😂': ['bruno'] } }),
    ];
    const estudos = [
      msg('elisa', 'Prova de cálculo é dia 12. Vamos estudar juntos na sala de voz?', 2 * d),
      msg('carla', 'Bora, tenho dúvida em integral por partes', 2 * d - 30 * min),
      msg('elisa', 'Dica: ```∫u dv = uv - ∫v du``` e escolhe o *u* pelo LIATE', 2 * d - 35 * min, { reactions: { '👍': ['carla'] } }),
    ];
    const pelada = [
      msg('fabio', 'Quinta tem pelada às 20h, quadra de sempre', 26 * h),
      msg('diego', 'Tô dentro', 25 * h),
      msg('bruno', 'Eu também, mas vou no gol porque tô sem fôlego', 24 * h, { reactions: { '😂': ['fabio', 'diego'] } }),
    ];

    return {
      users,
      groups: [
        {
          id: 'g-roda', name: 'Turma da Fogueira', pal: 0, owner: 'ana', invite: 'demo0001',
          members: ['me', 'ana', 'bruno', 'carla', 'diego', 'elisa', 'fabio'],
          channels: [
            { id: 'c-geral', type: 'text', name: 'geral', topic: 'Papo livre da turma' },
            { id: 'c-avisos', type: 'text', name: 'avisos', topic: 'Só o que importa' },
            { id: 'c-memes', type: 'text', name: 'memes', topic: 'Sem contexto' },
            { id: 'v-sala', type: 'voice', name: 'Sala de estar', occupants: ['bruno', 'carla'] },
            { id: 'v-jogos', type: 'voice', name: 'Jogatina', occupants: [] },
          ],
        },
        {
          id: 'g-estudos', name: 'Grupo de Estudos', pal: 5, owner: 'elisa', invite: 'demo0002',
          members: ['me', 'elisa', 'carla', 'ana'],
          channels: [
            { id: 'c-estudos', type: 'text', name: 'duvidas', topic: 'Pergunte sem vergonha' },
            { id: 'v-estudo', type: 'voice', name: 'Biblioteca', occupants: ['elisa'] },
          ],
        },
        {
          id: 'g-pelada', name: 'Pelada de Quinta', pal: 3, owner: 'fabio', invite: 'demo0003',
          members: ['me', 'fabio', 'diego', 'bruno'],
          channels: [
            { id: 'c-pelada', type: 'text', name: 'combinados', topic: 'Quinta, 20h' },
            { id: 'v-vestiario', type: 'voice', name: 'Vestiário', occupants: [] },
          ],
        },
      ],
      messages: {
        'c-geral': geral, 'c-avisos': avisos, 'c-memes': memes, 'c-estudos': estudos, 'c-pelada': pelada,
        'dm-ana': [
          msg('ana', 'Ei, você vai no churrasco sábado?', 45 * min),
          msg('me', 'Vou sim! Levo o quê?', 43 * min),
          msg('ana', 'Traz gelo, por favor. Ninguém nunca lembra do gelo', 40 * min),
        ],
        'dm-bruno': [msg('bruno', 'Bora jogar hoje à noite? Entro na Jogatina umas 21h', d)],
      },
      // Amigos: friend, incoming (pediram pra você), outgoing (você pediu), blocked
      friends: { ana: 'friend', bruno: 'friend', carla: 'friend', elisa: 'friend', diego: 'incoming', helena: 'outgoing', igor: 'blocked' },
      dms: [{ id: 'dm-ana', with: 'ana', lastAt: now - 40 * min }, { id: 'dm-bruno', with: 'bruno', lastAt: now - d }],
      active: { group: '@me', dm: null, channel: { 'g-roda': 'c-geral', 'g-estudos': 'c-estudos', 'g-pelada': 'c-pelada' } },
      unread: { 'c-memes': 2, 'c-pelada': 1, 'dm-ana': 1 },
      voiceState: {},
      showMembers: true,
    };
  }

  function save() {
    if (MODE === 'remote') {
      localStorage.setItem(ACTIVE, JSON.stringify({ active: state.active, showMembers: state.showMembers }));
      return;
    }
    try { localStorage.setItem(STORE, JSON.stringify(state)); }
    catch { toast('Sem espaço no navegador para salvar tudo (imagens grandes?).'); }
  }

  // ---------- Acesso aos dados ----------
  // "@me" = página inicial: Amigos e conversas diretas
  const HOME = '@me';
  const isHome = () => state.active.group === HOME;
  const group = () => (isHome() ? null : state.groups.find((g) => g.id === state.active.group) || null);
  const dmById = (id) => state.dms.find((d) => d.id === id);
  const dmChannel = (d) => ({ id: d.id, type: 'text', dm: true, with: d.with, name: user(d.with).name, topic: '' });
  const channel = () => {
    if (isHome()) { const d = dmById(state.active.dm); return d ? dmChannel(d) : null; }
    const g = group();
    if (!g) return null;
    return g.channels.find((c) => c.id === state.active.channel[g.id]) || g.channels.find((c) => c.type === 'text') || g.channels[0] || null;
  };
  const findChannel = (cid) => {
    for (const g of state.groups) { const c = g.channels.find((x) => x.id === cid); if (c) return { g, c }; }
    const d = dmById(cid);
    return d ? { c: dmChannel(d), dm: d } : {};
  };
  // Grupo inválido (saiu, foi apagado): volta para o primeiro grupo ou para a página inicial
  function normalizeActive() {
    state.active ||= { group: HOME, channel: {} };
    state.active.channel ||= {};
    if (!isHome() && !group()) state.active.group = state.groups[0]?.id || HOME;
    if (isHome() && state.active.dm && !dmById(state.active.dm)) state.active.dm = null;
  }
  const relation = (id) => state.friends[id] || null;
  const friendIds = (kind) => Object.keys(state.friends).filter((id) => state.friends[id] === kind);
  const pendingIn = () => friendIds('incoming').length;
  // Amigos numa sala de voz agora (no demo, calculado a partir dos grupos)
  function activeNow() {
    if (MODE === 'remote') return state.activeNow;
    const out = [];
    for (const g of state.groups) for (const c of g.channels) {
      if (c.type !== 'voice') continue;
      for (const id of c.occupants) if (relation(id) === 'friend') out.push({ user: id, room: c.name, group: g.name, groupId: g.id, channelId: c.id });
    }
    return out;
  }
  const user = (id) => (id === ME
    ? { name: me.name, handle: me.handle, pal: me.pal ?? 0, about: me.about || '', banner: me.banner ?? null,
        status: 'online', presence: me.presence || 'online', note: me.guest ? 'visitante' : '' }
    : state.users[id] || { name: 'Alguém', pal: 1, status: 'offline' });
  const first = (name) => name.split(' ')[0];
  const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
  const isMuted = (id) => (id === ME ? voice.muted || voice.deaf : !!(state.voiceState?.[id]?.muted || state.voiceState?.[id]?.deaf));

  function avatar(id, size = '', withStatus = false) {
    const u = user(id);
    const [c1, c2] = PALETTES[(u.pal ?? 0) % PALETTES.length];
    const p = u.status !== 'online' || u.presence === 'invisible' ? '' : (u.presence === 'idle' || u.presence === 'dnd') ? u.presence : 'online';
    const st = withStatus ? `<span class="status ${p}"></span>` : '';
    return `<span class="avatar ${size}" data-user="${id}" style="--c1:${c1};--c2:${c2}">${esc(initials(u.name))}${st}</span>`;
  }

  // ---------- Formatação de mensagens ----------
  function format(text, highlight = '') {
    const slots = [];
    const keep = (html) => `\u0000${slots.push(html) - 1}\u0000`;
    let s = esc(text);
    s = s.replace(/```([\s\S]+?)```/g, (_, code) => keep(`<pre><code>${code.trim()}</code></pre>`));
    s = s.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`));
    s = s.replace(/(https?:\/\/[^\s<]+)/g, (url) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`));
    s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/\|\|(.+?)\|\|/g, '<span class="spoiler" title="Spoiler: clique para ver">$1</span>');
    s = s.replace(/@([\p{L}\d._-]+)/gu, (m, name) => (isMentionName(name) ? `<span class="mention">@${name}</span>` : m));
    if (highlight) {
      const re = new RegExp(`(${highlight.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![^<]*>)`, 'gi');
      s = s.replace(re, '<mark>$1</mark>');
    }
    s = s.replace(/\n/g, '<br>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[i]);
  }
  function isMentionName(name) {
    const n = name.toLowerCase();
    if (n === 'todos' || n === 'everyone') return true;
    const g = group();
    return !!g && g.members.some((id) => first(user(id).name).toLowerCase() === n);
  }
  const mentionsMe = (text) => {
    const t = text.toLowerCase();
    return t.includes('@todos') || t.includes('@' + first(me.name).toLowerCase());
  };

  const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dateFmt = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' });
  function dayLabel(ts) {
    const d = new Date(ts); const today = new Date();
    const y = new Date(); y.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'Hoje';
    if (d.toDateString() === y.toDateString()) return 'Ontem';
    return dateFmt.format(d);
  }
  function stamp(ts) {
    const label = dayLabel(ts);
    const t = timeFmt.format(ts);
    return label === 'Hoje' ? `Hoje às ${t}` : label === 'Ontem' ? `Ontem às ${t}` : `${label}, ${t}`;
  }

  // ---------- Renderização ----------
  function renderRail() {
    const g = group();
    const homeBadge = pendingIn() + state.dms.reduce((n, d) => n + (state.unread[d.id] || 0), 0);
    $('rail').innerHTML = `
      <div class="rail-item home ${isHome() ? 'active' : ''}"><span class="rail-pill"></span>
        <button class="rail-button" data-tip="Amigos e conversas" aria-label="Amigos e conversas diretas">${icon('campfire')}</button>
        ${homeBadge ? `<span class="badge rail-badge">${Math.min(homeBadge, 99)}</span>` : ''}</div>
      <span class="rail-sep"></span>
      ${state.groups.map((x) => {
        const [c1, c2] = PALETTES[x.pal % PALETTES.length];
        const unread = (!g || x.id !== g.id) && x.channels.some((c) => state.unread[c.id]);
        return `<div class="rail-item ${g && x.id === g.id ? 'active' : ''} ${unread ? 'unread' : ''}"><span class="rail-pill"></span>
          <button class="rail-button group" data-group="${x.id}" data-tip="${esc(x.name)}" aria-label="${esc(x.name)}" style="--c1:${c1};--c2:${c2}">${esc(initials(x.name))}</button></div>`;
      }).join('')}
      <div class="rail-item rail-action"><button class="rail-button" id="add-group" data-tip="Criar ou entrar num grupo" aria-label="Criar ou entrar num grupo">${icon('plus')}</button></div>`;
  }

  // ---------- Categorias ----------
  const isOwner = (g) => !!g && g.owner === ME;
  const COLLAPSED = 'roda-collapsed';
  const collapsed = new Set((() => { try { return JSON.parse(localStorage.getItem(COLLAPSED)) || []; } catch { return []; } })());
  function toggleCategory(id) {
    if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
    localStorage.setItem(COLLAPSED, JSON.stringify([...collapsed]));
    renderSidebar();
  }
  // Dados do modo demonstração salvos antes das categorias: cria as duas de sempre
  function ensureCategories(g) {
    if (g.categories) return;
    const t = { id: 'k-' + uid(), name: 'Canais de texto' }, v = { id: 'k-' + uid(), name: 'Canais de voz' };
    g.categories = [t, v];
    for (const c of g.channels) if (c.category === undefined) c.category = c.type === 'voice' ? v.id : t.id;
  }

  function renderSidebar() {
    const g = group(); const cur = channel();
    $('group-name').textContent = g ? g.name : 'Sintonia';
    $('group-name').hidden = !g;
    $('invite-btn').hidden = !g;
    $('find-btn').hidden = !!g;
    if (!g) {
      const n = pendingIn();
      const dmBtn = (d) => {
        const u = user(d.with); const k = state.unread[d.id] || 0;
        return `<button class="dm-item ${cur && cur.id === d.id ? 'active' : ''} ${k ? 'unread' : ''}" data-dm="${d.id}">
          ${avatar(d.with, 'sm', true)}<span class="dm-text"><span class="dm-name">${esc(u.name)}</span>${u.status === 'online' ? '' : '<span class="dm-sub">Offline</span>'}</span>
          ${k ? `<span class="badge" aria-label="${k} não lidas">${k}</span>` : ''}
        </button>`;
      };
      $('channels').innerHTML = `
        <button class="dm-item friends-item ${!cur ? 'active' : ''}" data-friends>
          ${icon('groups')}<span class="dm-name">Amigos</span>${n ? `<span class="badge" aria-label="${n} pedidos">${n}</span>` : ''}
        </button>
        <h3 class="section-title"><span>Mensagens diretas</span>
          <button data-new-dm aria-label="Começar conversa" data-tip="Começar conversa">${icon('plus')}</button></h3>
        ${state.dms.length ? [...state.dms].sort((a, b) => b.lastAt - a.lastAt).map(dmBtn).join('') : '<p class="side-empty">Suas conversas aparecem aqui.</p>'}`;
    } else {
      ensureCategories(g);
      const owner = isOwner(g);
      const chBtn = (c) => {
        const n = state.unread[c.id] || 0;
        const count = c.type === 'voice' && c.occupants.length ? `<span class="count">${c.occupants.length}</span>` : '';
        const acts = [
          c.type === 'text' ? `<span class="ch-act" role="button" tabindex="-1" data-invite aria-label="Convidar" data-tip="Convidar">${icon('invite')}</span>` : '',
          owner ? `<span class="ch-act" role="button" tabindex="-1" data-edit-channel="${c.id}" aria-label="Editar canal" data-tip="Editar canal">${icon('settings')}</span>` : '',
        ].join('');
        return `<button class="ch ${cur && c.id === cur.id ? 'active' : ''} ${n ? 'unread' : ''} ${voice.cid === c.id ? 'connected' : ''}" data-channel="${c.id}" ${owner ? 'draggable="true"' : ''}>
          ${icon(c.type === 'text' ? 'hashtag' : 'high-volume')}<span>${esc(c.name)}</span>
          ${n ? `<span class="badge" aria-label="${n} não lidas">${n}</span>` : count}
          ${acts ? `<span class="ch-actions">${acts}</span>` : ''}
        </button>`;
      };
      const people = (c) => (c.occupants.length ? `<div class="voice-people">${c.occupants.map((id) =>
        `<div class="voice-person">${avatar(id, 'xs')}<span>${esc(first(user(id).name))}</span>${isMuted(id) ? icon('block-microphone') : ''}</div>`).join('')}</div>` : '');

      const item = (c) => (c.type === 'voice' ? chBtn(c) + people(c) : chBtn(c));
      const inCat = (k) => g.channels.filter((c) => (c.category || null) === k);
      // Categoria fechada ainda mostra o canal aberto e quem tem não lidas (como no Ecoa)
      const shown = (k, list) => (collapsed.has(k) ? list.filter((c) => (cur && c.id === cur.id) || state.unread[c.id] || voice.cid === c.id) : list);
      const loose = inCat(null);
      $('channels').innerHTML = `
        <div class="category loose" data-cat-drop="">${loose.map(item).join('')}</div>
        ${g.categories.map((k) => {
          const closed = collapsed.has(k.id);
          const kind = inCat(k.id).some((c) => c.type === 'text') || !inCat(k.id).length ? 'text' : 'voice';
          return `<div class="category ${closed ? 'closed' : ''}" data-cat-drop="${k.id}">
            <div class="category-header" data-category="${k.id}" role="button" tabindex="0" aria-expanded="${!closed}" ${owner ? 'draggable="true"' : ''}>
              ${icon(closed ? 'chevron-right' : 'chevron-down')}<span class="ellipsis">${esc(k.name)}</span>
              <button class="category-add" data-new-channel="${kind}" data-in-category="${k.id}" aria-label="Criar canal em ${esc(k.name)}" data-tip="Criar canal">${icon('plus')}</button></div>
            ${shown(k.id, inCat(k.id)).map(item).join('')}</div>`;
        }).join('')}`;
    }

    $('me-avatar').outerHTML = avatar(ME, 'sm', true).replace('<span class="avatar', '<span id="me-avatar" class="avatar');
    $('me-name').textContent = me.name;
    // Na chamada, a linha de baixo vira "Na voz" (como no Ecoa)
    $('me-handle').textContent = voice.cid ? 'Na voz' : me.guest ? 'visitante' : '@' + me.handle;
    $('me-handle').classList.toggle('in-voice', !!voice.cid);
    setToggle($('mic-btn'), voice.muted || voice.deaf, 'Ativar microfone', 'Silenciar microfone');
    setToggle($('deaf-btn'), voice.deaf, 'Ligar áudio', 'Desligar áudio');

    const vb = $('voice-bar');
    const where = voice.cid && findChannel(voice.cid);
    if (where && where.c) {
      vb.hidden = false;
      $('voice-bar-room').textContent = `${where.c.name} / ${where.g.name}`;
    } else vb.hidden = true;
  }

  function setToggle(btn, off, labelOff, labelOn) {
    btn.setAttribute('aria-pressed', String(off));
    btn.setAttribute('aria-label', off ? labelOff : labelOn);
    btn.classList.toggle('toggle-off', off);
    btn.classList.toggle('slashed', off);
  }

  function renderHeader() {
    const c = channel();
    const friendsPage = !c;
    $('head-kind').hidden = false;
    $('head-kind').style.setProperty('--src', `url(${ICON(friendsPage ? 'groups' : c.dm ? 'speech-bubble' : c.type === 'text' ? 'hashtag' : 'high-volume')})`);
    $('channel-name').textContent = friendsPage ? 'Amigos' : c.name;
    $('channel-topic').textContent = friendsPage ? '' : c.dm ? (user(c.with).handle ? '@' + user(c.with).handle : '') : c.type === 'text' ? c.topic || ''
      : c.occupants.length ? `${c.occupants.length} na sala` : 'Ninguém por aqui ainda';
    const isVoice = c && c.type === 'voice';
    $('channel-topic').hidden = !$('channel-topic').textContent;
    // Na sala de voz o Ecoa mostra só "N na sala", sem a barrinha
    $('head-divider').hidden = ($('channel-topic').hidden && !friendsPage) || isVoice;
    $('friend-tabs').hidden = !friendsPage;
    $('members-btn').setAttribute('aria-pressed', String(state.showMembers));
    $('members-btn').classList.toggle('on', state.showMembers);
    $('members-btn').setAttribute('aria-label', c?.dm ? 'Mostrar perfil' : 'Mostrar membros');
    $('app').classList.toggle('friends-page', friendsPage);
    $('app').classList.toggle('no-members', friendsPage ? false : !state.showMembers || !c || isVoice);
    const textual = c && c.type === 'text';
    $('search').closest('.search').hidden = !textual;
    $('pins-btn').hidden = !textual;
    $('members-btn').hidden = !c || isVoice;
    if (c) $('input').placeholder = c.dm ? `Conversar com ${c.name}` : `Conversar em #${c.name}`;
    document.title = friendsPage ? 'Amigos · Sintonia'
      : c.dm ? `${c.name} · Sintonia`
      : `${c.type === 'text' ? '#' : ''}${c.name} · ${group().name} · Sintonia`;
  }

  // "de:ana bolo" -> { from: 'ana', text: 'bolo' }
  function parseQuery(raw) {
    let from = '';
    const text = raw.replace(/(^|\s)de:(\S+)/i, (_, sp, who) => { from = who.replace(/^@/, '').toLowerCase(); return ' '; }).trim();
    return { text, from };
  }
  const fromMatches = (id, from) => {
    const u = user(id);
    return (u.handle || '').toLowerCase() === from || u.name.toLowerCase().startsWith(from) || u.name.toLowerCase().split(/\s+/).some((p) => p.startsWith(from));
  };

  // Troca só o que mudou no fim da lista: um vídeo tocando mais acima continua tocando
  function patchList(box, html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const next = [...tpl.content.children];
    for (const n of next) n._html = n.outerHTML;
    const old = [...box.children];
    let i = 0;
    while (i < next.length && i < old.length && old[i]._html === next[i]._html) i++;
    for (const n of old.slice(i)) n.remove();
    for (const n of next.slice(i)) box.appendChild(n);
  }

  function renderMessages({ keepScroll = false, freshId = null, force = false, anchor = null } = {}) {
    const c = channel();
    if (!c || c.type !== 'text') return;
    const box = $('messages');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const list = state.messages[c.id];

    if (!list) {
      box.innerHTML = `<div class="msg-skeleton" aria-label="Carregando mensagens">${'<div class="sk"><i></i><b></b></div>'.repeat(5)}</div>`;
      return;
    }
    // Editando: não redesenha por baixo da pessoa (as atualizações esperam)
    if (editing && editing.cid === c.id && !force) return;

    const pq = parseQuery(query);
    const q = pq.text.toLowerCase();
    const searching = !!(q || pq.from);
    let shown = list;
    if (searching && MODE === 'remote') shown = searchRes[c.id]?.key === query ? searchRes[c.id].list : null;
    else if (searching) shown = list.filter((m) => (!pq.from || fromMatches(m.author, pq.from))
      && (!q || m.text.toLowerCase().includes(q) || (!pq.from && user(m.author).name.toLowerCase().includes(q))));
    const ownerId = group()?.owner;

    // Onde começa o "Novas": a n-ésima mensagem de outra pessoa, contando do fim
    const mark = newMark[c.id];
    if (mark && !mark.id && list.length) {
      let k = mark.count;
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].author !== ME && --k === 0) { mark.id = list[i].id; break; }
      }
      mark.id ||= list.find((m) => m.author !== ME)?.id || null;
      if (!mark.id) delete newMark[c.id];
    }

    let html = searching ? '' : more[c.id] ? '<div class="history-more" aria-live="polite">Carregando mensagens antigas…</div>' : c.dm ? `
      <div class="welcome">
        ${avatar(c.with, 'xl')}
        <h1>${esc(c.name)}</h1>
        ${user(c.with).handle ? `<p class="intro-username">@${esc(user(c.with).handle)}</p>` : ''}
        <p class="muted">Este é o começo da sua conversa com ${esc(first(c.name))}.</p>
      </div>` : `
      <div class="welcome">
        <div class="big-hash">${icon('hashtag')}</div>
        <h1>Boas-vindas a #${esc(c.name)}</h1>
        <p class="muted">Este é o começo do canal #${esc(c.name)}.${c.topic ? ` ${esc(c.topic)}` : ''}</p>
      </div>`;
    if (searching && !shown) html = '<div class="empty-search">Buscando…</div>';
    else if (searching && !shown.length) html = `<div class="empty-search">Nada encontrado para “${esc(query)}”.</div>`;
    else if (searching) html = `<div class="search-count">${shown.length === 50 && MODE === 'remote' ? 'As 50 mais recentes' : shown.length === 1 ? '1 resultado' : `${shown.length} resultados`} para “${esc(query)}”</div>`;
    shown ||= [];
    const all = shown === list ? list : [...list, ...shown];

    let prev = null; let lastDay = '';
    for (const m of shown) {
      const day = dayLabel(m.ts);
      if (day !== lastDay) { html += `<div class="day"><span>${day}</span></div>`; lastDay = day; prev = null; }
      if (!searching && newMark[c.id]?.id === m.id) { html += '<div class="new-divider" role="separator"><span>Novas</span></div>'; prev = null; }
      const reply = m.replyTo && all.find((x) => x.id === m.replyTo);
      const grouped = !searching && prev && prev.author === m.author && m.ts - prev.ts < 7 * 60e3 && !m.replyTo;
      const u = user(m.author);
      const mine = m.author === ME;
      const canDelete = mine || ownerId === ME;
      const reacts = Object.entries(m.reactions || {}).filter(([, who]) => who.length);
      const img = m.image || imageCache[m.id];
      const imgHtml = img
        ? `<img class="att" src="${img}" alt="Imagem enviada por ${esc(first(u.name))}" data-lightbox>`
        : m.hasImage ? `<span class="att att-loading" data-img="${m.id}" aria-label="Carregando imagem"></span>` : '';
      html += `
        <article class="msg ${grouped ? '' : 'first'} ${reply ? 'has-reply' : ''} ${!mine && mentionsMe(m.text) ? 'mentioned' : ''} ${m.id === freshId ? 'fresh' : ''}" data-id="${m.id}">
          ${reply ? `<div class="reply-ref"><span class="reply-spine"></span>${avatar(reply.author, 'xs')}<strong>${esc(first(user(reply.author).name))}</strong><span>${esc(reply.text.slice(0, 90) || 'imagem')}</span></div>` : ''}
          <div class="msg-row">
            <div class="msg-gutter">${grouped ? `<span class="gutter-time">${timeFmt.format(m.ts)}</span>` : avatar(m.author)}</div>
            <div class="msg-content">
              ${grouped ? '' : `<div class="msg-head"><strong data-user="${m.author}">${esc(u.name)}</strong>${m.author === ownerId ? icon('crown', 'tag-owner') : ''}<time datetime="${new Date(m.ts).toISOString()}">${stamp(m.ts)}</time>${m.pinned ? icon('pin', 'tag-owner') : ''}</div>`}
              ${editing && editing.mid === m.id ? `
              <form class="edit-box">
                <textarea rows="1" maxlength="4000" aria-label="Editar mensagem">${esc(editing.text)}</textarea>
                <small>Esc para <button type="button" data-edit-cancel>cancelar</button> · Enter para <button type="submit">salvar</button></small>
              </form>` : `<div class="msg-body">${format(m.text, pq.text)}${m.edited ? `<span class="edited" title="Editada ${esc(stamp(m.edited).toLowerCase())}">(editada)</span>` : ''}${imgHtml}</div>${embedsHtml(m)}`}
              ${reacts.length ? `<div class="reactions">${reacts.map(([e, who]) => `<button class="reaction ${who.includes(ME) ? 'mine' : ''}" data-react="${e}" title="${esc(who.map((w) => first(user(w).name)).join(', '))}">${e}<b>${who.length}</b></button>`).join('')}</div>` : ''}
            </div>
          </div>
          <div class="msg-tools">
            ${QUICK.map((e) => `<button data-react="${e}" aria-label="Reagir com ${e}">${e}</button>`).join('')}
            ${mine ? `<button data-act="edit" aria-label="Editar" data-tip="Editar">${icon('edit')}</button>` : ''}
            <button data-act="reply" aria-label="Responder" data-tip="Responder">${icon('reply-arrow')}</button>
            <button data-act="pin" aria-label="${m.pinned ? 'Desafixar' : 'Fixar'}" data-tip="${m.pinned ? 'Desafixar' : 'Fixar'}">${icon('pin')}</button>
            ${canDelete ? `<button class="del" data-act="delete" aria-label="Apagar" data-tip="Apagar">${icon('trash')}</button>` : ''}
          </div>
        </article>`;
      prev = m;
    }
    const oldTop = box.scrollTop;
    patchList(box, html);
    const divider = box.querySelector('.new-divider');
    if (anchor) box.scrollTop = box.scrollHeight - anchor.h + anchor.t;   // carregou histórico em cima
    else if (divider && mark && !mark.scrolled) {
      mark.scrolled = true;
      box.scrollTop += divider.getBoundingClientRect().top - box.getBoundingClientRect().top - 80;
    } else if (keepScroll && !atBottom) box.scrollTop = oldTop;
    else box.scrollTop = box.scrollHeight;
    stickBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    updateJump();
    hydrateImages();
    hydrateEmbeds();
  }

  function updateJump() {
    const box = $('messages');
    $('jump-latest').hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 400;
  }

  // ---------- Prévias de link ----------
  const YT = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i;
  const linksIn = (text) => [...new Set(text.replace(/```[\s\S]*?```/g, '').replace(/\|\|[\s\S]*?\|\|/g, '').match(/https?:\/\/[^\s<]+/g) || [])]
    .map((u) => u.replace(/[).,!?;:]+$/, '')).slice(0, 3);
  function embedsHtml(m) {
    return linksIn(m.text).map((url) => {
      const data = embedCache[url];
      const ok = data && data !== 'loading' && !data.none;
      const yt = url.match(YT);
      if (yt) {
        return `<div class="embed yt">
          <div class="embed-site">YouTube</div>
          ${ok ? `<a class="embed-title" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(data.title)}</a>${data.description ? `<p class="embed-desc">${esc(data.description)}</p>` : ''}` : ''}
          <button type="button" class="yt-thumb" data-yt="${yt[1]}" aria-label="Assistir aqui">
            <img src="https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg" alt="" loading="lazy"><span class="yt-play" aria-hidden="true"></span></button>
        </div>`;
      }
      if (!ok) return '';
      return `<div class="embed">
        ${data.site ? `<div class="embed-site">${esc(data.site)}</div>` : ''}
        ${data.title ? `<a class="embed-title" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(data.title)}</a>` : ''}
        ${data.description ? `<p class="embed-desc">${esc(data.description)}</p>` : ''}
        ${data.image ? `<img class="embed-img" src="${esc(data.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-lightbox>` : ''}
      </div>`;
    }).join('');
  }
  let embedBusy = false;
  async function hydrateEmbeds() {
    if (MODE !== 'remote' || embedBusy) return;
    const c = channel();
    const urls = [...new Set((state.messages[c?.id] || []).slice(-40).flatMap((m) => linksIn(m.text)))].filter((u) => !embedCache[u]);
    if (!urls.length) return;
    embedBusy = true;
    let changed = false;
    for (const url of urls) {
      embedCache[url] = 'loading';
      try { embedCache[url] = await api(`/api/embed?url=${encodeURIComponent(url)}`); changed ||= !embedCache[url].none; }
      catch { embedCache[url] = { none: true }; }
    }
    embedBusy = false;
    if (changed && channel()?.id === c.id) renderMessages({ keepScroll: true });
  }
  function playYoutube(btn) {
    const f = document.createElement('iframe');
    f.className = 'yt-frame';
    f.src = `https://www.youtube-nocookie.com/embed/${btn.dataset.yt}?autoplay=1&rel=0`;
    f.title = 'Vídeo do YouTube';
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    f.allowFullscreen = true;
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    btn.replaceWith(f);
  }

  // ---------- Imagem em tela cheia ----------
  let lightboxOpener = null;
  function openLightbox(src, alt = '') {
    let lb = $('lightbox');
    if (!lb) {
      lb = document.createElement('div');
      lb.id = 'lightbox'; lb.className = 'lightbox'; lb.hidden = true;
      lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-modal', 'true'); lb.setAttribute('aria-label', 'Imagem em tela cheia');
      lb.innerHTML = `<img alt="">
        <div class="lightbox-bar"><a target="_blank" rel="noopener noreferrer"></a>
          <button type="button" class="icon-btn" data-lb-close aria-label="Fechar">${icon('multiply')}</button></div>`;
      document.body.appendChild(lb);
      lb.addEventListener('click', (e) => { if (!e.target.closest('a')) closeLightbox(); });
    }
    lightboxOpener = document.activeElement;
    lb.querySelector('img').src = src;
    lb.querySelector('img').alt = alt;
    const a = lb.querySelector('a');
    a.href = src;
    if (src.startsWith('data:')) { a.download = 'imagem.' + ((src.match(/^data:image\/(\w+)/) || [])[1] || 'png').replace('jpeg', 'jpg'); a.textContent = 'Baixar'; }
    else { a.removeAttribute('download'); a.textContent = 'Abrir original'; }
    lb.hidden = false;
    lb.querySelector('[data-lb-close]').focus();
  }
  function closeLightbox() {
    const lb = $('lightbox');
    if (!lb || lb.hidden) return false;
    lb.hidden = true;
    lightboxOpener?.focus?.();
    return true;
  }

  // ---------- Editar mensagem ----------
  function startEdit(mid) {
    const c = channel();
    const m = (state.messages[c.id] || []).find((x) => x.id === mid);
    if (!m || m.author !== ME) return;
    editing = { cid: c.id, mid, text: m.text };
    renderMessages({ keepScroll: true, force: true });
    const ta = document.querySelector('.edit-box textarea');
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); sizeEdit(ta); ta.closest('.msg')?.scrollIntoView({ block: 'nearest' }); }
  }
  function sizeEdit(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 300) + 'px'; }
  function cancelEdit() {
    if (!editing) return;
    editing = null;
    renderMessages({ keepScroll: true, force: true });
    $('input').focus();
  }
  async function saveEdit() {
    const e = editing;
    if (!e) return;
    const ta = document.querySelector('.edit-box textarea');
    const text = (ta ? ta.value : e.text).trim();
    const m = (state.messages[e.cid] || []).find((x) => x.id === e.mid);
    if (!m || text === m.text) return cancelEdit();
    if (!text) {
      editing = null;
      if (confirm('Apagar esta mensagem? Não dá para desfazer.')) return deleteMessage(e.cid, e.mid);
      return renderMessages({ keepScroll: true, force: true });
    }
    if (MODE === 'remote') {
      const out = await attempt(() => api('/api/messages', { method: 'PATCH', body: { id: m.id, body: text } }));
      if (!out) return;
      m.edited = out.edited;
    } else m.edited = Date.now();
    m.text = text;
    editing = null;
    save();
    renderMessages({ keepScroll: true, force: true });
    $('input').focus();
  }

  // ---------- Histórico: mensagens antigas ao chegar no topo ----------
  async function loadOlder() {
    const c = channel();
    if (!c || c.type !== 'text' || MODE !== 'remote' || !more[c.id] || loadingOlder[c.id] || query || editing) return;
    const list = state.messages[c.id];
    if (!list?.length) return;
    loadingOlder[c.id] = true;
    try {
      const out = await api(`/api/messages?channel=${c.id}&before=${list[0].id}`);
      const have = new Set(state.messages[c.id].map((m) => m.id));
      const older = out.messages.filter((m) => !have.has(m.id));
      more[c.id] = out.more && older.length > 0;
      const box = $('messages');
      const anchor = { h: box.scrollHeight, t: box.scrollTop };
      state.messages[c.id] = older.concat(state.messages[c.id]);
      if (channel()?.id === c.id) renderMessages({ anchor });
    } catch (err) { toast(err.message); }
    finally { loadingOlder[c.id] = false; }
  }

  // Busca no histórico inteiro (modo com banco), com uma pausa enquanto digita
  let searchTimer = null;
  function scheduleSearch() {
    clearTimeout(searchTimer);
    const c = channel();
    const raw = query;
    const pq = parseQuery(raw);
    renderMessages();
    if (MODE !== 'remote' || !c || (!pq.text && !pq.from)) return;
    searchTimer = setTimeout(async () => {
      try {
        const out = await api(`/api/messages?channel=${c.id}&q=${encodeURIComponent(pq.text)}&from=${encodeURIComponent(pq.from)}`);
        searchRes[c.id] = { key: raw, list: out.messages };
      } catch (err) { searchRes[c.id] = { key: raw, list: [] }; toast(err.message); }
      if (query === raw && channel()?.id === c.id) renderMessages();
    }, 300);
  }

  // Ao abrir um canal com não lidas, marca onde começam as novas
  function markNew(cid) {
    const n = state.unread[cid] || 0;
    if (n > 0) newMark[cid] = { count: n }; else delete newMark[cid];
  }

  async function hydrateImages() {
    if (MODE !== 'remote') return;
    for (const el of document.querySelectorAll('[data-img]')) {
      const id = el.dataset.img;
      if (imageCache[id] === undefined) {
        imageCache[id] = null;
        try {
          const { image } = await api(`/api/messages?image=${id}`);
          imageCache[id] = image;
        } catch { delete imageCache[id]; continue; }
      }
      if (imageCache[id]) {
        const img = document.createElement('img');
        img.className = 'att';
        img.src = imageCache[id];
        img.alt = 'Imagem enviada';
        document.querySelectorAll(`[data-img="${id}"]`).forEach((n) => n.replaceWith(img.cloneNode()));
      }
    }
  }

  function renderMembers() {
    const g = group();
    if (!g) { $('members').innerHTML = isHome() && channel() ? profilePanel(channel().with) : activePanel(); return; }
    const ids = [...g.members].sort((a, b) => user(a).name.localeCompare(user(b).name));
    const on = ids.filter((id) => user(id).status === 'online');
    const off = ids.filter((id) => user(id).status !== 'online');
    const row = (id) => {
      const u = user(id);
      const inVoice = g.channels.find((c) => c.type === 'voice' && c.occupants.includes(id));
      const note = inVoice ? `na voz: ${inVoice.name}` : u.note || (u.guest ? 'visitante' : '');
      return `<div class="mem ${u.status !== 'online' ? 'offline' : ''}" data-user="${id}">
        ${avatar(id, 'sm', true)}
        <div class="mem-text"><strong>${esc(id === ME ? `${u.name} (você)` : u.name)}${id === g.owner ? icon('crown') : ''}</strong>${note ? `<small>${esc(note)}</small>` : ''}</div>
      </div>`;
    };
    $('members').innerHTML = `
      <h3 class="section-title"><span>Online</span><span class="count">${on.length}</span></h3>${on.map(row).join('')}
      ${off.length ? `<h3 class="section-title"><span>Offline</span><span class="count">${off.length}</span></h3>${off.map(row).join('')}` : ''}`;
  }

  function renderVoice() {
    const c = channel();
    if (!c || c.type !== 'voice') return;
    const inThis = voice.cid === c.id;
    const people = c.occupants;
    // Como no Ecoa: quem está na sala aparece antes de você entrar; o rodapé
    // troca o botão de entrar pelos controles da chamada.
    $('stage-controls').hidden = !inThis;
    $('join-btn').hidden = inThis;
    $('join-label').textContent = voice.cid ? 'Trocar para esta sala' : 'Entrar na sala de voz';
    $('stage-empty').hidden = people.length > 0;
    $('stage-grid').hidden = !people.length;
    if (!people.length) {
      $('stage-grid').dataset.sig = '';
      $('stage-empty-title').textContent = c.name;
      return;
    }
    const grid = $('stage-grid');
    const tiles = [];
    if (inThis && voice.screen) tiles.push(`<div class="tile wide" data-tile="screen"><div class="name">Sua tela</div></div>`);
    if (inThis) for (const [id, r] of Object.entries(voice.remote)) {
      if (r.screen) tiles.push(`<div class="tile wide" data-tile="screen:${id}"><div class="name">Tela de ${esc(first(user(id).name))}</div></div>`);
    }
    for (const id of people) {
      tiles.push(`<div class="tile ${inThis && voice.speaking.has(id) ? 'speaking' : ''}" data-tile="${id}">
          <span class="rings"><i style="--i:0"></i><i style="--i:1"></i><i style="--i:2"></i></span>
          ${avatar(id)}
          <div class="name">${esc(first(user(id).name))}${isMuted(id) ? icon('block-microphone') : ''}</div>
        </div>`);
    }
    // Só redesenha quando algo mudou: evita a grade piscar a cada atualização
    const sig = (inThis ? 'in' : 'out') + tiles.join('').replace(/ speaking/g, '') + (voice.cam ? 'c' : '') + (voice.screen ? 's' : '')
      + Object.entries(voice.remote).map(([id, r]) => `${id}:${r.cam?.id || ''}:${r.screen?.id || ''}`).join(',');
    grid.dataset.count = String(tiles.length);
    if (grid.dataset.sig !== sig) {
      grid.dataset.sig = sig;
      const existing = {};
      grid.querySelectorAll('video').forEach((v) => { existing[v.dataset.for] = v; });
      grid.innerHTML = tiles.join('');
      if (inThis) attachVideo(ME, voice.cam, true, existing);
      if (inThis) attachVideo('screen', voice.screen, false, existing);
      if (inThis) for (const [id, r] of Object.entries(voice.remote)) {
        attachVideo(id, r.cam, false, existing);
        attachVideo(`screen:${id}`, r.screen, false, existing);
      }
      paintSpeaking();
    }
    const off = voice.muted || voice.deaf;
    const mic = $('ctrl-mic');
    mic.classList.toggle('muted', off);
    mic.classList.toggle('slashed', off);
    mic.setAttribute('aria-pressed', String(off));
    mic.setAttribute('aria-label', off ? 'Ativar microfone' : 'Silenciar microfone');
    const deaf = $('ctrl-deaf');
    deaf.classList.toggle('muted', voice.deaf);
    deaf.classList.toggle('slashed', voice.deaf);
    deaf.setAttribute('aria-pressed', String(voice.deaf));
    deaf.setAttribute('aria-label', voice.deaf ? 'Ligar áudio' : 'Desligar áudio');
    syncMediaButtons();
  }

  function syncMediaButtons() {
    for (const id of ['ctrl-cam', 'voice-bar-cam']) $(id).setAttribute('aria-pressed', String(!!voice.cam));
    for (const id of ['ctrl-screen', 'voice-bar-screen']) $(id).setAttribute('aria-pressed', String(!!voice.screen));
  }

  function attachVideo(key, stream, mirror, existing) {
    const tile = $('stage-grid').querySelector(`[data-tile="${key}"]`);
    if (!tile || !stream) return;
    let v = existing[key];
    if (!v) {
      v = document.createElement('video');
      v.autoplay = true; v.muted = true; v.playsInline = true; v.dataset.for = key;
      if (mirror) v.classList.add('mirror');
    }
    if (v.srcObject !== stream) v.srcObject = stream;
    tile.prepend(v);
  }

  function renderMain() {
    const c = channel();
    renderHeader();
    $('friends-view').hidden = !!c;
    $('chat-view').hidden = !c || c.type !== 'text';
    $('voice-view').hidden = !c || c.type !== 'voice';
    if (!c) { renderFriends(); return; }
    if (c.type === 'text') {
      renderMessages();
      renderTyping();
      if (MODE === 'remote' && !state.messages[c.id]) loadMessages(c.id);
    } else renderVoice();
  }

  function renderAll() {
    renderRail(); renderSidebar(); renderMain(); renderMembers();
  }

  // ---------- Remoto: carregar e atualizar ----------
  let bootstrapped = false;
  async function refreshBootstrap() {
    const data = await api('/api/bootstrap');
    me = data.me;
    ME = data.me.id;
    state.users = data.users;
    state.voiceState = data.voiceState;
    state.groups = data.groups;
    state.friends = data.friends || {};
    state.dms = data.dms || [];
    state.activeNow = data.activeNow || [];
    normalizeActive();
    const active = channel();
    if (bootstrapped) {
      for (const [cid, n] of Object.entries(data.unread || {})) {
        if (n <= (state.unread[cid] || 0) || (active && active.id === cid && !document.hidden)) continue;
        const d = state.dms.find((x) => x.id === cid);
        if (d) notifyMessage(user(d.with).name, 'Mandou uma mensagem', cid);
      }
    }
    bootstrapped = true;
    state.unread = data.unread;
    if (active) delete state.unread[active.id];
    // Eu sempre apareço na sala em que estou, mesmo antes do próximo sinal
    if (voice.cid) {
      const { c } = findChannel(voice.cid);
      if (c && !c.occupants.includes(ME)) c.occupants.push(ME);
      if (!c) leaveVoice(true);
    }
  }

  async function loadMessages(cid) {
    try {
      const { messages, more: hasMore } = await api(`/api/messages?channel=${cid}`);
      const sig = JSON.stringify(messages.map((m) => [m.id, m.pinned, m.reactions, m.edited]));
      delete state.unread[cid];
      if (sig === lastSig[cid] && state.messages[cid]) return;
      lastSig[cid] = sig;
      // Mantém as antigas que a pessoa já carregou rolando para cima
      const before = state.messages[cid] || [];
      const older = messages.length ? before.filter((m) => m.ts < messages[0].ts) : [];
      if (!older.length) more[cid] = hasMore;
      state.messages[cid] = older.concat(messages);
      // Alguém que acabou de entrar no grupo: busca o nome antes de desenhar
      if (messages.some((m) => m.author && m.author !== ME && !state.users[m.author])) {
        await refreshBootstrap().catch(() => {});
        renderSidebar(); renderMembers();
      }
      const c = channel();
      if (c && c.id === cid) renderMessages({ keepScroll: true });
    } catch (err) {
      if (!state.messages[cid]) {
        state.messages[cid] = [];
        renderMessages();
      }
      toast(err.message);
    }
  }

  function startRemoteLoops() {
    setInterval(() => {
      const c = channel();
      if (!document.hidden && c && c.type === 'text') loadMessages(c.id);
    }, 3000);
    setInterval(async () => {
      if (document.hidden) return;
      try {
        await refreshBootstrap(); renderRail(); renderSidebar(); renderMembers(); renderHeader(); renderVoice();
        if (isHome() && !channel()) renderFriends();
      } catch {}
    }, 8000);
    // Com a voz ligada pelo Neon, a própria consulta da ligação já mantém a presença
    setInterval(() => { if (voice.cid && !(voice.mesh && P2P === 'neon')) sendPresence(); }, 10000);
  }


  // ---------- Amigos e conversas diretas ----------
  let friendTab = 'online'; // online | all | pending | blocked | add

  function renderFriends() {
    document.querySelectorAll('#friend-tabs [data-tab]').forEach((b) => {
      const on = b.dataset.tab === friendTab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    });
    const n = pendingIn();
    $('pending-count').textContent = n || '';
    $('pending-count').hidden = !n;
    const box = $('friends-list');

    if (friendTab === 'add') {
      box.innerHTML = `
        <form class="add-friend" id="add-friend-form" novalidate>
          <h2>Adicionar amigo</h2>
          <p class="muted">Você pode adicionar amigos pelo nome de usuário deles.${MODE === 'demo' ? ' No modo demonstração, experimente <code>joana.p</code>.' : ''}</p>
          <div class="add-friend-row">
            <input name="handle" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="33" placeholder="Digite o nome de usuário" aria-label="Nome de usuário">
            <button class="btn primary">Enviar pedido de amizade</button>
          </div>
          <p class="form-error" role="alert" hidden></p>
          <p class="form-ok" role="status" hidden></p>
        </form>`;
      setTimeout(() => box.querySelector('input')?.focus(), 30);
      return;
    }

    const ids = Object.keys(state.friends);
    const byName = (a, b) => user(a).name.localeCompare(user(b).name);
    let list; let label; let empty;
    if (friendTab === 'online') {
      list = ids.filter((id) => relation(id) === 'friend' && user(id).status === 'online');
      label = 'Online'; empty = 'Nenhum amigo online agora. Que tal chamar alguém?';
    } else if (friendTab === 'all') {
      list = ids.filter((id) => relation(id) === 'friend');
      label = 'Todos os amigos'; empty = 'Você ainda não adicionou ninguém.';
    } else if (friendTab === 'pending') {
      list = ids.filter((id) => relation(id) === 'incoming' || relation(id) === 'outgoing');
      label = 'Pendentes'; empty = 'Nenhum pedido esperando resposta.';
    } else {
      list = ids.filter((id) => relation(id) === 'blocked');
      label = 'Bloqueados'; empty = 'Você não bloqueou ninguém.';
    }
    list.sort(byName);
    if (friendTab === 'pending') list.sort((a, b) => (relation(a) === 'incoming' ? -1 : 0) - (relation(b) === 'incoming' ? -1 : 0));

    const q = '';

    const action = (act, ic, text, cls = '') => `<button class="row-btn ${cls}" data-friend-act="${act}" aria-label="${text}" data-tip="${text}">${icon(ic)}</button>`;
    const row = (id) => {
      const u = user(id); const rel = relation(id);
      let sub = u.status === 'online' ? 'Online' : 'Offline';
      let acts = '';
      if (rel === 'friend') {
        const inVoice = activeNow().find((a) => a.user === id);
        if (inVoice) sub = inVoice.room ? `Na voz: ${inVoice.room}` : 'Numa sala de voz';
        acts = action('dm', 'speech-bubble', 'Conversar') + action('remove', 'multiply', 'Desfazer amizade') + action('block', 'no-entry', 'Bloquear', 'danger');
      } else if (rel === 'incoming') {
        sub = 'Pedido recebido';
        acts = action('accept', 'checkmark', 'Aceitar', 'ok') + action('decline', 'multiply', 'Recusar', 'danger');
      } else if (rel === 'outgoing') {
        sub = 'Pedido enviado';
        acts = action('cancel', 'multiply', 'Cancelar pedido', 'danger');
      } else if (rel === 'blocked') {
        sub = 'Bloqueado';
        acts = `<button class="btn ghost small" data-friend-act="unblock">Desbloquear</button>`;
      }
      return `<div class="friend-row" data-user="${id}" ${rel === 'friend' ? 'data-open-dm' : ''}>
        ${avatar(id, '', rel !== 'blocked')}
        <div class="friend-text"><strong>${esc(u.name)}${u.handle ? ` <span class="friend-username">@${esc(u.handle)}</span>` : ''}</strong><small>${esc(sub)}</small></div>
        <div class="friend-actions">${acts}</div>
      </div>`;
    };

    box.innerHTML = `
      <h3 class="section-title"><span>${label}</span><span class="count">${list.length}</span></h3>
      ${list.length ? list.map(row).join('') : `
        <div class="empty-state">
          <span class="sonar-mark"><i style="--i:0"></i><i style="--i:1"></i><i style="--i:2"></i>
            <span class="mark-tile">${icon('campfire')}</span></span>
          <p>${empty}</p>
          ${friendTab === 'online' || friendTab === 'all' ? '<button class="btn primary" data-tab-go="add">Adicionar amigo</button>' : ''}
        </div>`}`;
  }

  function activePanel() {
    const list = activeNow();
    const items = list.map((a) => `
      <button class="active-card" ${a.channelId ? `data-go-voice="${a.channelId}" data-go-group="${a.groupId}"` : ''} ${a.channelId ? '' : 'disabled'}>
        <span class="active-who">${avatar(a.user, 'sm', true)}<strong>${esc(user(a.user).name)}</strong></span>
        <span class="active-where">${icon('high-volume')}${a.room ? `${esc(a.room)} <small>em ${esc(a.group)}</small>` : 'Numa sala de voz'}</span>
      </button>`).join('');
    return `<h3 class="panel-title">Ativo agora</h3>${items || `
      <div class="active-empty">
        <strong>Está tudo quieto por enquanto…</strong>
        <p>Quando um amigo entrar numa sala de voz, ele aparece aqui.</p>
      </div>`}`;
  }

  function profilePanel(id) {
    const u = user(id); const rel = relation(id);
    const shared = state.groups.filter((g) => g.members.includes(id));
    const relText = { friend: 'Amigos', incoming: 'Pediu sua amizade', outgoing: 'Pedido enviado', blocked: 'Bloqueado' }[rel] || '';
    return `
      <div class="profile">
        <div class="profile-banner"></div>
        ${avatar(id, 'xl', true)}
        <h2>${esc(u.name)}</h2>
        ${u.handle ? `<p class="handle">@${esc(u.handle)}</p>` : ''}
        ${relText ? `<span class="pill">${relText}</span>` : ''}
        ${shared.length ? `<h3 class="mem-section">Grupos em comum <span>${shared.length}</span></h3>
          ${shared.map((g) => `<button class="ch" data-goto-group="${g.id}">${esc(g.name)}</button>`).join('')}` : ''}
        <div class="profile-actions" data-user="${id}">
          ${rel === 'friend' ? '<button class="btn ghost small danger" data-friend-act="remove">Desfazer amizade</button>' : ''}
          ${!rel && !me.guest && u.handle ? '<button class="btn ghost small" data-friend-act="add">Adicionar amigo</button>' : ''}
          ${rel === 'incoming' ? '<button class="btn primary small" data-friend-act="accept">Aceitar pedido</button>' : ''}
          ${rel === 'blocked'
            ? '<button class="btn ghost small" data-friend-act="unblock">Desbloquear</button>'
            : '<button class="btn ghost small danger" data-friend-act="block">Bloquear</button>'}
        </div>
      </div>`;
  }

  function selectHome(dmId = null) {
    state.active.group = HOME;
    state.active.dm = dmId;
    editing = null;
    if (dmId) { markNew(dmId); delete state.unread[dmId]; }
    closeDrawer();
    query = ''; $('search').value = '';
    clearReply();
    save(); renderAll();
    if (dmId && matchMedia('(min-width: 761px)').matches) $('input').focus();
  }

  async function openDm(userId) {
    if (MODE === 'remote') {
      const out = await attempt(() => api('/api/friends', { method: 'POST', body: { action: 'dm', userId } }));
      if (!out) return;
      await attempt(refreshBootstrap);
      selectHome(out.channelId);
      return;
    }
    if (relation(userId) === 'blocked') return toast('Desbloqueie a pessoa para conversar.');
    let d = state.dms.find((x) => x.with === userId);
    if (!d) {
      d = { id: 'dm-' + uid(), with: userId, lastAt: Date.now() };
      state.dms.push(d);
      state.messages[d.id] = [];
    }
    selectHome(d.id);
  }

  const FRIEND_TOASTS = {
    accept: 'Pedido aceito. Agora vocês são amigos.',
    decline: 'Pedido recusado',
    cancel: 'Pedido cancelado',
    remove: 'Amizade desfeita',
    block: 'Pessoa bloqueada',
    unblock: 'Pessoa desbloqueada',
  };

  async function friendAction(action, userId) {
    const name = first(user(userId).name);
    if (action === 'remove' && !confirm(`Desfazer a amizade com ${name}?`)) return;
    if (action === 'block' && !confirm(`Bloquear ${name}? Vocês deixam de ser amigos e ${name} não consegue mais te mandar mensagem.`)) return;
    if (MODE === 'remote') {
      const ok = await attempt(() => api('/api/friends', { method: 'POST', body: { action, userId } }));
      if (ok === undefined) return;
      await attempt(refreshBootstrap);
    } else {
      const next = { accept: 'friend', decline: null, cancel: null, remove: null, block: 'blocked', unblock: null }[action];
      if (next) state.friends[userId] = next; else delete state.friends[userId];
      save();
    }
    toast(FRIEND_TOASTS[action]);
    renderAll();
  }

  async function sendFriendRequest(form) {
    const input = form.querySelector('input');
    const err = form.querySelector('.form-error'); const okEl = form.querySelector('.form-ok');
    err.hidden = true; okEl.hidden = true;
    const handle = input.value.trim().replace(/^@/, '').toLowerCase();
    const fail = (msg) => { err.textContent = msg; err.hidden = false; input.focus(); };
    if (!handle) return fail('Digite o nome de usuário.');
    if (me.guest) return fail('Visitantes não adicionam amigos. Crie usuário e senha no seu perfil.');
    let result; let id;
    if (MODE === 'remote') {
      try { ({ status: result, userId: id } = await api('/api/friends', { method: 'POST', body: { action: 'request', handle } })); }
      catch (e) { return fail(e.message); }
      await attempt(refreshBootstrap);
    } else {
      id = Object.keys(state.users).find((k) => state.users[k].handle === handle);
      if (handle === me.handle) return fail('Esse é você.');
      if (!id) return fail(`Ninguém com o usuário @${handle}. Confira se digitou certo.`);
      const rel = relation(id);
      if (rel === 'friend') return fail(`Você e ${user(id).name} já são amigos.`);
      if (rel === 'outgoing') return fail('Pedido já enviado. Agora é esperar.');
      if (rel === 'blocked') return fail('Desbloqueie a pessoa antes de adicionar.');
      result = rel === 'incoming' ? 'friend' : 'outgoing';
      state.friends[id] = result; save();
      // No demonstração, a pessoa aceita depois de alguns segundos
      if (result === 'outgoing') setTimeout(() => {
        if (state.friends[id] !== 'outgoing') return;
        state.friends[id] = 'friend'; save();
        toast(`${user(id).name} aceitou seu pedido`);
        renderRail(); renderSidebar(); if (isHome() && !channel()) renderFriends();
      }, 4000);
    }
    input.value = '';
    okEl.textContent = result === 'friend' ? `Pronto, você e ${user(id).name} agora são amigos.` : `Pedido enviado para ${user(id).name}.`;
    okEl.hidden = false;
    renderRail(); renderSidebar();
  }

  // ---------- Navegação ----------
  function selectGroup(gid) {
    state.active.group = gid;
    closeDrawer();
    query = ''; $('search').value = '';
    clearReply();
    editing = null;
    const c = channel(); if (c) { markNew(c.id); delete state.unread[c.id]; }
    save(); renderAll();
  }
  function selectChannel(cid) {
    const g = group();
    if (!g) return;
    state.active.channel[g.id] = cid;
    editing = null;
    markNew(cid);
    delete state.unread[cid];
    closeDrawer();
    query = ''; $('search').value = '';
    clearReply();
    save(); renderRail(); renderSidebar(); renderMain(); renderMembers();
    if (channel().type === 'text' && matchMedia('(min-width: 761px)').matches) $('input').focus();
  }

  // ---------- Mensagens ----------
  function addLocalMessage(cid, author, text, extra = {}) {
    const m = { id: uid(), author, text, ts: Date.now(), reactions: {}, ...extra };
    (state.messages[cid] ||= []).push(m);
    const d = dmById(cid); if (d) d.lastAt = m.ts;
    const c = channel();
    const mentioned = text && me.name && text.toLowerCase().includes('@' + first(me.name).toLowerCase());
    if (author !== ME && (d || mentioned) && (!c || c.id !== cid || document.hidden)) {
      notifyMessage(d ? user(author).name : `${user(author).name} te mencionou`, text, cid);
    }
    if (c && cid === c.id && c.type === 'text') {
      renderMessages({ keepScroll: author !== ME, freshId: m.id });
    } else {
      state.unread[cid] = (state.unread[cid] || 0) + 1;
      renderRail(); renderSidebar();
    }
    save();
    return m;
  }

  async function postMessage(cid, text, extra = {}) {
    if (MODE === 'demo') {
      addLocalMessage(cid, ME, text, extra);
      simulateReply(cid, text);
      return true;
    }
    const { message } = await api('/api/messages', {
      method: 'POST',
      body: { channelId: cid, body: text, image: extra.image, replyTo: extra.replyTo },
    });
    if (extra.image) imageCache[message.id] = extra.image;
    (state.messages[cid] ||= []).push(message);
    const d = dmById(cid); if (d) { d.lastAt = Date.now(); renderSidebar(); }
    renderMessages({ freshId: message.id });
    return true;
  }

  async function send() {
    const input = $('input');
    const text = input.value.trim();
    if (!text) return;
    const c = channel();
    $('send-btn').disabled = true;
    delete newMark[c.id];
    const ok = await attempt(() => postMessage(c.id, text, replyTo ? { replyTo } : {}));
    if (ok) {
      input.value = ''; autosize();
      clearReply();
      if (query) { query = ''; $('search').value = ''; renderMessages(); }
    }
    updateSend();
  }

  // Respostas simuladas (só no modo demonstração)
  const typingNow = {};
  const CANNED = [
    'Hahaha verdade', 'Concordo', 'Nem me fala', 'Bora', 'Tô dentro',
    'Kkkkkk', 'Faz sentido', 'Depois me conta como foi', 'Eita', 'Boa ideia',
    'Alguém mais acha isso?', 'Não acredito', 'Fechou então', 'Mandou bem',
  ];
  function simulateReply(cid, text) {
    const { g, dm } = findChannel(cid);
    if (dm && relation(dm.with) === 'blocked') return;
    const online = dm ? [dm.with] : g.members.filter((id) => id !== ME && user(id).status === 'online');
    if (!online.length) return;
    const mentioned = online.find((id) => text.toLowerCase().includes('@' + first(user(id).name).toLowerCase()));
    if (!mentioned && !dm && Math.random() < 0.35) return;
    const who = mentioned || pick(online);
    let reply = /\?\s*$/.test(text) ? pick(['Boa pergunta', 'Acho que sim', 'Não sei, mas descubro', 'Hmm, depende']) : pick(CANNED);
    if (/\b(oi|olá|ola|bom dia|boa tarde|boa noite|e aí|eai)\b/i.test(text)) reply = pick(['Oi!', 'E aí, tudo certo?', `Fala, ${first(me.name)}`]);
    setTimeout(() => {
      typingNow[cid] = who; renderTyping();
      setTimeout(() => {
        delete typingNow[cid]; renderTyping();
        addLocalMessage(cid, who, reply);
        if (Math.random() < 0.4) {
          const last = state.messages[cid].filter((m) => m.author === ME).at(-1);
          if (last) toggleLocalReaction(cid, last.id, pick(QUICK), who);
        }
      }, 1200 + Math.random() * 1800);
    }, 500 + Math.random() * 1200);
  }

  function renderTyping() {
    const c = channel();
    const who = c && typingNow[c.id];
    $('typing').innerHTML = who ? `<span class="dots"><i></i><i></i><i></i></span><span><strong>${esc(first(user(who).name))}</strong> está digitando…</span>` : '';
  }

  function toggleLocalReaction(cid, mid, emoji, who = ME) {
    const m = (state.messages[cid] || []).find((x) => x.id === mid);
    if (!m) return;
    const list = (m.reactions[emoji] ||= []);
    const i = list.indexOf(who);
    if (i >= 0) list.splice(i, 1); else list.push(who);
    if (!list.length) delete m.reactions[emoji];
    save();
    const c = channel();
    if (c && cid === c.id) renderMessages({ keepScroll: true });
  }

  async function toggleReaction(cid, mid, emoji) {
    toggleLocalReaction(cid, mid, emoji); // resposta imediata na tela
    if (MODE !== 'remote') return;
    try { await api('/api/reactions', { method: 'POST', body: { messageId: mid, emoji } }); }
    catch (err) { toast(err.message); loadMessages(cid); }
  }

  async function togglePin(cid, mid) {
    const m = state.messages[cid].find((x) => x.id === mid);
    const next = !m.pinned;
    if (MODE === 'remote') {
      const ok = await attempt(() => api('/api/messages', { method: 'PATCH', body: { id: mid, pinned: next } }));
      if (ok === undefined) return;
    }
    m.pinned = next; save(); renderMessages({ keepScroll: true });
    toast(next ? 'Mensagem fixada' : 'Mensagem desafixada');
  }

  async function deleteMessage(cid, mid) {
    if (MODE === 'remote') {
      const ok = await attempt(() => api(`/api/messages?id=${mid}`, { method: 'DELETE' }));
      if (ok === undefined) return;
    }
    state.messages[cid] = state.messages[cid].filter((x) => x.id !== mid);
    save(); renderMessages({ keepScroll: true });
    toast('Mensagem apagada');
  }

  function setReply(mid) {
    const m = (state.messages[channel().id] || []).find((x) => x.id === mid);
    if (!m) return;
    replyTo = mid;
    $('reply-name').textContent = first(user(m.author).name);
    $('reply-bar').hidden = false;
    $('input').focus();
  }
  function clearReply() { replyTo = null; $('reply-bar').hidden = true; }

  // Vida simulada no modo demonstração
  function startDemoLoops() {
    setInterval(() => {
      if (document.hidden) return;
      const g = pick(state.groups);
      if (!g) return;
      const cur = channel();
      const texts = g.channels.filter((c) => c.type === 'text' && (!cur || c.id !== cur.id));
      const online = g.members.filter((id) => id !== ME && user(id).status === 'online');
      if (!texts.length || !online.length) return;
      addLocalMessage(pick(texts).id, pick(online), pick(['Alguém online?', 'Olha isso que eu achei', 'Bom dia, gente', 'Quem vai sábado?', 'Kkkkk morri', 'Lembrei de vocês']));
    }, 45000);

    setInterval(() => {
      const id = pick(Object.keys(state.users));
      const u = state.users[id];
      if (Math.random() < 0.5) u.status = u.status === 'online' ? 'offline' : 'online';
      save(); renderMembers();
    }, 70000);

    // Quem está falando (simulado para os outros)
    setInterval(() => {
      if (!voice.cid) return;
      const { c } = findChannel(voice.cid);
      if (!c) return;
      let changed = false;
      for (const id of c.occupants) {
        if (id === ME) continue;
        const talking = voice.speaking.has(id);
        if (talking ? Math.random() < 0.5 : Math.random() < 0.22) {
          talking ? voice.speaking.delete(id) : voice.speaking.add(id);
          changed = true;
        }
      }
      if (changed) paintSpeaking();
    }, 900);
  }

  // ---------- Voz ----------
  function sendPresence() {
    if (MODE !== 'remote') return Promise.resolve();
    return api('/api/voice', { method: 'POST', body: { channelId: voice.cid, muted: voice.muted, deaf: voice.deaf } }).catch((err) => toast(err.message));
  }

  async function joinVoice(cid) {
    if (voice.cid === cid) return;
    if (voice.cid) leaveVoice(true);
    const { c } = findChannel(cid);
    if (!c.occupants.includes(ME)) c.occupants.push(ME);
    voice.cid = cid;
    save();
    renderSidebar(); renderMain(); renderMembers();
    sendPresence();
    toast(`Você entrou em ${c.name}`);
    chime('join');
    // Com o banco conectado, o microfone vai para a sala de verdade (P2P).
    // No modo demonstração, só acende o indicador "falando".
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
        if (voice.cid !== cid) { stream.getTracks().forEach((t) => t.stop()); return; }
        voice.mic = stream;
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const an = ctx.createAnalyser(); an.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(an);
        voice.analyser = { an, ctx, buf: new Uint8Array(an.fftSize) };
        applyMute();
      } catch {
        toast('Sem acesso ao microfone: você entra só ouvindo.');
      }
    }
    if (MODE === 'remote' && P2P && voice.cid === cid) connectMesh(cid);
  }

  // ---------- Voz P2P (igual ao Ecoa): áudio, câmera e tela direto entre navegadores ----------
  let ioLoading = null;
  function loadSocketIO() {
    if (window.io) return Promise.resolve(window.io);
    ioLoading ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/socket.io.min.js';
      s.onload = () => resolve(window.io);
      s.onerror = () => { ioLoading = null; reject(new Error('Não deu para carregar o áudio.')); };
      document.head.append(s);
    });
    return ioLoading;
  }

  async function connectMesh(cid) {
    try {
      let transport; let iceServers = null;
      if (P2P === 'socket') {
        await loadSocketIO();
        const t = await api('/api/voice', { method: 'POST', body: { action: 'token', channelId: cid } });
        transport = window.SintoniaP2P.socketTransport(t);
        iceServers = t.iceServers;
      } else {
        // Sem servidor extra: a troca passa pela API da Vercel e pelo Neon
        transport = window.SintoniaP2P.httpTransport({
          channelId: cid,
          post: (body) => api('/api/voice', { method: 'POST', body }),
        });
      }
      if (voice.cid !== cid) return;
      voice.mesh = window.SintoniaP2P.connect({
        transport, iceServers, me: ME,
        state: () => ({ muted: voice.muted, deaf: voice.deaf }),
        local: () => ({ mic: voice.mic, camera: voice.cam, screen: voice.screen }),
        onVideo: (id, kind, stream) => {
          const r = (voice.remote[id] ||= {});
          r[kind === 'camera' ? 'cam' : 'screen'] = stream;
          if (!r.cam && !r.screen) delete voice.remote[id];
          renderVoice();
        },
        onAudio: (id, sid, stream) => remoteAudio(id, sid, stream),
        onStatus: (st) => { if (st === 'reconnecting' && voice.cid === cid) toast('Reconectando o áudio da sala…'); },
        onError: (msg) => {
          voice.mesh = null; clearRemote();
          if (voice.cid === cid) toast(msg);
        },
      });
    } catch (err) {
      if (voice.cid === cid) toast(err.message || 'Não deu para conectar o áudio da sala.');
    }
  }

  // Áudio de outra pessoa: toca num <audio> escondido e mede quem está falando
  function remoteAudio(id, sid, stream) {
    const key = `${id}:${sid}`;
    $('voice-audio').querySelector(`[data-voice-audio="${CSS.escape(key)}"]`)?.remove();
    const m = voice.meters[key];
    if (m) { try { m.src.disconnect(); } catch {} delete voice.meters[key]; }
    if (!stream) {
      if (!Object.keys(voice.meters).some((k) => k.startsWith(id + ':'))) { voice.speaking.delete(id); paintSpeaking(); }
      return;
    }
    const el = document.createElement('audio');
    el.autoplay = true; el.dataset.voiceAudio = key; el.muted = voice.deaf;
    el.srcObject = stream;
    $('voice-audio').append(el);
    el.play().catch(() => toast('Clique em qualquer lugar para ouvir a sala.'));
    try {
      voice.audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      const an = voice.audioCtx.createAnalyser(); an.fftSize = 512;
      const src = voice.audioCtx.createMediaStreamSource(stream);
      src.connect(an);
      voice.meters[key] = { id, an, src, buf: new Uint8Array(an.fftSize) };
    } catch {}
  }

  function clearRemote() {
    $('voice-audio').replaceChildren();
    for (const m of Object.values(voice.meters)) { try { m.src.disconnect(); } catch {} }
    voice.meters = {};
    voice.remote = {};
    for (const id of [...voice.speaking]) if (id !== ME) voice.speaking.delete(id);
    renderVoice();
  }

  // Manda (ou tira) câmera, tela ou microfone das ligações
  function publishLocal(stream, kind, on) {
    voice.mesh?.setTrack(kind, on ? stream : null);
  }

  function leaveVoice(silent = false) {
    if (!voice.cid) return;
    const { c } = findChannel(voice.cid);
    if (c) c.occupants = c.occupants.filter((id) => id !== ME);
    if (voice.mesh) { const m = voice.mesh; voice.mesh = null; m.close(); }
    clearRemote();
    for (const k of ['mic', 'cam', 'screen']) { voice[k]?.getTracks().forEach((t) => t.stop()); voice[k] = null; }
    voice.analyser?.ctx.close(); voice.analyser = null;
    voice.speaking.clear();
    voice.cid = null;
    syncMediaButtons();
    save();
    sendPresence();
    if (!silent) { chime('leave'); toast('Você saiu da sala'); renderSidebar(); renderMain(); renderMembers(); }
  }

  function applyMute() {
    voice.mic?.getAudioTracks().forEach((t) => { t.enabled = !(voice.muted || voice.deaf); });
    document.querySelectorAll('#voice-audio audio').forEach((a) => { a.muted = voice.deaf; });
  }

  function afterVoiceToggle() {
    applyMute(); renderSidebar();
    const c = channel();
    if (c && c.type === 'voice') renderVoice();
    if (voice.cid) sendPresence();
    voice.mesh?.sendState();
  }
  function toggleMute() {
    if (voice.deaf) { voice.deaf = false; voice.muted = false; }
    else voice.muted = !voice.muted;
    afterVoiceToggle();
  }
  function toggleDeaf() {
    voice.deaf = !voice.deaf;
    if (!voice.deaf) voice.muted = false;
    afterVoiceToggle();
    toast(voice.deaf ? 'Áudio desligado' : 'Áudio ligado');
  }

  async function toggleCam() {
    if (voice.cam) {
      const old = voice.cam; voice.cam = null;
      publishLocal(old, 'camera', false);
      old.getTracks().forEach((t) => t.stop());
    } else {
      try {
        voice.cam = await navigator.mediaDevices.getUserMedia({ video: camConstraints() });
        publishLocal(voice.cam, 'camera', true);
      } catch { toast('Não deu para abrir a câmera.'); }
    }
    syncMediaButtons(); renderVoice();
  }
  async function toggleScreen() {
    if (voice.screen) {
      const old = voice.screen; voice.screen = null;
      publishLocal(old, 'screen', false);
      old.getTracks().forEach((t) => t.stop());
    } else {
      try {
        const scr = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        voice.screen = scr;
        publishLocal(scr, 'screen', true);
        scr.getVideoTracks()[0].addEventListener('ended', () => {
          if (voice.screen !== scr) return;
          voice.screen = null; publishLocal(scr, 'screen', false);
          syncMediaButtons(); renderVoice();
        });
      } catch { toast('Compartilhamento de tela cancelado.'); }
    }
    syncMediaButtons(); renderVoice();
  }

  (function meter() {
    if (voice.analyser && !(voice.muted || voice.deaf)) {
      const { an, buf } = voice.analyser;
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
      const loud = Math.sqrt(sum / buf.length) > 0.04;
      if (loud !== voice.speaking.has(ME)) { loud ? voice.speaking.add(ME) : voice.speaking.delete(ME); paintSpeaking(); }
    } else if (voice.speaking.has(ME)) { voice.speaking.delete(ME); paintSpeaking(); }
    // Os outros: o volume do áudio que chega de cada um
    if (MODE === 'remote') {
      const loudNow = new Set();
      for (const m of Object.values(voice.meters)) {
        m.an.getByteTimeDomainData(m.buf);
        let sum = 0;
        for (const v of m.buf) { const x = (v - 128) / 128; sum += x * x; }
        if (Math.sqrt(sum / m.buf.length) > 0.04 && !isMuted(m.id)) loudNow.add(m.id);
      }
      let changed = false;
      for (const id of [...voice.speaking]) if (id !== ME && !loudNow.has(id)) { voice.speaking.delete(id); changed = true; }
      for (const id of loudNow) if (!voice.speaking.has(id)) { voice.speaking.add(id); changed = true; }
      if (changed) paintSpeaking();
    }
    requestAnimationFrame(meter);
  })();

  function paintSpeaking() {
    document.querySelectorAll('[data-tile]').forEach((t) => t.classList.toggle('speaking', voice.speaking.has(t.dataset.tile)));
    document.querySelectorAll('.voice-person .avatar').forEach((a) => a.classList.toggle('speaking', voice.speaking.has(a.dataset.user)));
  }

  // ---------- Modais ----------
  let modalSubmit = null;
  let modalOpener = null;
  function openModal(title, html, onSubmit, cls = '') {
    modalOpener = document.activeElement;
    $('modal-back').querySelector('.modal').className = 'modal ' + cls;
    $('modal-title').textContent = title;
    $('modal-form').innerHTML = html;
    modalSubmit = onSubmit;
    $('modal-back').hidden = false;
    const f = $('modal-form').querySelector('input:not([type=radio]), button');
    setTimeout(() => f?.focus(), 30);
  }
  function closeModal() {
    $('modal-back').hidden = true;
    modalSubmit = null;
    modalOpener?.focus?.();
  }
  const modalError = (msg) => {
    let el = $('modal-form').querySelector('.form-error');
    if (!el) { el = document.createElement('p'); el.className = 'form-error'; el.setAttribute('role', 'alert'); $('modal-form').querySelector('.modal-actions')?.before(el); }
    el.textContent = msg; el.hidden = false;
  };

  const swatches = (selected) => `<div class="swatches" role="radiogroup" aria-label="Cor">${PALETTES.map(([a, b], i) =>
    `<button type="button" class="swatch" role="radio" aria-checked="${i === selected}" data-pal="${i}" style="--c1:${a};--c2:${b}" aria-label="Cor ${i + 1}"></button>`).join('')}</div>`;
  const chosenPal = (form) => +(form.querySelector('[aria-checked="true"]')?.dataset.pal || 0);

  function addGroupModal() {
    openModal('Crie seu grupo', `
      <p class="hint">Um grupo é onde você e sua turma se encontram. Crie o seu ou entre num que já existe.</p>
      <div class="choice">
        <button type="button" class="choice-item" data-choice="create">${icon('plus')}<span><strong>Criar meu grupo</strong><small>Começa com #geral e uma sala de voz</small></span></button>
        <button type="button" class="choice-item" data-choice="join">${icon('link')}<span><strong>Entrar com convite</strong><small>Use o link ou código que alguém te mandou</small></span></button>
      </div>`, null);
  }

  function newGroupModal() {
    openModal('Criar grupo', `
      <label class="field"><span>Nome do grupo</span><input name="name" maxlength="40" required placeholder="ex.: Galera do bairro"></label>
      <div class="field"><span>Cor</span></div>${swatches(0)}
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary">Criar</button></div>`,
    async (fd, form) => {
      const name = String(fd.get('name')).trim();
      if (!name) return modalError('Dê um nome ao grupo.');
      const pal = chosenPal(form);
      if (MODE === 'remote') {
        const { groupId } = await api('/api/groups', { method: 'POST', body: { action: 'create', name, pal } });
        await refreshBootstrap();
        selectGroup(groupId);
      } else {
        const id = 'g-' + uid();
        const tid = 'c-' + uid();
        state.groups.push({
          id, name, pal, owner: ME, invite: uid().slice(0, 8), members: [ME],
          channels: [
            { id: tid, type: 'text', name: 'geral', topic: 'Primeiro canal do grupo' },
            { id: 'v-' + uid(), type: 'voice', name: 'Sala', occupants: [] },
          ],
        });
        state.messages[tid] = [];
        state.active.channel[id] = tid;
        selectGroup(id);
      }
      toast(`Grupo “${name}” criado. Chame a turma pelo botão de convite.`);
    });
  }

  function joinModal() {
    openModal('Entrar com convite', `
      <label class="field"><span>Link ou código do convite</span><input name="code" required placeholder="ex.: k3f9x2ab ou o link inteiro" autocomplete="off" spellcheck="false"></label>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary">Entrar</button></div>`,
    async (fd) => {
      const raw = String(fd.get('code')).trim();
      const code = (raw.match(/convite=([a-z0-9]+)/i)?.[1] || raw).toLowerCase();
      if (!code) return modalError('Cole o link ou o código.');
      if (MODE !== 'remote') return modalError('Convites só funcionam com o banco de dados conectado.');
      const out = await api('/api/groups', { method: 'POST', body: { action: 'join', code } });
      await refreshBootstrap();
      selectGroup(out.groupId);
      toast(`Você entrou em ${out.name}`);
    });
  }

  function newChannelModal(type, categoryId = null) {
    openModal(type === 'voice' ? 'Criar sala de voz' : 'Criar canal', `
      <div class="seg">
        <label>${icon('hashtag')}<span>Texto</span><input type="radio" name="type" value="text" ${type === 'text' ? 'checked' : ''}></label>
        <label>${icon('high-volume')}<span>Voz</span><input type="radio" name="type" value="voice" ${type === 'voice' ? 'checked' : ''}></label>
      </div>
      <label class="field"><span>Nome</span><input name="name" maxlength="32" required placeholder="${type === 'voice' ? 'ex.: Resenha' : 'ex.: receitas'}"></label>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary">Criar</button></div>`,
    async (fd) => {
      const t = fd.get('type');
      let name = String(fd.get('name')).trim();
      if (!name) return modalError('Dê um nome.');
      if (MODE === 'remote') {
        const { channelId } = await api('/api/channels', { method: 'POST', body: { groupId: group().id, kind: t, name, categoryId } });
        await refreshBootstrap();
        selectChannel(channelId);
        return;
      }
      if (t === 'text') name = name.toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\d_-]/gu, '');
      if (!name) return modalError('Use letras ou números no nome.');
      const g = group();
      ensureCategories(g);
      // Sem categoria escolhida: a mesma do último canal do mesmo tipo
      const cat = categoryId || [...g.channels].reverse().find((x) => x.type === t)?.category || null;
      const c = t === 'text' ? { id: 'c-' + uid(), type: 'text', name, topic: '', category: cat } : { id: 'v-' + uid(), type: 'voice', name, occupants: [], category: cat };
      // Entra logo depois do último canal da categoria
      const last = g.channels.map((x) => x.category || null).lastIndexOf(cat);
      g.channels.splice(last < 0 ? g.channels.length : last + 1, 0, c);
      if (t === 'text') state.messages[c.id] = [];
      selectChannel(c.id);
    });
  }

  const slug = (name) => name.toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\d_-]/gu, '');

  function editChannelModal(cid) {
    const { g, c } = findChannel(cid);
    if (!g || !c || !isOwner(g)) return;
    ensureCategories(g);
    const opts = [`<option value="">Sem categoria</option>`, ...g.categories.map((k) =>
      `<option value="${k.id}" ${(c.category || '') === k.id ? 'selected' : ''}>${esc(k.name)}</option>`)].join('');
    openModal(c.type === 'voice' ? 'Editar sala de voz' : 'Editar canal', `
      <label class="field"><span>Nome</span><input name="name" maxlength="32" required value="${esc(c.name)}"></label>
      ${c.type === 'text' ? `<label class="field"><span>Tópico</span><input name="topic" maxlength="120" value="${esc(c.topic || '')}" placeholder="Do que se fala aqui"></label>` : ''}
      <label class="field"><span>Categoria</span><select name="category">${opts}</select></label>
      <div class="modal-actions split"><button type="button" class="btn ghost danger" data-delete-channel="${c.id}">${icon('trash')}Apagar</button>
        <span><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary">Salvar</button></span></div>`,
    async (fd) => {
      let name = String(fd.get('name')).trim();
      const topic = c.type === 'text' ? String(fd.get('topic') || '').trim() : c.topic;
      const category = fd.get('category') || null;
      if (!name) return modalError('Dê um nome.');
      if (c.type === 'text') { name = slug(name); if (!name) return modalError('Use letras ou números no nome.'); }
      if (MODE === 'remote') {
        await api('/api/channels', { method: 'PATCH', body: { action: 'channel', id: c.id, name, topic, categoryId: category } });
        await refreshBootstrap();
      } else {
        Object.assign(c, { name, topic });
        if ((c.category || null) !== category) {
          c.category = category;
          g.channels.splice(g.channels.indexOf(c), 1);
          const last = g.channels.map((x) => x.category || null).lastIndexOf(category);
          g.channels.splice(last < 0 ? g.channels.length : last + 1, 0, c);
        }
      }
      closeModal(); save(); renderAll();
      toast('Canal salvo');
    });
  }

  async function deleteChannel(cid) {
    const { g, c } = findChannel(cid);
    if (!g || !c) return;
    if (c.type === 'text' && g.channels.filter((x) => x.type === 'text').length <= 1) return toast('O grupo precisa de pelo menos um canal de texto.');
    const what = c.type === 'voice' ? `a sala “${c.name}”` : `#${c.name} e todas as mensagens dele`;
    if (!confirm(`Apagar ${what}? Não dá para desfazer.`)) return;
    if (MODE === 'remote' && (await attempt(() => api(`/api/channels?id=${c.id}`, { method: 'DELETE' }))) === undefined) return;
    if (voice.cid === c.id) leaveVoice(true);
    g.channels = g.channels.filter((x) => x.id !== c.id);
    delete state.messages[c.id]; delete state.unread[c.id];
    if (state.active.channel[g.id] === c.id) delete state.active.channel[g.id];
    closeModal(); save(); renderAll();
    if (MODE === 'remote') refreshBootstrap().then(renderAll).catch(() => {});
    toast(c.type === 'voice' ? 'Sala apagada' : 'Canal apagado');
  }

  function categoryModal(kid = null) {
    const g = group();
    if (!isOwner(g)) return;
    ensureCategories(g);
    const k = kid ? g.categories.find((x) => x.id === kid) : null;
    openModal(k ? 'Editar categoria' : 'Criar categoria', `
      <label class="field"><span>Nome da categoria</span><input name="name" maxlength="32" required value="${esc(k?.name || '')}" placeholder="ex.: Jogos"></label>
      <div class="modal-actions ${k ? 'split' : ''}">${k ? `<button type="button" class="btn ghost danger" data-delete-category="${k.id}">${icon('trash')}Apagar</button><span>` : ''}
        <button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary">${k ? 'Salvar' : 'Criar'}</button>${k ? '</span>' : ''}</div>`,
    async (fd) => {
      const name = String(fd.get('name')).trim().slice(0, 32);
      if (!name) return modalError('Dê um nome.');
      if (MODE === 'remote') {
        if (k) await api('/api/channels', { method: 'PATCH', body: { action: 'category', id: k.id, name } });
        else await api('/api/channels', { method: 'POST', body: { groupId: g.id, kind: 'category', name } });
        await refreshBootstrap();
      } else if (k) k.name = name;
      else g.categories.push({ id: 'k-' + uid(), name });
      closeModal(); save(); renderAll();
    });
  }

  async function deleteCategory(kid) {
    const g = group();
    const k = g?.categories?.find((x) => x.id === kid);
    if (!k) return;
    if (!confirm(`Apagar a categoria “${k.name}”? Os canais dela continuam, só ficam sem categoria.`)) return;
    if (MODE === 'remote' && (await attempt(() => api(`/api/channels?category=${k.id}`, { method: 'DELETE' }))) === undefined) return;
    g.categories = g.categories.filter((x) => x.id !== k.id);
    // Os canais sobem para o topo, na ordem em que estavam
    const moved = g.channels.filter((c) => c.category === k.id);
    moved.forEach((c) => { c.category = null; });
    g.channels = [...g.channels.filter((c) => !moved.includes(c) && !c.category), ...moved, ...g.channels.filter((c) => c.category)];
    closeModal(); save(); renderAll();
    if (MODE === 'remote') refreshBootstrap().then(renderAll).catch(() => {});
  }

  // Menus do botão direito na lista de canais
  function channelMenu(cid, anchor) {
    const { g, c } = findChannel(cid);
    if (!g || !c) return;
    const items = [];
    if (c.type === 'text') items.push({ id: 'invite', label: 'Convidar pessoas', icon: 'invite', run: () => inviteModal() });
    if (state.unread[c.id]) items.push({ id: 'read', label: 'Marcar como lido', icon: 'checkmark', run: () => { delete state.unread[c.id]; save(); renderAll(); } });
    if (isOwner(g)) {
      if (items.length) items.push('-');
      items.push({ id: 'edit', label: c.type === 'voice' ? 'Editar sala' : 'Editar canal', icon: 'settings', run: () => editChannelModal(c.id) });
      items.push({ id: 'del', label: c.type === 'voice' ? 'Apagar sala' : 'Apagar canal', icon: 'trash', danger: true, run: () => deleteChannel(c.id) });
    }
    if (items.length) openMenu(items, anchor, 'below');
  }
  function categoryMenu(kid, anchor) {
    const g = group();
    const items = [
      { id: 'fold', label: collapsed.has(kid) ? 'Abrir categoria' : 'Fechar categoria', icon: collapsed.has(kid) ? 'chevron-down' : 'chevron-right', run: () => toggleCategory(kid) },
      { id: 'text', label: 'Criar canal', icon: 'hashtag', run: () => newChannelModal('text', kid) },
      { id: 'voice', label: 'Criar sala de voz', icon: 'high-volume', run: () => newChannelModal('voice', kid) },
    ];
    if (isOwner(g)) items.push('-',
      { id: 'edit', label: 'Editar categoria', icon: 'edit', run: () => categoryModal(kid) },
      { id: 'del', label: 'Apagar categoria', icon: 'trash', danger: true, run: () => deleteCategory(kid) });
    openMenu(items, anchor, 'below');
  }

  // ---------- Arrastar canais e categorias (só o dono) ----------
  const drag = { kind: null, id: null };
  function currentLayout(g) {
    const blocks = [{ category: null, channels: [] }, ...g.categories.map((k) => ({ category: k.id, channels: [] }))];
    for (const c of g.channels) (blocks.find((b) => b.category === (c.category || null)) || blocks[0]).channels.push(c.id);
    return blocks;
  }
  function applyLayout(g, blocks) {
    const byId = Object.fromEntries(g.channels.map((c) => [c.id, c]));
    const catById = Object.fromEntries(g.categories.map((k) => [k.id, k]));
    g.categories = blocks.filter((b) => b.category).map((b) => catById[b.category]);
    g.channels = blocks.flatMap((b) => b.channels.map((id) => { byId[id].category = b.category; return byId[id]; }));
  }
  async function saveLayout(g, blocks) {
    const before = currentLayout(g);
    applyLayout(g, blocks);
    save(); renderSidebar();
    if (MODE !== 'remote') return;
    const ok = await attempt(() => api('/api/channels', { method: 'PATCH', body: { action: 'layout', groupId: g.id, layout: blocks } }));
    if (ok === undefined) { applyLayout(g, before); renderSidebar(); }
  }
  function clearDropMarks() {
    document.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-into'));
  }
  // Onde soltar: antes/depois de um canal, dentro de uma categoria, ou antes/depois de uma categoria
  function dropTarget(e) {
    const g = group();
    if (!g || !drag.kind) return null;
    if (drag.kind === 'channel') {
      const ch = e.target.closest('.ch[data-channel]');
      if (ch && ch.dataset.channel !== drag.id) {
        const r = ch.getBoundingClientRect();
        return { el: ch, mode: e.clientY < r.top + r.height / 2 ? 'before' : 'after', channel: ch.dataset.channel };
      }
      const head = e.target.closest('[data-category]');
      if (head) return { el: head, mode: 'into', category: head.dataset.category };
      const box = e.target.closest('[data-cat-drop]');
      if (box && !ch) return { el: box.querySelector('.category-header') || box, mode: 'into', category: box.dataset.catDrop || null };
      return null;
    }
    const box = e.target.closest('[data-cat-drop]');
    if (!box || !box.dataset.catDrop || box.dataset.catDrop === drag.id) return null;
    const r = box.getBoundingClientRect();
    return { el: box.querySelector('.category-header'), mode: e.clientY < r.top + Math.min(r.height / 2, 40) ? 'before' : 'after', category: box.dataset.catDrop };
  }
  function dropIt(t) {
    const g = group();
    const blocks = currentLayout(g);
    if (drag.kind === 'channel') {
      for (const b of blocks) b.channels = b.channels.filter((id) => id !== drag.id);
      if (t.channel) {
        const b = blocks.find((x) => x.channels.includes(t.channel));
        const i = b.channels.indexOf(t.channel);
        b.channels.splice(t.mode === 'before' ? i : i + 1, 0, drag.id);
      } else {
        blocks.find((x) => x.category === t.category).channels.push(drag.id);
      }
    } else {
      const from = blocks.findIndex((b) => b.category === drag.id);
      const [moving] = blocks.splice(from, 1);
      const to = blocks.findIndex((b) => b.category === t.category);
      blocks.splice(t.mode === 'before' ? to : to + 1, 0, moving);
    }
    saveLayout(g, blocks);
  }

  function pinsModal() {
    const list = (state.messages[channel().id] || []).filter((m) => m.pinned);
    openModal('Mensagens fixadas', list.length
      ? list.map((m) => `<button type="button" class="mem pin-item" data-jump="${m.id}">${avatar(m.author, 'sm')}<span class="mem-text"><strong>${esc(user(m.author).name)}</strong><small>${esc(m.text.slice(0, 80) || 'imagem')}</small></span></button>`).join('')
      : '<p class="hint">Nada fixado aqui ainda. Passe o mouse numa mensagem e use o alfinete.</p>', null);
  }

  // =====================================================================
  // Telas do mesmo jeito do Ecoa: configurações em tela cheia, menu de
  // status, guia de tema, busca rápida, seletor de amigos e cartão de perfil.
  // =====================================================================

  // ---------- Preferências deste aparelho ----------
  const PREFS = 'roda-prefs';
  const prefs = { notify: false, sounds: true, mic: '', cam: '', noise: 'basic', hearSelf: false };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS)) || {}); } catch {}
  const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify(prefs));
  const myPresence = () => me?.presence || 'online';

  const micConstraints = () => {
    const filters = prefs.noise !== 'off';
    const c = { noiseSuppression: filters, echoCancellation: filters, autoGainControl: filters };
    if (prefs.mic) c.deviceId = { exact: prefs.mic };
    return c;
  };
  const camConstraints = () => (prefs.cam ? { deviceId: { exact: prefs.cam } } : true);

  // Sons curtos feitos na hora (sem arquivos de áudio)
  let chimeCtx = null;
  function chime(kind) {
    if (!prefs.sounds || myPresence() === 'dnd') return;
    try {
      chimeCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      const t = chimeCtx.currentTime;
      const [f1, f2] = { msg: [880, 1320], join: [523, 784], leave: [784, 523] }[kind] || [660, 660];
      const o = chimeCtx.createOscillator(); const g = chimeCtx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(f1, t); o.frequency.linearRampToValueAtTime(f2, t + 0.12);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.07, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      o.connect(g).connect(chimeCtx.destination); o.start(t); o.stop(t + 0.3);
    } catch {}
  }

  function notifyMessage(title, body, cid) {
    if (myPresence() === 'dnd') return;
    chime('msg');
    if (!prefs.notify || !('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
    try {
      const n = new Notification(title, { body: String(body || '').slice(0, 140), icon: 'assets/icons/campfire.png', tag: cid });
      n.onclick = () => { window.focus(); n.close(); };
    } catch {}
  }

  // ---------- Tema ----------
  const THEMES = [
    ['light', 'Claro', 'O padrão da Sintonia, fundo claro.'],
    ['dark', 'Escuro', 'Pedra escura, com a brasa da Sintonia.'],
    ['graphite', 'Grafite', 'Cinzas neutros, sem tom quente.'],
    ['auto', 'Automático', 'Segue o tema do sistema.'],
  ];
  const themePref = () => localStorage.getItem('roda-theme') || 'auto';
  function applyTheme(pref) {
    localStorage.setItem('roda-theme', pref);
    const dark = pref === 'dark' || pref === 'graphite' || (pref === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    const root = document.documentElement;
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    if (pref === 'graphite') root.setAttribute('data-tone', 'graphite'); else root.removeAttribute('data-tone');
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (themePref() === 'auto') applyTheme('auto'); });
  const themePreview = (t) => (t === 'auto'
    ? `<span class="theme-preview-split">${themePreview('dark')}${themePreview('light')}</span>`
    : `<span class="theme-preview tp-${t}"><span class="tp-shell"><i class="tp-rail"></i><i class="tp-side"></i><span class="tp-main"><i class="tp-line long"></i><i class="tp-line"></i><i class="tp-pill"></i></span></span></span>`);

  // ---------- Guia de tema (aparece uma vez) ----------
  const GUIDE = 'roda-guide-theme';
  function renderGuide() {
    const el = $('guide');
    if (localStorage.getItem(GUIDE)) { el.hidden = true; $('app').classList.remove('guide-open'); return; }
    const cur = themePref();
    el.innerHTML = `
      <div class="guide-head">
        <h3>Escolha o visual da Sintonia</h3>
        <button class="icon-btn" data-guide="close" aria-label="Fechar">${icon('multiply')}</button>
      </div>
      <p>A Sintonia segue o tema do seu sistema. Toque num tema para experimentar:</p>
      <div class="guide-themes" role="radiogroup" aria-label="Tema">
        ${THEMES.map(([id, name]) => `<button type="button" class="guide-theme ${cur === id ? 'active' : ''}" role="radio" aria-checked="${cur === id}" data-theme-pick="${id}">
          ${themePreview(id)}<span class="guide-theme-name">${name}</span></button>`).join('')}
      </div>
      <p class="guide-path">Para mudar depois: ${icon('settings')} engrenagem aqui embaixo, depois <strong>Aparência</strong>.</p>
      <div class="guide-actions">
        <button type="button" class="btn ghost" data-guide="open">Abrir Aparência</button>
        <button type="button" class="btn primary" data-guide="close">Entendi</button>
      </div>`;
    el.hidden = false;
    $('app').classList.add('guide-open');
  }
  function closeGuide() { localStorage.setItem(GUIDE, '1'); renderGuide(); }

  // ---------- Menu de contexto (status, grupo) ----------
  let menuOpener = null;
  function openMenu(items, anchor, place = 'above') {
    const m = $('menu');
    m.innerHTML = items.map((it) => {
      if (it === '-') return '<div class="menu-divider" role="separator"></div>';
      return `<button type="button" class="menu-item ${it.danger ? 'danger' : ''}" role="menuitem" data-menu="${it.id}">
        ${it.dot ? `<span class="status-dot ${it.dot}"></span>` : it.icon ? icon(it.icon) : ''}
        <span>${esc(it.label)}</span>${it.checked ? `<span class="menu-check">${icon('checkmark')}</span>` : ''}</button>`;
    }).join('');
    m._actions = Object.fromEntries(items.filter((it) => it !== '-').map((it) => [it.id, it.run]));
    m.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = m.offsetWidth, h = m.offsetHeight;
    let left = Math.min(r.left, innerWidth - w - 8);
    let top = place === 'above' ? r.top - h - 8 : r.bottom + 6;
    if (top < 8) top = r.bottom + 6;
    if (top + h > innerHeight - 8) top = innerHeight - h - 8;
    m.style.left = Math.max(8, left) + 'px';
    m.style.top = Math.max(8, top) + 'px';
    m.style.transformOrigin = place === 'above' ? 'left bottom' : 'left top';
    m.style.width = place === 'below' ? r.width + 'px' : '';
    menuOpener = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    m.querySelector('.menu-item')?.focus();
  }
  function closeMenu() {
    if ($('menu').hidden) return;
    $('menu').hidden = true;
    menuOpener?.setAttribute('aria-expanded', 'false');
  }

  const PRESENCES = [['online', 'Online'], ['idle', 'Ausente'], ['dnd', 'Não perturbe'], ['invisible', 'Invisível']];
  function statusMenu() {
    const cur = myPresence();
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    openMenu([
      ...PRESENCES.map(([id, label]) => ({
        id: 'p-' + id, label, dot: id === 'invisible' ? 'offline' : id, checked: cur === id, run: () => setPresence(id),
      })),
      '-',
      { id: 'theme', label: dark ? 'Tema claro' : 'Tema escuro', icon: dark ? 'sun' : 'crescent-moon', run: () => { applyTheme(dark ? 'light' : 'dark'); renderGuide(); } },
      ...(me.handle ? [{ id: 'copy', label: 'Copiar nome de usuário', icon: 'copy', run: () => copyText(me.handle, 'Nome de usuário copiado') }] : []),
    ], $('me-btn'), 'above');
  }

  async function setPresence(p) {
    if (MODE === 'remote') {
      const out = await attempt(() => api('/api/auth', { method: 'POST', body: { action: 'presence', presence: p } }));
      if (!out) return;
    }
    me.presence = p;
    if (MODE === 'demo') localStorage.setItem('roda-user', JSON.stringify(me));
    renderAll();
  }

  async function copyText(text, ok) {
    try { await navigator.clipboard.writeText(text); toast(ok); } catch { toast('Não deu para copiar. Selecione e copie à mão.'); }
  }

  function groupMenu() {
    const g = group();
    if (!g) return;
    const owner = g.owner === ME;
    openMenu([
      { id: 'invite', label: 'Convidar pessoas', icon: 'invite', run: () => inviteModal() },
      { id: 'settings', label: 'Configurações do grupo', icon: 'settings', run: () => openSettings('group', 'overview') },
      { id: 'text', label: 'Criar canal', icon: 'hashtag', run: () => newChannelModal('text') },
      { id: 'voice', label: 'Criar sala de voz', icon: 'high-volume', run: () => newChannelModal('voice') },
      ...(owner ? [{ id: 'cat', label: 'Criar categoria', icon: 'menu', run: () => categoryModal() }] : []),
      '-',
      owner
        ? { id: 'delete', label: 'Apagar grupo', icon: 'trash', danger: true, run: () => deleteGroup(g) }
        : { id: 'leave', label: 'Sair do grupo', icon: 'logout-rounded', danger: true, run: () => leaveGroup(g) },
    ], $('invite-btn'), 'below');
  }

  const inviteLink = (g) => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}?convite=${g.invite}`;
  function inviteModal() {
    const g = group();
    const link = inviteLink(g);
    openModal(`Convide amigos para ${g.name}`, `
      <p class="hint">${MODE === 'remote'
        ? 'Mande este link para quem você quer no grupo. Quem abrir entra depois de fazer login.'
        : 'No modo demonstração o link é só ilustrativo: convites precisam do banco conectado.'}</p>
      <div class="invite-box"><code>${esc(link)}</code><button type="button" class="btn primary" id="copy-invite">Copiar</button></div>`, null);
    $('copy-invite').onclick = () => copyText(link, 'Link copiado');
  }

  function removeGroupLocal(g) {
    if (voice.cid && findChannel(voice.cid).g?.id === g.id) leaveVoice(true);
    state.groups = state.groups.filter((x) => x.id !== g.id);
    state.active.group = HOME; state.active.dm = null;
    closeModal(); closeSettings(); save(); renderAll();
  }
  async function leaveGroup(g) {
    if (!confirm(`Sair de “${g.name}”? Você pode voltar com um convite.`)) return;
    if (MODE === 'remote' && (await attempt(() => api('/api/groups', { method: 'POST', body: { action: 'leave', groupId: g.id } }))) === undefined) return;
    removeGroupLocal(g); toast(`Você saiu de ${g.name}`);
  }
  async function deleteGroup(g) {
    if (!confirm(`Apagar “${g.name}” para todo mundo? Canais e mensagens somem e não dá para desfazer.`)) return;
    if (MODE === 'remote' && (await attempt(() => api('/api/groups', { method: 'POST', body: { action: 'delete', groupId: g.id } }))) === undefined) return;
    removeGroupLocal(g); toast('Grupo apagado');
  }

  async function logout() {
    if (MODE === 'remote' && me.guest && !confirm('Você é visitante. Se sair agora, não consegue voltar para esta conta. Sair mesmo assim?')) return;
    leaveVoice(true);
    if (MODE === 'remote') await api('/api/auth', { method: 'POST', body: { action: 'logout' } }).catch(() => {});
    else localStorage.removeItem('roda-user');
    location.href = 'index.html?sair=1';
  }

  // ---------- Configurações em tela cheia ----------
  const settings = { kind: 'user', tab: 'account', draft: null, gid: null, test: null };
  const bannerSwatches = (sel) => `<div class="swatches" role="radiogroup" aria-label="Cor do banner">
      <button type="button" class="swatch none" role="radio" aria-checked="${sel === null}" data-banner="" aria-label="Sem cor"></button>
      ${PALETTES.map(([a, b], i) => `<button type="button" class="swatch" role="radio" aria-checked="${sel === i}" data-banner="${i}" style="--c1:${a};--c2:${b}" aria-label="Cor ${i + 1}"></button>`).join('')}
    </div>`;
  const palSwatches = (sel, attr = 'data-pal-pick') => `<div class="swatches" role="radiogroup" aria-label="Cor">
      ${PALETTES.map(([a, b], i) => `<button type="button" class="swatch" role="radio" aria-checked="${sel === i}" ${attr}="${i}" style="--c1:${a};--c2:${b}" aria-label="Cor ${i + 1}"></button>`).join('')}
    </div>`;
  const bannerStyle = (b) => (b === null || b === undefined ? '' : `colored" style="--c1:${PALETTES[b][0]};--c2:${PALETTES[b][1]}`);

  function profileCard(id, { draft = null, actions = true } = {}) {
    const u = { ...user(id), ...(draft || {}) };
    const av = draft ? avatarFor(u, 'xl') : avatar(id, 'xl', true);
    const rel = id === ME ? null : relation(id);
    const relText = { friend: 'Amigos', incoming: 'Pediu sua amizade', outgoing: 'Pedido enviado', blocked: 'Bloqueado' }[rel] || '';
    const shared = id === ME ? [] : state.groups.filter((g) => g.members.includes(id));
    return `
      <div class="profile-banner ${bannerStyle(u.banner)}"></div>
      <div class="profile-avatar-wrap">${av}</div>
      <div class="profile-body">
        <h3>${esc(u.name)}</h3>
        ${u.handle ? `<div class="muted">@${esc(u.handle)}</div>` : ''}
        ${relText ? `<span class="pill">${relText}</span>` : ''}
        ${u.about ? `<section><h4>Sobre mim</h4><p>${esc(u.about)}</p></section>` : ''}
        ${shared.length ? `<section><h4>Grupos em comum</h4><p>${shared.map((g) => esc(g.name)).join(', ')}</p></section>` : ''}
        ${!actions ? '' : id === ME
          ? '<button type="button" class="btn primary block" data-pop="edit">Editar perfil</button>'
          : `<div class="profile-message"><input data-pop-msg="${id}" placeholder="Mensagem para @${esc(u.handle || first(u.name))}" maxlength="2000" aria-label="Mensagem direta"></div>
             ${!rel && !me.guest && u.handle ? `<button type="button" class="btn ghost block" data-pop="add" data-user="${id}">Adicionar amigo</button>` : ''}
             ${rel === 'incoming' ? `<button type="button" class="btn primary block" data-pop="accept" data-user="${id}">Aceitar pedido</button>` : ''}`}
      </div>`;
  }
  // Avatar a partir de um objeto (pré-visualização antes de salvar)
  function avatarFor(u, size) {
    const [c1, c2] = PALETTES[(u.pal ?? 0) % PALETTES.length];
    const p = u.presence === 'invisible' ? '' : (u.presence === 'idle' || u.presence === 'dnd') ? u.presence : 'online';
    return `<span class="avatar ${size}" style="--c1:${c1};--c2:${c2}">${esc(initials(u.name || '?'))}<span class="status ${p}"></span></span>`;
  }

  function openSettings(kind = 'user', tab = 'account') {
    closeMenu(); closePopout(); closeModal();
    settings.kind = kind; settings.tab = tab; settings.draft = null;
    settings.gid = kind === 'group' ? group()?.id : null;
    if (kind === 'group' && !settings.gid) return;
    $('settings').hidden = false;
    renderSettings();
    $('settings-close').focus();
  }
  function closeSettings() {
    if ($('settings').hidden) return;
    stopMicTest();
    $('settings').hidden = true;
    $('save-bar').hidden = true;
    settings.draft = null;
  }

  function settingsTabs() {
    if (settings.kind === 'user') {
      return [
        ['h', 'Configurações de usuário'], ['account', 'Minha conta'], ['profile', 'Perfil'],
        ['h', 'Configurações do app'], ['appearance', 'Aparência'], ['voice', 'Voz e vídeo'], ['notify', 'Notificações'],
        ['-'], ['logout', 'Sair', 'danger'],
      ];
    }
    const g = state.groups.find((x) => x.id === settings.gid);
    return [
      ['h', g?.name || 'Grupo'], ['overview', 'Visão geral'], ['invites', 'Convites'], ['members', 'Membros'],
      ['-'], g?.owner === ME ? ['delete', 'Apagar grupo', 'danger'] : ['leave', 'Sair do grupo', 'danger'],
    ];
  }

  function renderSettings() {
    $('settings-nav').innerHTML = settingsTabs().map(([id, label, cls]) => {
      if (id === 'h') return `<h4>${esc(label)}</h4>`;
      if (id === '-') return '<div class="menu-divider"></div>';
      return `<button type="button" class="settings-tab ${cls || ''} ${settings.tab === id ? 'active' : ''}" data-stab="${id}" ${settings.tab === id ? 'aria-current="page"' : ''}>${esc(label)}</button>`;
    }).join('') + `<p class="version">Sintonia v0.2${MODE === 'demo' ? ' · demonstração' : ''}</p>`;
    const panes = { account: paneAccount, profile: paneProfile, appearance: paneAppearance, voice: paneVoice, notify: paneNotify, overview: paneOverview, invites: paneInvites, members: paneMembers };
    stopMicTest();
    $('settings-inner').innerHTML = (panes[settings.tab] || paneAccount)();
    $('settings-content').scrollTop = 0;
    syncSaveBar();
    if (settings.tab === 'voice') fillDevices();
  }

  function setSettingsTab(id) {
    if (id === 'logout') return logout();
    const g = state.groups.find((x) => x.id === settings.gid);
    if (id === 'delete') return g && deleteGroup(g);
    if (id === 'leave') return g && leaveGroup(g);
    if (settings.draft && !confirm('Você tem alterações não salvas. Sair desta aba e perder as mudanças?')) return;
    settings.tab = id; settings.draft = null;
    renderSettings();
  }

  function paneAccount() {
    const claim = MODE === 'remote' && me.guest ? `
      <form class="guest-claim" id="guest-claim">
        <h3>Você entrou como visitante</h3>
        <p class="muted small">Crie um usuário e senha para entrar de outros aparelhos. Se você sair antes disso, não vai conseguir voltar para esta conta.</p>
        <div class="guest-claim-fields">
          <label class="field"><span>Nome de usuário</span><input name="handle" maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="ex.: joao.lima" required></label>
          <label class="field"><span>Senha</span><input name="password" type="password" minlength="6" autocomplete="new-password" required></label>
        </div>
        <p class="form-error" role="alert" hidden></p>
        <button class="btn primary">Criar usuário e senha</button>
      </form>` : '';
    const demo = MODE === 'demo' ? `
      <h3 class="settings-subtitle">Dados deste navegador</h3>
      <p class="muted small" style="margin-bottom:12px">No modo demonstração tudo fica salvo só aqui. Zerar apaga grupos e mensagens criados e volta ao exemplo.</p>
      <button type="button" class="btn ghost danger" data-account="reset">Zerar dados</button>` : '';
    return `
      <h2>Minha conta</h2>
      ${claim}
      <div class="account-card">
        <div class="profile-banner ${bannerStyle(me.banner)}"></div>
        <div class="account-head">
          ${avatar(ME, 'xl', true)}
          <div>
            <h3>${esc(me.name)}</h3>
            <span class="muted">${me.handle ? '@' + esc(me.handle) : 'sem nome de usuário'}</span>
          </div>
          <button type="button" class="btn primary" data-account="edit">Editar perfil</button>
        </div>
        <dl class="account-fields">
          <div><dt>Nome de exibição</dt><dd>${esc(me.name)}</dd></div>
          <div><dt>Nome de usuário</dt><dd>${me.handle ? '@' + esc(me.handle) : '—'}</dd></div>
          <div><dt>Tipo de conta</dt><dd>${MODE === 'demo' ? 'Demonstração (só neste navegador)' : me.guest ? 'Visitante' : 'Conta com usuário e senha'}</dd></div>
        </dl>
      </div>
      ${demo}`;
  }

  function profileDraft() {
    return settings.draft || { name: me.name, pal: me.pal ?? 0, banner: me.banner ?? null, about: me.about || '' };
  }
  function paneProfile() {
    const d = profileDraft();
    return `
      <h2>Perfil</h2>
      <div class="profile-editor">
        <form class="profile-fields" id="profile-form" autocomplete="off">
          <label class="field"><span>Nome de exibição</span><input name="name" maxlength="32" required value="${esc(d.name)}"></label>
          <div class="field"><span>Cor do avatar</span>${palSwatches(d.pal)}</div>
          <div class="field"><span>Cor do banner</span>${bannerSwatches(d.banner)}</div>
          <label class="field"><span>Sobre mim</span>
            <textarea name="about" maxlength="190" placeholder="Conte um pouco sobre você">${esc(d.about)}</textarea>
            <span class="char-count" id="about-count">${190 - d.about.length}</span></label>
        </form>
        <div class="profile-preview">
          <span class="muted small">Pré-visualização</span>
          <div class="profile-popout static" id="profile-preview">${profileCard(ME, { draft: d, actions: false })}</div>
        </div>
      </div>`;
  }

  function paneAppearance() {
    const cur = themePref();
    return `
      <h2>Aparência</h2>
      <p class="muted">Escolha como a Sintonia aparece neste aparelho.</p>
      <div class="theme-options" role="radiogroup" aria-label="Tema">
        ${THEMES.map(([id, name, desc]) => `<button type="button" class="theme-option ${cur === id ? 'active' : ''}" role="radio" aria-checked="${cur === id}" data-theme-pick="${id}">
          ${themePreview(id)}
          <span class="theme-option-text"><strong>${name}</strong><span class="muted small">${desc}</span></span>
          <span class="theme-check">${icon('checkmark')}</span></button>`).join('')}
      </div>`;
  }

  function paneVoice() {
    const card = (id, title, desc) => `<label class="radio-card ${prefs.noise === id ? 'active' : ''}">
        <input type="radio" name="noise" value="${id}" ${prefs.noise === id ? 'checked' : ''}>
        <span><strong>${title}</strong><span class="muted small">${desc}</span></span></label>`;
    return `
      <h2>Voz e vídeo</h2>
      <label class="field"><span>Microfone</span><select id="pref-mic"><option value="">Padrão do sistema</option></select></label>
      <div class="field"><span>Redução de ruído</span>
        <div class="radio-cards" role="radiogroup" aria-label="Redução de ruído">
          ${card('basic', 'Básica', 'A do navegador: segura ruído constante e eco, mas deixa passar teclado.')}
          ${card('off', 'Desligada', 'Som sem filtros, para tocar música ou instrumento.')}
        </div>
      </div>
      <div class="sensitivity">
        <span class="sensitivity-title">Teste do microfone</span>
        <p class="muted small">Fale normalmente: a barra mostra o volume que chega na sala.</p>
        <div class="gate-meter"><div class="gate-fill" id="gate-fill"></div></div>
        <div class="gate-legend muted small"><span id="gate-status">Teste o microfone para ver o nível</span></div>
        <div class="mic-test">
          <button type="button" class="btn soft" id="mic-test-btn">Testar microfone</button>
          <label class="check-row"><input type="checkbox" id="pref-hear" ${prefs.hearSelf ? 'checked' : ''}><span>Ouvir meu microfone no teste <span class="muted small">(use fone de ouvido)</span></span></label>
        </div>
      </div>
      <label class="field"><span>Câmera</span><select id="pref-cam"><option value="">Padrão do sistema</option></select></label>
      <p class="muted small">Os nomes dos aparelhos aparecem depois que você deixa o navegador usar o microfone ou a câmera. A troca vale na próxima vez que você entrar numa sala.</p>
      <h3 class="settings-subtitle">Atalhos</h3>
      <ul class="shortcut-list">
        <li><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd><span>Silenciar / ativar microfone</span></li>
        <li><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd><span>Desligar / ligar áudio</span></li>
        <li><kbd>Ctrl</kbd>+<kbd>K</kbd><span>Busca rápida</span></li>
      </ul>`;
  }

  function paneNotify() {
    const denied = 'Notification' in window && Notification.permission === 'denied';
    const unsupported = !('Notification' in window);
    return `
      <h2>Notificações</h2>
      <label class="toggle-row ${unsupported ? 'disabled' : ''}">
        <span><strong>Notificações na área de trabalho</strong><span class="muted small">Avisa quando alguém te menciona ou manda mensagem direta e a Sintonia está em segundo plano.</span></span>
        <input type="checkbox" class="switch" id="pref-notify" ${prefs.notify && !denied ? 'checked' : ''} ${unsupported ? 'disabled' : ''}>
      </label>
      ${denied ? '<p class="form-error">O navegador está bloqueando notificações deste site. Libere nas configurações do navegador.</p>' : ''}
      ${unsupported ? '<p class="form-error">Este navegador não mostra notificações.</p>' : ''}
      <label class="toggle-row">
        <span><strong>Sons</strong><span class="muted small">Sons de mensagem, entrada e saída de salas de voz.</span></span>
        <input type="checkbox" class="switch" id="pref-sounds" ${prefs.sounds ? 'checked' : ''}>
      </label>
      <p class="muted small" style="margin-top:14px">No modo “Não perturbe” nenhuma notificação aparece e nenhum som toca.</p>`;
  }

  // --- Grupo ---
  const settingsGroup = () => state.groups.find((x) => x.id === settings.gid);
  function paneOverview() {
    const g = settingsGroup(); if (!g) return '';
    const owner = g.owner === ME;
    const d = settings.draft || { name: g.name, pal: g.pal ?? 0 };
    const [c1, c2] = PALETTES[(d.pal ?? 0) % PALETTES.length];
    return `
      <h2>Visão geral do grupo</h2>
      <div class="overview">
        <div class="overview-icon"><span class="group-icon" id="group-icon-prev" style="--c1:${c1};--c2:${c2}">${esc(initials(d.name || '?'))}</span></div>
        <form class="profile-fields" id="group-form" autocomplete="off">
          <label class="field"><span>Nome do grupo</span><input name="name" maxlength="40" required value="${esc(d.name)}" ${owner ? '' : 'disabled'}></label>
          <div class="field"><span>Cor do grupo</span>${owner ? palSwatches(d.pal, 'data-gpal-pick') : '<span class="muted small">Só quem criou o grupo pode mudar.</span>'}</div>
        </form>
      </div>`;
  }
  function paneInvites() {
    const g = settingsGroup(); if (!g) return '';
    const link = inviteLink(g);
    return `
      <h2>Convites</h2>
      <p class="muted">${MODE === 'remote'
        ? 'Quem abrir este link entra no grupo depois de fazer login. O link vale até o grupo ser apagado.'
        : 'No modo demonstração o link é só ilustrativo: convites precisam do banco conectado.'}</p>
      <div class="copy-row"><input readonly value="${esc(link)}" aria-label="Link de convite" id="invite-link"><button type="button" class="btn primary" data-copy-invite>Copiar</button></div>`;
  }
  function paneMembers() {
    const g = settingsGroup(); if (!g) return '';
    const owner = g.owner === ME;
    const ids = [...g.members].sort((a, b) => (a === g.owner ? -1 : b === g.owner ? 1 : user(a).name.localeCompare(user(b).name)));
    return `
      <h2>Membros</h2>
      <h3 class="section-title"><span>Membros do grupo</span><span class="count">${ids.length}</span></h3>
      <div class="member-table">
        ${ids.map((id) => `<div class="member-table-row" data-user="${id}">
          ${avatar(id, 'sm', true)}
          <span class="mem-text"><strong>${esc(id === ME ? user(id).name + ' (você)' : user(id).name)}${id === g.owner ? icon('crown') : ''}</strong>
            <small>${user(id).handle ? '@' + esc(user(id).handle) : ''}</small></span>
          ${owner && id !== ME ? `<button type="button" class="btn ghost danger" data-kick="${id}">Remover</button>` : ''}
        </div>`).join('')}
      </div>`;
  }

  // Barra "alterações não salvas"
  function syncSaveBar() { $('save-bar').hidden = !settings.draft; }
  function markDraft(patch) {
    const base = settings.tab === 'profile' ? profileDraft()
      : (settings.draft || { name: settingsGroup().name, pal: settingsGroup().pal ?? 0 });
    settings.draft = { ...base, ...patch };
    syncSaveBar();
    if (settings.tab === 'profile') {
      $('profile-preview').innerHTML = profileCard(ME, { draft: settings.draft, actions: false });
      $('about-count').textContent = String(190 - settings.draft.about.length);
    } else {
      const ic = $('group-icon-prev');
      const [c1, c2] = PALETTES[settings.draft.pal % PALETTES.length];
      ic.style.setProperty('--c1', c1); ic.style.setProperty('--c2', c2);
      ic.textContent = initials(settings.draft.name || '?');
    }
  }

  async function applyDraft() {
    const d = settings.draft;
    if (!d) return;
    const btn = $('save-apply'); btn.disabled = true;
    try {
      if (settings.tab === 'profile') {
        const name = d.name.trim();
        if (!name) return toast('O nome não pode ficar vazio.');
        if (MODE === 'remote') {
          const { user: u } = await api('/api/auth', { method: 'POST', body: { action: 'profile', name, pal: d.pal, about: d.about, banner: d.banner } });
          me = { ...me, ...u };
        } else {
          Object.assign(me, { name, pal: d.pal, about: d.about.trim(), banner: d.banner });
          localStorage.setItem('roda-user', JSON.stringify(me));
        }
        toast('Perfil atualizado');
      } else {
        const g = settingsGroup();
        const name = d.name.trim();
        if (!name) return toast('O grupo precisa de um nome.');
        if (MODE === 'remote') await api('/api/groups', { method: 'POST', body: { action: 'update', groupId: g.id, name, pal: d.pal } });
        g.name = name; g.pal = d.pal;
        save();
        toast('Grupo atualizado');
      }
      settings.draft = null;
      renderSettings(); renderAll();
    } catch (err) {
      toast(err.message || 'Não deu para salvar.');
    } finally { btn.disabled = false; }
  }

  async function fillDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const fill = (sel, kind, cur) => {
      if (!sel) return;
      const devs = list.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default');
      sel.innerHTML = '<option value="">Padrão do sistema</option>' + devs.map((d, i) =>
        `<option value="${esc(d.deviceId)}" ${d.deviceId === cur ? 'selected' : ''}>${esc(d.label || (kind === 'audioinput' ? 'Microfone ' : 'Câmera ') + (i + 1))}</option>`).join('');
    };
    fill($('pref-mic'), 'audioinput', prefs.mic);
    fill($('pref-cam'), 'videoinput', prefs.cam);
  }

  function stopMicTest() {
    const t = settings.test;
    if (!t) return;
    cancelAnimationFrame(t.raf);
    t.stream.getTracks().forEach((x) => x.stop());
    t.ctx.close().catch(() => {});
    settings.test = null;
    const b = $('mic-test-btn'); if (b) b.textContent = 'Testar microfone';
    const f = $('gate-fill'); if (f) f.style.width = '0';
    const s = $('gate-status'); if (s) s.textContent = 'Teste o microfone para ver o nível';
  }
  async function startMicTest() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser(); an.fftSize = 512;
      src.connect(an);
      if (prefs.hearSelf) src.connect(ctx.destination);
      const buf = new Uint8Array(an.fftSize);
      settings.test = { stream, ctx, raf: 0 };
      $('mic-test-btn').textContent = 'Parar teste';
      fillDevices();
      const loop = () => {
        if (!settings.test) return;
        an.getByteTimeDomainData(buf);
        let sum = 0; for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
        const rms = Math.sqrt(sum / buf.length);
        const pct = Math.min(100, Math.round(rms * 400));
        $('gate-fill').style.width = pct + '%';
        $('gate-status').textContent = pct > 10 ? 'Chegando som' : 'Silêncio';
        settings.test.raf = requestAnimationFrame(loop);
      };
      loop();
    } catch {
      toast('Sem acesso ao microfone. Libere nas permissões do navegador.');
    }
  }

  function bindSettings() {
    $('settings-close').addEventListener('click', () => {
      if (settings.draft && !confirm('Você tem alterações não salvas. Fechar e perder as mudanças?')) return;
      closeSettings();
    });
    $('settings-nav').addEventListener('click', (e) => {
      const t = e.target.closest('[data-stab]');
      if (t) setSettingsTab(t.dataset.stab);
    });
    $('save-reset').addEventListener('click', () => { settings.draft = null; renderSettings(); });
    $('save-apply').addEventListener('click', applyDraft);

    const inner = $('settings-inner');
    inner.addEventListener('click', async (e) => {
      const tp = e.target.closest('[data-theme-pick]');
      if (tp) { applyTheme(tp.dataset.themePick); renderSettings(); renderGuide(); return; }
      const acc = e.target.closest('[data-account]')?.dataset.account;
      if (acc === 'edit') return setSettingsTab('profile');
      if (acc === 'reset') {
        if (!confirm('Apagar as mensagens e grupos criados neste navegador e voltar ao começo?')) return;
        leaveVoice(true); localStorage.removeItem(STORE); location.reload(); return;
      }
      const pp = e.target.closest('[data-pal-pick]');
      if (pp) { markDraft({ pal: +pp.dataset.palPick }); pp.parentElement.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s === pp))); return; }
      const bp = e.target.closest('[data-banner]');
      if (bp) { markDraft({ banner: bp.dataset.banner === '' ? null : +bp.dataset.banner }); bp.parentElement.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s === bp))); return; }
      const gp = e.target.closest('[data-gpal-pick]');
      if (gp) { markDraft({ pal: +gp.dataset.gpalPick }); gp.parentElement.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s === gp))); return; }
      if (e.target.closest('[data-copy-invite]')) return copyText($('invite-link').value, 'Link copiado');
      if (e.target.id === 'mic-test-btn') return settings.test ? stopMicTest() : startMicTest();
      const k = e.target.closest('[data-kick]');
      if (k) {
        const g = settingsGroup(); const id = k.dataset.kick;
        if (!confirm(`Remover ${user(id).name} de “${g.name}”? A pessoa pode voltar com um convite.`)) return;
        if (MODE === 'remote' && (await attempt(() => api('/api/groups', { method: 'POST', body: { action: 'kick', groupId: g.id, userId: id } }))) === undefined) return;
        g.members = g.members.filter((x) => x !== id);
        save(); renderSettings(); renderMembers();
        toast(`${first(user(id).name)} saiu do grupo`);
      }
    });
    inner.addEventListener('input', (e) => {
      const f = e.target.closest('#profile-form, #group-form');
      if (f && (e.target.name === 'name' || e.target.name === 'about')) markDraft({ [e.target.name]: e.target.value });
    });
    inner.addEventListener('change', async (e) => {
      const t = e.target;
      if (t.name === 'noise') {
        prefs.noise = t.value; savePrefs();
        inner.querySelectorAll('.radio-card').forEach((c) => c.classList.toggle('active', c.contains(t)));
        if (settings.test) { stopMicTest(); startMicTest(); }
      }
      if (t.id === 'pref-mic') { prefs.mic = t.value; savePrefs(); if (settings.test) { stopMicTest(); startMicTest(); } }
      if (t.id === 'pref-cam') { prefs.cam = t.value; savePrefs(); }
      if (t.id === 'pref-hear') { prefs.hearSelf = t.checked; savePrefs(); if (settings.test) { stopMicTest(); startMicTest(); } }
      if (t.id === 'pref-sounds') { prefs.sounds = t.checked; savePrefs(); if (t.checked) chime('msg'); }
      if (t.id === 'pref-notify') {
        if (t.checked && Notification.permission !== 'granted') {
          const p = await Notification.requestPermission().catch(() => 'denied');
          if (p !== 'granted') { prefs.notify = false; savePrefs(); return renderSettings(); }
        }
        prefs.notify = t.checked; savePrefs();
      }
    });
    inner.addEventListener('submit', async (e) => {
      if (e.target.id !== 'guest-claim') return;
      e.preventDefault();
      const fd = new FormData(e.target);
      const err = e.target.querySelector('.form-error');
      const btn = e.target.querySelector('.btn.primary'); btn.disabled = true;
      try {
        const { user: u } = await api('/api/auth', { method: 'POST', body: { action: 'upgrade', handle: String(fd.get('handle')).trim(), password: String(fd.get('password')) } });
        me = { ...me, ...u };
        toast('Conta criada. Agora você entra com usuário e senha.');
        renderSettings(); renderAll();
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false;
      } finally { btn.disabled = false; }
    });
  }

  // ---------- Busca rápida (Ctrl+K) ----------
  let qsIndex = 0;
  function quickTargets() {
    const out = [];
    for (const g of state.groups) {
      out.push({ kind: 'group', label: g.name, sub: 'Grupo', g, key: '*' });
      for (const c of g.channels) out.push({ kind: c.type, label: c.name, sub: g.name, g, c, key: '#' });
    }
    for (const d of state.dms) out.push({ kind: 'dm', label: user(d.with).name, sub: user(d.with).handle ? '@' + user(d.with).handle : 'Conversa', d, key: '@' });
    const dmWith = new Set(state.dms.map((d) => d.with));
    for (const id of friendIds('friend')) if (!dmWith.has(id)) out.push({ kind: 'friend', label: user(id).name, sub: 'Amigo', id, key: '@' });
    return out;
  }
  function quickSwitcher() {
    closeMenu(); closePopout();
    openModal('', `
      <input class="qs-input" id="qs-input" placeholder="Para onde você quer ir?" autocomplete="off" aria-label="Buscar canais, conversas e grupos">
      <div class="qs-results" id="qs-results" role="listbox"></div>
      <p class="qs-hint">Dica: comece com <code>#</code> para canais, <code>@</code> para conversas ou <code>*</code> para grupos.</p>`, null, 'quick-switcher no-title');
    const input = $('qs-input');
    const draw = () => {
      let q = input.value.trim().toLowerCase();
      let key = null;
      if (q && '#@*'.includes(q[0])) { key = q[0]; q = q.slice(1).trim(); }
      let items = quickTargets().filter((t) => (!key || t.key === key) && (!q || t.label.toLowerCase().includes(q) || (t.sub || '').toLowerCase().includes(q)));
      if (!q && !key) items = items.filter((t) => t.kind === 'dm' || t.kind === 'text' || t.kind === 'voice').slice(0, 8);
      items = items.slice(0, 30);
      qsIndex = Math.min(qsIndex, Math.max(0, items.length - 1));
      $('qs-results')._items = items;
      $('qs-results').innerHTML = items.length ? items.map((t, i) => {
        const lead = t.kind === 'group'
          ? `<span class="qs-group" style="--c1:${PALETTES[(t.g.pal ?? 0) % 8][0]};--c2:${PALETTES[(t.g.pal ?? 0) % 8][1]}">${esc(initials(t.g.name))}</span>`
          : t.kind === 'text' ? icon('hashtag') : t.kind === 'voice' ? icon('high-volume')
          : avatar(t.kind === 'dm' ? t.d.with : t.id, 'xs');
        return `<button type="button" class="qs-item ${i === qsIndex ? 'active' : ''}" role="option" aria-selected="${i === qsIndex}" data-qs="${i}">${lead}<span>${esc(t.label)}</span><span class="muted">${esc(t.sub || '')}</span></button>`;
      }).join('') : '<p class="qs-empty">Nada encontrado.</p>';
    };
    input.addEventListener('input', () => { qsIndex = 0; draw(); });
    input.addEventListener('keydown', (e) => {
      const items = $('qs-results')._items || [];
      if (e.key === 'ArrowDown') { e.preventDefault(); qsIndex = (qsIndex + 1) % Math.max(1, items.length); draw(); }
      if (e.key === 'ArrowUp') { e.preventDefault(); qsIndex = (qsIndex - 1 + items.length) % Math.max(1, items.length); draw(); }
      if (e.key === 'Enter') { e.preventDefault(); if (items[qsIndex]) goQuick(items[qsIndex]); }
    });
    qsIndex = 0; draw();
    setTimeout(() => input.focus(), 30);
  }
  function goQuick(t) {
    closeModal();
    if (t.kind === 'group') return selectGroup(t.g.id);
    if (t.kind === 'dm') return selectHome(t.d.id);
    if (t.kind === 'friend') return openDm(t.id);
    state.active.group = t.g.id;
    selectChannel(t.c.id);
  }

  // ---------- Selecionar amigo (nova conversa) ----------
  function friendPicker() {
    const ids = friendIds('friend').sort((a, b) => user(a).name.localeCompare(user(b).name));
    openModal('Selecionar amigos', `
      <p class="muted-center">Escolha com quem você quer conversar.</p>
      <input class="filter-input" id="pick-filter" placeholder="Digite o nome de um amigo" autocomplete="off" aria-label="Filtrar amigos">
      <div class="friend-picker" id="pick-list">
        ${ids.map((id) => `<label class="friend-pick" data-name="${esc((user(id).name + ' ' + (user(id).handle || '')).toLowerCase())}">
          ${avatar(id, 'sm', true)}<span class="mem-text"><strong>${esc(user(id).name)}</strong><small>${user(id).handle ? '@' + esc(user(id).handle) : ''}</small></span>
          <input type="radio" name="pick" value="${id}"></label>`).join('') || '<p class="hint">Nenhum amigo disponível. Adicione alguém na página Amigos.</p>'}
      </div>
      <div class="modal-actions"><button class="btn primary block" ${ids.length ? '' : 'disabled'}>Abrir conversa</button></div>`,
    async (fd) => {
      const id = fd.get('pick');
      if (!id) return modalError('Escolha um amigo.');
      closeModal(); openDm(String(id));
      return false;
    });
    $('pick-filter').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      document.querySelectorAll('#pick-list .friend-pick').forEach((l) => { l.hidden = !!q && !l.dataset.name.includes(q); });
    });
  }

  // ---------- Cartão de perfil ----------
  let popoutFor = null;
  function openPopout(id, anchor) {
    closeMenu();
    const p = $('popout');
    if (!p.hidden && popoutFor === id) return closePopout();
    popoutFor = id;
    p.innerHTML = profileCard(id);
    p.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = p.offsetWidth, h = p.offsetHeight;
    let left = r.left - w - 12;
    if (left < 8) left = Math.min(r.right + 12, innerWidth - w - 8);
    let top = Math.min(Math.max(8, r.top - 20), innerHeight - h - 8);
    p.style.left = Math.max(8, left) + 'px';
    p.style.top = Math.max(8, top) + 'px';
    p.querySelector('input, button')?.focus({ preventScroll: true });
  }
  function closePopout() {
    if ($('popout').hidden) return;
    $('popout').hidden = true; popoutFor = null;
  }
  function bindPopout() {
    $('popout').addEventListener('click', (e) => {
      const b = e.target.closest('[data-pop]');
      if (!b) return;
      const a = b.dataset.pop;
      closePopout();
      if (a === 'edit') return openSettings('user', 'profile');
      if (a === 'accept') return friendAction('accept', b.dataset.user);
      if (a === 'add') {
        friendTab = 'add'; selectHome(null);
        const inp = $('friends-list').querySelector('input');
        if (inp) { inp.value = user(b.dataset.user).handle || ''; sendFriendRequest($('add-friend-form')); }
      }
    });
    $('popout').addEventListener('keydown', async (e) => {
      const inp = e.target.closest('[data-pop-msg]');
      if (!inp || e.key !== 'Enter' || !inp.value.trim()) return;
      e.preventDefault();
      const id = inp.dataset.popMsg; const text = inp.value.trim();
      closePopout();
      await openDm(id);
      const d = state.dms.find((x) => x.with === id);
      if (d) await attempt(() => postMessage(d.id, text));
    });
  }

  // Clique fora fecha menu e cartão
  document.addEventListener('mousedown', (e) => {
    if (!$('menu').hidden && !e.target.closest('#menu') && !e.target.closest('[aria-expanded="true"]')) closeMenu();
    if (!$('popout').hidden && !e.target.closest('#popout') && !e.target.closest('[data-user]')) closePopout();
  });
  $('menu').addEventListener('click', (e) => {
    const b = e.target.closest('[data-menu]');
    if (!b) return;
    const run = $('menu')._actions?.[b.dataset.menu];
    closeMenu();
    run?.();
  });
  $('menu').addEventListener('keydown', (e) => {
    const items = [...$('menu').querySelectorAll('.menu-item')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
  });
  $('guide').addEventListener('click', (e) => {
    const tp = e.target.closest('[data-theme-pick]');
    if (tp) { applyTheme(tp.dataset.themePick); renderGuide(); return; }
    const a = e.target.closest('[data-guide]')?.dataset.guide;
    if (a === 'close') closeGuide();
    if (a === 'open') { closeGuide(); openSettings('user', 'appearance'); }
  });

  // ---------- Diversos ----------
  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
  }

  function autosize() {
    const i = $('input');
    i.style.height = 'auto';
    i.style.height = Math.min(i.scrollHeight, 180) + 'px';
  }
  function updateSend() { $('send-btn').disabled = !$('input').value.trim(); }

  function openDrawer() { $('app').classList.add('drawer'); }
  function closeDrawer() { $('app').classList.remove('drawer'); }

  function insertAtCursor(text) {
    const i = $('input');
    const s = i.selectionStart ?? i.value.length;
    i.value = i.value.slice(0, s) + text + i.value.slice(i.selectionEnd ?? s);
    i.selectionStart = i.selectionEnd = s + text.length;
    i.focus(); autosize(); updateSend();
  }

  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const max = 900;
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(img.src);
        resolve(cv.toDataURL('image/jpeg', 0.8));
      };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  }

  function showDemoBanner(health) {
    const reason = !health
      ? 'o servidor da API não respondeu'
      : health.db === 'missing'
        ? 'o banco de dados não está conectado (falta DATABASE_URL)'
        : health.db === 'schema_missing'
          ? 'o banco está conectado, mas as tabelas não foram criadas (npm run db:migrate)'
          : 'não foi possível falar com o banco de dados';
    $('demo-banner').innerHTML = `<strong>Modo demonstração</strong><span>Motivo: ${esc(reason)}. Os dados ficam só neste navegador e as outras pessoas são simuladas.</span>`;
    $('demo-banner').hidden = false;
  }

  // ---------- Eventos ----------
  function bindEvents() {
    // Navegadores só tocam áudio depois de um clique na página
    document.addEventListener('click', () => {
      document.querySelectorAll('#voice-audio audio').forEach((a) => { if (a.paused) a.play().catch(() => {}); });
    });
    $('rail').addEventListener('click', (e) => {
      const b = e.target.closest('[data-group]');
      if (b) return selectGroup(b.dataset.group);
      if (e.target.closest('#add-group')) return addGroupModal();
      if (e.target.closest('.home')) selectHome(null);
    });

    $('channels').addEventListener('click', (e) => {
      const nc = e.target.closest('[data-new-channel]');
      if (nc) return newChannelModal(nc.dataset.newChannel, nc.dataset.inCategory || null);
      if (e.target.closest('[data-invite]')) return inviteModal();
      const ec = e.target.closest('[data-edit-channel]');
      if (ec) return editChannelModal(ec.dataset.editChannel);
      const cat = e.target.closest('[data-category]');
      if (cat) return toggleCategory(cat.dataset.category);
      if (e.target.closest('[data-new-dm]')) return friendPicker();
      if (e.target.closest('[data-friends]')) return selectHome(null);
      const dm = e.target.closest('[data-dm]');
      if (dm) return selectHome(dm.dataset.dm);
      const ch = e.target.closest('[data-channel]');
      if (!ch) return;
      selectChannel(ch.dataset.channel);
      // Como no Ecoa: um clique na sala de voz já entra nela
      const found = findChannel(ch.dataset.channel);
      if (found?.c?.type === 'voice' && voice.cid !== found.c.id) joinVoice(found.c.id);
    });

    $('channels').addEventListener('keydown', (e) => {
      const cat = e.target.closest('[data-category]');
      if (cat && e.target === cat && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCategory(cat.dataset.category); }
    });
    $('channels').addEventListener('contextmenu', (e) => {
      const ch = e.target.closest('[data-channel]');
      const cat = e.target.closest('[data-category]');
      if (!ch && !cat) return;
      e.preventDefault();
      if (ch) channelMenu(ch.dataset.channel, ch); else categoryMenu(cat.dataset.category, cat);
    });
    $('channels').addEventListener('dragstart', (e) => {
      const ch = e.target.closest?.('.ch[data-channel][draggable]');
      const cat = e.target.closest?.('[data-category][draggable]');
      if (ch) Object.assign(drag, { kind: 'channel', id: ch.dataset.channel });
      else if (cat) Object.assign(drag, { kind: 'category', id: cat.dataset.category });
      else return;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', drag.id);
      requestAnimationFrame(() => (ch || cat.parentElement).classList.add('dragging'));
    });
    $('channels').addEventListener('dragover', (e) => {
      const t = dropTarget(e);
      clearDropMarks();
      if (!t) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      t.el.classList.add('drop-' + t.mode);
    });
    $('channels').addEventListener('drop', (e) => {
      const t = dropTarget(e);
      clearDropMarks();
      if (!t) return;
      e.preventDefault();
      dropIt(t);
    });
    $('channels').addEventListener('dragend', () => {
      clearDropMarks();
      document.querySelectorAll('#channels .dragging').forEach((el) => el.classList.remove('dragging'));
      drag.kind = drag.id = null;
    });

    $('find-btn').addEventListener('click', quickSwitcher);
    $('friend-tabs').addEventListener('click', (e) => {
      const t = e.target.closest('[data-tab]');
      if (!t) return;
      friendTab = t.dataset.tab; renderFriends();
    });
    $('friends-list').addEventListener('click', (e) => {
      const go = e.target.closest('[data-tab-go]');
      if (go) { friendTab = go.dataset.tabGo; return renderFriends(); }
      const row = e.target.closest('[data-user]');
      if (!row) return;
      const act = e.target.closest('[data-friend-act]');
      if (act) {
        const a = act.dataset.friendAct;
        return a === 'dm' ? openDm(row.dataset.user) : friendAction(a, row.dataset.user);
      }
      if (row.hasAttribute('data-open-dm') && !e.target.closest('button')) openDm(row.dataset.user);
    });
    $('friends-list').addEventListener('input', (e) => { if (e.target.id === 'friend-search') renderFriends(); });
    $('friends-list').addEventListener('submit', (e) => {
      if (e.target.id !== 'add-friend-form') return;
      e.preventDefault(); sendFriendRequest(e.target);
    });

    $('messages').addEventListener('scroll', () => {
      const box = $('messages');
      stickBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
      updateJump();
      if (box.scrollTop < 200) loadOlder();
    }, { passive: true });
    // Imagem que termina de carregar não empurra a conversa para cima
    $('messages').addEventListener('load', () => { if (stickBottom) { const b = $('messages'); b.scrollTop = b.scrollHeight; } }, true);
    $('jump-latest').addEventListener('click', () => {
      const box = $('messages');
      box.scrollTo({ top: box.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
    $('messages').addEventListener('submit', (e) => { if (e.target.matches('.edit-box')) { e.preventDefault(); saveEdit(); } });
    $('messages').addEventListener('keydown', (e) => {
      if (!e.target.closest('.edit-box')) return;
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); saveEdit(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEdit(); }
    });
    $('messages').addEventListener('input', (e) => {
      if (editing && e.target.matches('.edit-box textarea')) { editing.text = e.target.value; sizeEdit(e.target); }
    });

    $('messages').addEventListener('click', (e) => {
      const art = e.target.closest('.msg');
      const sp = e.target.closest('.spoiler');
      if (sp) { sp.classList.toggle('open'); return; }
      if (e.target.closest('[data-edit-cancel]')) return cancelEdit();
      if (e.target.closest('.edit-box')) return;
      const yt = e.target.closest('[data-yt]');
      if (yt) return playYoutube(yt);
      const pic = e.target.closest('[data-lightbox]');
      if (pic) return openLightbox(pic.src, pic.alt);
      const who = e.target.closest('[data-user]');
      if (who && !e.target.closest('.reply-ref')) {
        openPopout(who.dataset.user, who);
        return;
      }
      if (!art) return;
      const cid = channel().id; const mid = art.dataset.id;
      const r = e.target.closest('[data-react]');
      if (r) return toggleReaction(cid, mid, r.dataset.react);
      const act = e.target.closest('[data-act]')?.dataset.act;
      // Telas de toque não têm "passar o mouse": um toque mostra as ações
      if (!act && matchMedia('(hover: none)').matches) {
        document.querySelectorAll('.msg.tapped').forEach((x) => x !== art && x.classList.remove('tapped'));
        art.classList.toggle('tapped');
        return;
      }
      if (act === 'edit') return startEdit(mid);
      if (act === 'reply') setReply(mid);
      if (act === 'pin') togglePin(cid, mid);
      if (act === 'delete' && confirm('Apagar esta mensagem? Não dá para desfazer.')) deleteMessage(cid, mid);
    });

    $('members').addEventListener('click', (e) => {
      const fa = e.target.closest('[data-friend-act]');
      if (fa) {
        const id = fa.closest('[data-user]').dataset.user;
        const a = fa.dataset.friendAct;
        if (a === 'add') {
          friendTab = 'add'; selectHome(null);
          const inp = $('friends-list').querySelector('input');
          if (inp) { inp.value = user(id).handle || ''; sendFriendRequest($('add-friend-form')); }
          return;
        }
        return friendAction(a, id);
      }
      const gg = e.target.closest('[data-goto-group]');
      if (gg) return selectGroup(gg.dataset.gotoGroup);
      const gv = e.target.closest('[data-go-voice]');
      if (gv) {
        state.active.group = gv.dataset.goGroup; state.active.channel[gv.dataset.goGroup] = gv.dataset.goVoice;
        closeDrawer(); save(); renderAll();
        return;
      }
      const m = e.target.closest('.mem');
      if (!m) return;
      openPopout(m.dataset.user, m);
    });

    $('composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
    $('input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
      if (e.key === 'Escape' && replyTo) clearReply();
      // Como no Ecoa: seta para cima com a caixa vazia edita sua última mensagem
      if (e.key === 'ArrowUp' && !$('input').value) {
        const c = channel();
        const last = c && [...(state.messages[c.id] || [])].reverse().find((m) => m.author === ME);
        if (last) { e.preventDefault(); startEdit(last.id); }
      }
    });
    $('input').addEventListener('input', () => { autosize(); updateSend(); });
    $('reply-cancel').addEventListener('click', clearReply);

    $('attach-btn').addEventListener('click', () => $('file-input').click());
    $('file-input').addEventListener('change', async (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      for (const f of files) {
        if (!f.type.startsWith('image/')) { toast('Por enquanto só dá para mandar imagens.'); continue; }
        try {
          const data = await shrinkImage(f);
          const ok = await attempt(() => postMessage(channel().id, $('input').value.trim(), { image: data }));
          if (ok) { $('input').value = ''; autosize(); updateSend(); }
        } catch { toast('Não deu para ler essa imagem.'); }
      }
    });

    const pop = $('emoji-pop');
    pop.innerHTML = EMOJIS.map((em) => `<button type="button" data-emoji="${em}" aria-label="${em}">${em}</button>`).join('');
    $('emoji-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      pop.hidden = !pop.hidden;
      $('emoji-btn').setAttribute('aria-expanded', String(!pop.hidden));
    });
    pop.addEventListener('click', (e) => {
      const b = e.target.closest('[data-emoji]');
      if (b) { insertAtCursor(b.dataset.emoji); pop.hidden = true; }
    });
    document.addEventListener('click', (e) => {
      if (!pop.hidden && !e.target.closest('.emoji-anchor')) pop.hidden = true;
    });

    $('search').addEventListener('input', (e) => { query = e.target.value; scheduleSearch(); });

    $('mic-btn').addEventListener('click', toggleMute);
    $('deaf-btn').addEventListener('click', toggleDeaf);
    $('settings-btn').addEventListener('click', () => { if (!$('guide').hidden) closeGuide(); openSettings('user', 'account'); });
    $('me-btn').addEventListener('click', () => ($('menu').hidden ? statusMenu() : closeMenu()));
    $('invite-btn').addEventListener('click', () => ($('menu').hidden ? groupMenu() : closeMenu()));
    bindSettings();
    bindPopout();
    $('pins-btn').addEventListener('click', pinsModal);
    $('members-btn').addEventListener('click', () => { state.showMembers = !state.showMembers; save(); renderHeader(); });

    $('join-btn').addEventListener('click', () => joinVoice(channel().id));
    $('ctrl-mic').addEventListener('click', toggleMute);
    $('ctrl-deaf').addEventListener('click', toggleDeaf);
    $('ctrl-cam').addEventListener('click', toggleCam);
    $('ctrl-screen').addEventListener('click', toggleScreen);
    $('ctrl-leave').addEventListener('click', () => leaveVoice());
    $('voice-bar-leave').addEventListener('click', () => leaveVoice());
    $('voice-bar-cam').addEventListener('click', toggleCam);
    $('voice-bar-screen').addEventListener('click', toggleScreen);
    $('voice-bar-settings').addEventListener('click', () => openSettings('user', 'voice'));
    $('voice-bar').addEventListener('click', (e) => {
      if (e.target.closest('button') || !voice.cid) return;
      const { g } = findChannel(voice.cid);
      if (!g) return;
      state.active.group = g.id; state.active.channel[g.id] = voice.cid;
      save(); renderAll();
    });

    $('drawer-btn').addEventListener('click', openDrawer);
    $('scrim').addEventListener('click', closeDrawer);

    $('modal-close').addEventListener('click', closeModal);
    $('modal-back').addEventListener('click', (e) => {
      if (e.target === $('modal-back') || e.target.closest('[data-close]')) return closeModal();
      const choice = e.target.closest('.choice-item');
      if (choice) return (choice.dataset.choice === 'create' ? newGroupModal : joinModal)();
      const sw = e.target.closest('.swatch');
      if (sw) sw.parentElement.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s === sw)));
      const delCh = e.target.closest('[data-delete-channel]');
      if (delCh) return deleteChannel(delCh.dataset.deleteChannel);
      const delCat = e.target.closest('[data-delete-category]');
      if (delCat) return deleteCategory(delCat.dataset.deleteCategory);
      const fnd = e.target.closest('[data-find]');
      if (fnd) { closeModal(); return openDm(fnd.dataset.find); }
      const jump = e.target.closest('[data-jump]');
      if (jump) {
        closeModal();
        const el = document.querySelector(`.msg[data-id="${jump.dataset.jump}"]`);
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el?.classList.add('fresh');
      }
    });
    $('modal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!modalSubmit) return closeModal();
      const submitBtn = e.target.querySelector('.btn.primary');
      if (submitBtn) submitBtn.disabled = true;
      try {
        const result = await modalSubmit(new FormData(e.target), e.target);
        if (result !== false && !e.target.querySelector('.form-error:not([hidden])')) closeModal();
      } catch (err) {
        modalError(err.message || 'Algo deu errado.');
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    document.addEventListener('keydown', (e) => {
      const k = (e.key || '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && k === 'k') { e.preventDefault(); return quickSwitcher(); }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === 'm') { e.preventDefault(); return toggleMute(); }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && k === 'd') { e.preventDefault(); return toggleDeaf(); }
      if (e.key !== 'Escape') return;
      if (closeLightbox()) return;
      if (!$('menu').hidden) { closeMenu(); menuOpener?.focus(); }
      else if (!$('popout').hidden) closePopout();
      else if (!$('modal-back').hidden) closeModal();
      else if (!$('settings').hidden) $('settings-close').click();
      else if (!$('emoji-pop').hidden) $('emoji-pop').hidden = true;
      else closeDrawer();
    });

    window.addEventListener('pagehide', () => {
      if (MODE === 'remote' && voice.cid) {
        navigator.sendBeacon('/api/voice', new Blob([JSON.stringify({ channelId: null })], { type: 'application/json' }));
      }
    });
  }

  // ---------- Início ----------
  async function boot() {
    bindEvents();

    let health = null;
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      health = r.ok ? await r.json() : null;
    } catch {}

    if (health && health.db === 'ok') {
      const { user: u } = await api('/api/auth').catch(() => ({ user: null }));
      if (!u) { location.replace('index.html'); return; }
      MODE = 'remote';
      P2P = health.voice === 'socket' ? 'socket' : 'neon';
      me = u; ME = u.id;
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(ACTIVE)) || {}; } catch {}
      state = {
        users: {}, groups: [], messages: {}, unread: {}, voiceState: {},
        friends: {}, dms: [], activeNow: [],
        active: saved.active || { group: HOME, dm: null, channel: {} },
        showMembers: saved.showMembers ?? true,
      };
      try {
        await refreshBootstrap();
      } catch (err) {
        toast(`Não deu para carregar seus grupos: ${err.message}`);
      }
      const code = sessionStorage.getItem('roda-invite');
      if (code) {
        sessionStorage.removeItem('roda-invite');
        await attempt(async () => {
          const out = await api('/api/groups', { method: 'POST', body: { action: 'join', code } });
          await refreshBootstrap();
          state.active.group = out.groupId;
          toast(`Você entrou em ${out.name}`);
        });
      }
      startRemoteLoops();
    } else {
      MODE = 'demo';
      try { me = JSON.parse(localStorage.getItem('roda-user')); } catch {}
      if (!me || !me.name) { location.replace('index.html'); return; }
      ME = 'me';
      try { state = JSON.parse(localStorage.getItem(STORE)); } catch {}
      if (!state || !state.groups) state = seed();
      // Dados salvos antes de existir a página de Amigos: completa com o exemplo
      if (!state.friends || !state.dms) {
        const s0 = seed();
        for (const [id, u] of Object.entries(s0.users)) state.users[id] = { ...u, ...state.users[id], handle: state.users[id]?.handle || u.handle };
        state.friends = s0.friends; state.dms = s0.dms;
        for (const d of s0.dms) state.messages[d.id] = s0.messages[d.id];
      }
      state.voiceState ||= {};
      normalizeActive();
      state.groups.forEach((g) => g.channels.forEach((c) => { if (c.type === 'voice') c.occupants = c.occupants.filter((id) => id !== ME); }));
      showDemoBanner(health);
      startDemoLoops();
    }

    // Em telas médias e pequenas a lista de membros flutua sobre o chat: começa fechada.
    if (matchMedia('(max-width: 900px)').matches) state.showMembers = false;
    const c = channel(); if (c) delete state.unread[c.id];
    save();
    $('app').classList.remove('loading');
    renderAll();
    renderGuide();
    updateSend();
    if (me.guest && !sessionStorage.getItem('roda-guest-hint') && !$('toast').classList.contains('show')) {
      sessionStorage.setItem('roda-guest-hint', '1');
      toast('Você entrou como visitante');
    }
  }

  boot();
})();
