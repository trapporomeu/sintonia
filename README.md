# Sintonia

Grupos com canais de texto e salas de voz. Site estático em `public/`, API em `api/` (funções da Vercel) e banco Postgres do Neon.

Sem banco conectado, o app abre em **modo demonstração**: avisa o motivo numa faixa no topo, guarda tudo só no navegador e simula as outras pessoas.

## Banco de dados (Neon pela Vercel)

1. No painel da Vercel, abra o projeto → **Storage** → **Create Database** → **Neon** → crie e conecte ao projeto, marcando Production, Preview e Development.
2. Confira em **Settings → Environment Variables** se apareceram `DATABASE_URL`, `DATABASE_URL_UNPOOLED` e as `PG*` / `POSTGRES_*`.
3. No computador, dentro desta pasta:

```
npm install
npx vercel link
npx vercel env pull .env
npm run db:migrate
npm run db:check
```

4. Faça um novo deploy (as variáveis só valem para deploys feitos depois de criadas).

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
