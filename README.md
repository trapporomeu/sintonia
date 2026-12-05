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

### Áudio, câmera e tela nas salas de voz (LiveKit)

Sem isso, as salas de voz só mostram quem está nelas. Com isso, as pessoas se ouvem, se veem e compartilham a tela. O plano gratuito do LiveKit Cloud basta para começar.

1. Crie uma conta em https://cloud.livekit.io e um projeto novo (o nome pode ser `sintonia`).
2. No projeto do LiveKit, abra **Settings → Keys** (ou **API Keys**) e crie uma chave. Anote três coisas: a **URL** do projeto (começa com `wss://` e termina em `.livekit.cloud`), a **API Key** e o **API Secret**. O secret só aparece uma vez.
3. Na Vercel, em **Settings → Environment Variables**, crie três variáveis marcando Production, Preview e Development:
   - `LIVEKIT_URL` = a URL `wss://...`
   - `LIVEKIT_API_KEY` = a API Key
   - `LIVEKIT_API_SECRET` = o API Secret (pode marcar como *Sensitive*)
4. Em **Deployments**, faça **⋯ → Redeploy** no último deploy.
5. Para testar: abra o site em dois navegadores (ou no celular), entre com contas diferentes no mesmo grupo e entre na mesma sala de voz. O navegador vai pedir o microfone; aceite.

O secret fica só na Vercel. O servidor usa as três variáveis para gerar uma chave de acesso de 2 horas, válida só para a sala em que a pessoa entrou, e só para quem é membro do grupo.

## Rodar no computador

```
npm run dev
```

Abre em http://localhost:5173. Lê o `.env` se existir; sem ele, modo demonstração.

## Estrutura

- `db/migrations/001_init.sql`: tabelas (pode rodar de novo sem estragar nada)
- `db/migrations/002_amigos_e_conversas.sql`: amigos, bloqueios e conversas diretas (rode `npm run db:migrate` de novo se o banco já existia)
- `db/migrations/003_perfil_e_status.sql`: "Sobre mim", cor do banner e status (Online, Ausente, Não perturbe, Invisível)
- `scripts/migrate.mjs`: aplica as migrações que faltam e registra em `schema_migrations`
- `scripts/check-db.mjs`: testa a conexão e lista as tabelas
- `lib/db.js`: lê a conexão só de `DATABASE_URL` / `POSTGRES_URL`
- `api/health.js`: diz ao site se o banco está ok, faltando ou sem tabelas, e se o LiveKit está configurado
- `api/voice.js` + `lib/livekit.js`: presença nas salas e chave de acesso do LiveKit
- `public/vendor/livekit-client.umd.js`: biblioteca do LiveKit para o navegador (licença Apache 2.0), carregada só quando alguém entra numa sala

## Limites conhecidos

Sem as variáveis do LiveKit, a sala de voz só guarda quem está nela e quem silenciou; não passa áudio nem vídeo. No modo demonstração as outras pessoas são simuladas, então também não há som delas.

Ícones: Puffy Filled, da Icons8 (https://icons8.com).
