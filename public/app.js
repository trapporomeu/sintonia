// Tela de entrada do Sintonia.
//
// Com banco (GET /api/health responde db: "ok"): contas de verdade pela API,
// sessão em cookie HttpOnly, senha nunca guardada no navegador.
// Sem banco: modo demonstração. O nome fica só neste navegador e a página
// avisa o motivo, em vez de quebrar.

const $ = (id) => document.getElementById(id);

const form = $('auth-form');
const user = $('username');
const display = $('display');
const pass = $('password');
const submit = $('submit');
const toastEl = $('toast');
const errorEl = $('form-error');

let mode = 'login'; // 'login' | 'signup' | 'guest'
let backend = 'checking'; // 'remote' | 'demo'

// Convite: ?convite=CODIGO fica guardado até a pessoa entrar
const inviteCode = new URLSearchParams(location.search).get('convite');
if (inviteCode) sessionStorage.setItem('roda-invite', inviteCode.toLowerCase());

const copy = {
  login: {
    title: 'Bom te ver por aqui',
    sub: 'Entre e continue a conversa.',
    submit: 'Entrar',
    switchText: 'Primeira vez aqui?',
    switchBtn: 'Criar conta',
  },
  signup: {
    title: 'Chega mais',
    sub: 'Escolha um usuário e uma senha. O nome pode mudar depois.',
    submit: 'Criar conta',
    switchText: 'Já tem conta?',
    switchBtn: 'Entrar',
  },
  guest: {
    title: 'Entrar como visitante',
    sub: 'Só diga seu nome. Se gostar, dá para criar usuário e senha depois, sem perder nada.',
    submit: 'Entrar como visitante',
    switchText: 'Já tem conta?',
    switchBtn: 'Entrar',
  },
};

function setMode(next) {
  mode = next;
  const c = copy[mode];
  $('auth-title').textContent = c.title;
  $('auth-sub').textContent = c.sub;
  submit.textContent = c.submit;
  $('switch-text').textContent = c.switchText;
  $('switch').textContent = c.switchBtn;
  $('field-user').hidden = mode === 'guest';
  $('field-pass').hidden = mode === 'guest';
  $('field-name').hidden = mode === 'login';
  $('name-label').textContent = mode === 'guest' ? 'Seu nome' : 'Como quer ser chamado (opcional)';
  display.placeholder = mode === 'guest' ? 'Como os outros vão te ver' : 'ex.: João';
  $('guest').hidden = mode === 'guest';
  $('auth-or').hidden = mode === 'guest';
  pass.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  clearErrors();
  form.style.animation = 'none';
  void form.offsetWidth;
  form.style.animation = '';
  (mode === 'guest' ? display : user).focus();
}

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
}

function showError(msg, field) {
  errorEl.textContent = msg;
  errorEl.hidden = false;
  if (field) { field.classList.add('invalid'); field.focus(); }
  form.classList.remove('shake');
  void form.offsetWidth;
  form.classList.add('shake');
}
function clearErrors() {
  errorEl.hidden = true;
  form.querySelectorAll('.invalid').forEach((el) => el.classList.remove('invalid'));
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || 'Algo deu errado. Tente de novo.');
    err.code = data.error;
    throw err;
  }
  return data;
}

