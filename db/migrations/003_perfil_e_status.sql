-- Perfil (sobre mim, cor do banner) e status escolhido pela pessoa.
-- Aplicar com:  npm run db:migrate
-- Pode rodar mais de uma vez.

alter table users add column if not exists about text not null default ''
  check (char_length(about) <= 190);
alter table users add column if not exists banner smallint
  check (banner between 0 and 7);
-- online | idle (ausente) | dnd (não perturbe) | invisible (aparece offline)
alter table users add column if not exists presence text not null default 'online'
  check (presence in ('online', 'idle', 'dnd', 'invisible'));
