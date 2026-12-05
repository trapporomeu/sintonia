-- Voz sem servidor extra: os navegadores da sala trocam oferta, resposta e
-- candidatos ICE por esta tabela (pela API da Vercel), em vez de um servidor
-- Socket.IO. Áudio e vídeo continuam indo direto entre os navegadores.

-- Cada entrada numa sala ganha uma sessão (outra aba = outra sessão)
alter table voice_presence add column if not exists session text;
alter table voice_presence add column if not exists streams jsonb not null default '{}'::jsonb;

create table if not exists voice_signals (
  id            bigserial primary key,
  channel_id    uuid not null references channels(id) on delete cascade,
  from_user     uuid not null references users(id) on delete cascade,
  from_session  text not null,
  to_user       uuid not null references users(id) on delete cascade,
  to_session    text not null,
  data          jsonb not null,
  created_at    timestamptz not null default now()
);
create index if not exists voice_signals_to_idx on voice_signals(to_user, to_session);
create index if not exists voice_signals_time_idx on voice_signals(created_at);