function validate() {
  const problems = [];
  if (mode !== 'guest') {
    const h = user.value.trim();
    if (!h) problems.push([user, 'Informe seu usuário.']);
    else if (mode === 'signup' && !/^[a-z0-9._-]{2,32}$/i.test(h.replace(/\s+/g, '.'))) {
      problems.push([user, 'Usuário: de 2 a 32 caracteres, só letras sem acento, números, ponto, hífen ou sublinhado.']);
    }
    if (pass.value.length < 6) problems.push([pass, 'A senha precisa de pelo menos 6 caracteres.']);
  } else if (!display.value.trim()) {
    problems.push([display, 'Diga como quer ser chamado.']);
  }
  return problems;
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors();
  const problems = validate();
  if (problems.length) {
    problems.forEach(([el]) => el.classList.add('invalid'));
    return showError(problems[0][1], problems[0][0]);
  }

  submit.disabled = true;
  submit.textContent = mode === 'signup' ? 'Criando…' : 'Entrando…';
  const handle = user.value.trim().toLowerCase().replace(/\s+/g, '.');

  try {
    if (backend === 'remote') {
      const body = mode === 'guest'
        ? { action: 'guest', name: display.value.trim() }
        : { action: mode, handle, password: pass.value, name: display.value.trim() || undefined };
      await api('/api/auth', body);
      location.href = 'app.html';
    } else {
      const name = mode === 'guest' ? display.value.trim() : (display.value.trim() || handle);
      enterDemo({ name, handle: mode === 'guest' ? 'visitante' : handle, guest: mode === 'guest' });
    }
  } catch (err) {
    submit.disabled = false;
    submit.textContent = copy[mode].submit;
    const field = err.code === 'bad_credentials' ? pass : err.code === 'handle_taken' ? user : null;
    showError(err.message, field);
  }
});

form.querySelectorAll('input').forEach((i) => i.addEventListener('input', () => {
  i.classList.remove('invalid');
  if (!form.querySelector('.invalid')) errorEl.hidden = true;
}));

$('switch').addEventListener('click', () => setMode(mode === 'login' ? 'signup' : 'login'));
$('guest').addEventListener('click', () => setMode('guest'));

function enterDemo(profile) {
  let old = null;
  try { old = JSON.parse(localStorage.getItem('roda-user')); } catch {}
  if (old && old.handle === profile.handle) profile.pal = old.pal;
  localStorage.setItem('roda-user', JSON.stringify(profile));
  location.href = 'app.html';
}

$('peek').addEventListener('click', () => {
  const show = pass.type === 'password';
  pass.type = show ? 'text' : 'password';
  $('peek-icon').style.setProperty('--src', `url(assets/icons/${show ? 'invisible' : 'visible'}.png)`);
  $('peek').setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
});

$('theme-toggle').addEventListener('click', () => {
  const root = document.documentElement;
  const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  root.setAttribute('data-theme', next);
  localStorage.setItem('roda-theme', next);
  syncThemeIcon();
});

function syncThemeIcon() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  $('theme-icon').style.setProperty('--src', `url(assets/icons/${dark ? 'sun' : 'crescent-moon'}.png)`);
}
syncThemeIcon();

// Descobre se há banco e se a pessoa já está logada
(async () => {
  let health = null;
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    health = r.ok ? await r.json() : null;
  } catch {}

  if (health && health.db === 'ok') {
    backend = 'remote';
    try {
      const { user: me } = await api('/api/auth');
      if (me && !location.search.includes('sair')) return location.replace('app.html');
    } catch {}
    const code = sessionStorage.getItem('roda-invite');
    if (code) {
      try {
        const g = await api(`/api/groups?code=${encodeURIComponent(code)}`);
        const note = $('invite-note');
        note.textContent = `Você foi convidado para ${g.name}. Entre ou crie uma conta para participar.`;
        note.hidden = false;
      } catch (err) {
        sessionStorage.removeItem('roda-invite');
        toast(err.message);
      }
    }
    return;
  }

  backend = 'demo';
  const reason = !health
    ? 'O servidor da API não respondeu.'
    : health.db === 'missing'
      ? 'O banco de dados ainda não está conectado (falta DATABASE_URL).'
      : health.db === 'schema_missing'
        ? 'O banco está conectado, mas as tabelas ainda não foram criadas.'
        : 'Não foi possível falar com o banco de dados.';
  const note = $('demo-note');
  note.textContent = `Modo demonstração: ${reason} Dá para testar tudo, mas os dados ficam só neste navegador e as outras pessoas são simuladas.`;
  note.hidden = false;

  try {
    const saved = JSON.parse(localStorage.getItem('roda-user'));
    if (saved && saved.name && !location.search.includes('sair')) location.replace('app.html');
  } catch {}
})();
