-- Categorias de canais (como no Ecoa): o dono do grupo cria, renomeia, apaga
-- e arrasta canais e categorias para mudar a ordem.

create table if not exists categories (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid not null references groups(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 32),
  position    integer not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists categories_group_idx on categories(group_id, position);

-- Canal sem categoria aparece no topo da lista
alter table channels add column if not exists category_id uuid references categories(id) on delete set null;

-- Grupos que já existiam ganham as duas categorias de sempre
insert into categories (group_id, name, position)
select g.id, v.name, v.pos
from groups g cross join (values ('Canais de texto', 0), ('Canais de voz', 1)) as v(name, pos)
where not exists (select 1 from categories k where k.group_id = g.id);

update channels c set category_id = k.id
from categories k
where k.group_id = c.group_id and c.category_id is null and c.kind in ('text', 'voice')
  and k.name = case c.kind when 'text' then 'Canais de texto' else 'Canais de voz' end;
