-- Mensagens editadas: guarda quando foi a última edição ("(editada)" na tela).
alter table messages add column if not exists edited_at timestamptz;
