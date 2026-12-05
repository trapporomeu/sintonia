# Sintonia

Grupos com canais de texto e salas de voz. Site estático em `public/`, API em `api/` (funções da Vercel) e banco Postgres do Neon.

Sem banco conectado, o app abre em **modo demonstração**: avisa o motivo numa faixa no topo, guarda tudo só no navegador e simula as outras pessoas.

## O que você precisa configurar (uma vez)

O código já está pronto. Falta criar o site na Vercel e o banco no Neon. Nada disso pede para mexer no código.

1. **Publicar o site.** Na Vercel, clique em **Add New → Project** e importe o repositório `trapporomeu/sintonia` (se pedir, autorize a Vercel no GitHub). Deixe **Framework Preset** em *Other* e o **Build Command** vazio; a pasta `public` já vem configurada no `vercel.json`. Clique em **Deploy**. O site abre em modo demonstração, com uma faixa explicando que falta o banco.
2. **Criar o banco.** No projeto, abra **Storage → Create Database → Neon (Serverless Postgres)**. Escolha a região de São Paulo (`sa-east-1`) se aparecer, crie e conecte ao projeto marcando **Production, Preview e Development**.
3. **Conferir as variáveis.** Em **Settings → Environment Variables** devem aparecer `DATABASE_URL`, `DATABASE_URL_UNPOOLED` e as `PG*` / `POSTGRES_*`. A Vercel cria todas sozinha; não digite nenhuma à mão.
4. **Criar as tabelas.** No computador, dentro desta pasta:

```
npm install
npx vercel login
npx vercel link
npx vercel env pull .env
npm run db:migrate
npm run db:check
```

   O `vercel link` pergunta qual projeto usar: escolha o `sintonia`. O `db:check` deve listar as tabelas, incluindo `friendships`, `blocks` e `dm_members`. Se um dia aparecer uma migração nova em `db/migrations`, rode `npm run db:migrate` de novo.
5. **Publicar de novo.** Em **Deployments**, abra o último, clique em **⋯ → Redeploy** (as variáveis só valem para deploys feitos depois de criadas). Abra o site: a faixa de demonstração some e você já pode criar sua conta.

O `.env` tem a senha do banco: ele está no `.gitignore` e nunca deve ir para o Git. O `.env.example` mostra só os nomes das chaves.

## Rodar no computador

```
npm run dev
```

Abre em http://localhost:5173. Lê o `.env` se existir; sem ele, modo demonstração.

## Estrutura

- `db/migrations/001_init.sql`: tabelas (pode rodar de novo sem estragar nada)
- `db/migrations/002_amigos_e_conversas.sql`: amigos, bloqueios e conversas diretas (rode `npm run db:migrate` de novo se o banco já existia)
- `scripts/migrate.mjs`: aplica as migrações que faltam e registra em `schema_migrations`
- `scripts/check-db.mjs`: testa a conexão e lista as tabelas
- `lib/db.js`: lê a conexão só de `DATABASE_URL` / `POSTGRES_URL`
- `api/health.js`: diz ao site se o banco está ok, faltando ou sem tabelas

## Limites conhecidos

A sala de voz guarda quem está nela e quem silenciou, mas não transmite áudio nem vídeo entre pessoas. Isso precisa de WebRTC (por exemplo LiveKit).

Ícones: Puffy Filled, da Icons8 (https://icons8.com).
