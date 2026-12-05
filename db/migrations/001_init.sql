-- Sintonia: esquema inicial.
-- Aplicar com:  npm run db:migrate   (ou colar no SQL Editor do Neon)
-- Pode rodar mais de uma vez: tudo usa "if not exists".

create extension if not exists pgcrypto;  -- gen_random_uuid()

create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  handle        text not null unique check (handle ~ '^[a-z0-9._-]{2,32}$'),
  display_name  text not null check (char_length(display_name) between 1 and 32),
  password_hash text,                         -- null para visitantes
  is_guest      boolean not null default false,
  palette       smallint not null default 0 check (palette between 0 and 7),
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now()
);

create table if not exists sessions (
  token_hash  text primary key,               -- sha256 do token do cookie
  user_id     uuid not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists sessions_user_idx on sessions(user_id);

create table if not exists groups (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(name) between 1 and 40),
  palette      smallint not null default 0 check (palette between 0 and 7),
  owner_id     uuid references users(id) on delete set null,
  invite_code  text not null unique,
  created_at   timestamptz not null default now()
);

create table if not exists group_members (
  group_id   uuid not null references groups(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  role       text not null default 'member' check (role in ('owner', 'member')),
  joined_at  timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index if not exists group_members_user_idx on group_members(user_id);

create table if not exists channels (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references groups(id) on delete cascade,
  kind        text not null check (kind in ('text', 'voice')),
  name        text not null check (char_length(name) between 1 and 32),
  topic       text not null default '' check (char_length(topic) <= 120),
  position    integer not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists channels_group_idx on channels(group_id, position);

create table if not exists messages (
  id          uuid primary key default gen_random_uuid(),
  channel_id  uuid not null references channels(id) on delete cascade,
  author_id   uuid references users(id) on delete set null,
  body        text not null default '' check (char_length(body) <= 4000),
  image_data  text check (image_data is null or char_length(image_data) <= 1500000),
  reply_to    uuid references messages(id) on delete set null,
  pinned      boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists messages_channel_time_idx on messages(channel_id, created_at);

create table if not exists reactions (
  message_id  uuid not null references messages(id) on delete cascade,
  user_id     uuid not null references users(id) on delete cascade,
  emoji       text not null check (char_length(emoji) between 1 and 16),
  created_at  timestamptz not null default now(),
  primary key (message_id, user_id, emoji)
);

-- Quem está em qual sala de voz. Vale enquanto updated_at for recente
-- (o navegador manda um sinal a cada ~10 s).
create table if not exists voice_presence (
  user_id     uuid primary key references users(id) on delete cascade,
  channel_id  uuid not null references channels(id) on delete cascade,
  muted       boolean not null default false,
  deaf        boolean not null default false,
  updated_at  timestamptz not null default now()
);
create index if not exists voice_presence_channel_idx on voice_presence(channel_id);

-- Até onde cada pessoa leu cada canal (contador de não lidas).
create table if not exists read_state (
  user_id       uuid not null references users(id) on delete cascade,
  channel_id    uuid not null references channels(id) on delete cascade,
  last_read_at  timestamptz not null default now(),
  primary key (user_id, channel_id)
);
