-- Amigos, bloqueios e conversas diretas.
-- Aplicar com:  npm run db:migrate
-- Pode rodar mais de uma vez.

-- Pedido de amizade: requester pediu, addressee recebe.
-- status 'pending' = esperando resposta; 'accepted' = amigos.
create table if not exists friendships (
  requester_id  uuid not null references users(id) on delete cascade,
  addressee_id  uuid not null references users(id) on delete cascade,
  status        text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at    timestamptz not null default now(),
  primary key (requester_id, addressee_id),
  check (requester_id <> addressee_id)
);
create index if not exists friendships_addressee_idx on friendships(addressee_id);

create table if not exists blocks (
  blocker_id  uuid not null references users(id) on delete cascade,
  blocked_id  uuid not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index if not exists blocks_blocked_idx on blocks(blocked_id);

-- Conversa direta = canal do tipo 'dm', sem grupo.
alter table channels alter column group_id drop not null;
alter table channels drop constraint if exists channels_kind_check;
alter table channels add constraint channels_kind_check check (kind in ('text', 'voice', 'dm'));
-- dm_key = os dois ids em ordem, separados por ":"; garante uma conversa só por dupla
alter table channels add column if not exists dm_key text unique;

create table if not exists dm_members (
  channel_id  uuid not null references channels(id) on delete cascade,
  user_id     uuid not null references users(id) on delete cascade,
  primary key (channel_id, user_id)
);
create index if not exists dm_members_user_idx on dm_members(user_id);
