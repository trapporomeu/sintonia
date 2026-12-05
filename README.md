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

### Áudio, câmera e tela nas salas de voz (P2P)

Não precisa configurar nada além do banco. Depois do `npm run db:migrate`, as pessoas na mesma sala se ouvem, se veem e compartilham a tela.

O áudio e o vídeo vão direto de um navegador para o outro (WebRTC), como no Ecoa. Para se acharem, os navegadores trocam umas mensagens curtas ("como me conectar"); elas passam pela própria API da Vercel e ficam guardadas por segundos na tabela `voice_signals` do Neon.

O que isso custa:
- Enquanto alguém está numa sala, o navegador consulta a API a cada 2,5 s (a cada 0,6 s nos primeiros segundos, quando a ligação está se acertando). Uma pessoa por 1 hora numa sala dá umas 1.500 chamadas. O plano grátis da Vercel tem limite mensal de chamadas; para um grupo de amigos sobra, mas vale olhar em **Usage** na Vercel de vez em quando.
- O Neon fica acordado enquanto tem gente numa sala, o que gasta horas de computação do plano grátis.
- Entrar na sala e ver a câmera de alguém leva de 1 a 3 segundos.

Duas coisas para saber:
- A ligação usa só servidores STUN do Google, como o Ecoa. Em algumas redes (empresas, alguns 4G) duas pessoas não conseguem se conectar direto; para isso existe o TURN, que dá para somar pela variável `ICE_SERVERS` na Vercel.
- Em salas grandes (mais de 6 ou 8 pessoas com câmera) cada navegador manda vídeo para todos, e a internet de quem envia pesa.

#### Opcional: sinalização mais rápida (Render)

Se o site crescer, dá para tirar essas consultas da Vercel e do Neon com um servidor pequeno de sinalização (pasta `signal/`, Socket.IO). Com ele, entrar na sala fica instantâneo. Sem ele, tudo continua funcionando.

1. **Gerar o segredo.** No computador, rode:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

   Copie o resultado. Ele vai em dois lugares (Render e Vercel) e em mais nenhum.
2. **Criar o servidor no Render.** Crie uma conta em https://render.com entrando com o GitHub. Clique em **New → Blueprint**, escolha o repositório `trapporomeu/sintonia` e confirme: o arquivo `render.yaml` já diz o que criar (`sintonia-sinalizacao`, pasta `signal`). Quando pedir as variáveis:
   - `SIGNAL_SECRET` = o segredo do passo 1
   - `ALLOWED_ORIGINS` = o endereço do site na Vercel, sem barra no fim, ex.: `https://sintonia.vercel.app`
3. **Pegar o endereço.** Quando o deploy terminar, abra o endereço do serviço (algo como `https://sintonia-sinalizacao.onrender.com`): deve aparecer "Sinalização da Sintonia no ar."
4. **Cadastrar na Vercel** (Production, Preview e Development): `SIGNAL_URL` = o endereço do passo 3 e `SIGNAL_SECRET` = o mesmo segredo (pode marcar como *Sensitive*). Depois, **Deployments → ⋯ → Redeploy**.

O site passa a usar o Render sozinho quando as duas variáveis existem. No plano gratuito do Render, a primeira pessoa a entrar numa sala depois de uns 15 minutos parado pode esperar perto de um minuto.

## Rodar no computador

```
npm run dev
```

Abre em http://localhost:5173. Lê o `.env` se existir; sem ele, modo demonstração.

## Estrutura

- `db/migrations/001_init.sql`: tabelas (pode rodar de novo sem estragar nada)
- `db/migrations/002_amigos_e_conversas.sql`: amigos, bloqueios e conversas diretas (rode `npm run db:migrate` de novo se o banco já existia)
- `db/migrations/003_perfil_e_status.sql`: "Sobre mim", cor do banner e status (Online, Ausente, Não perturbe, Invisível)
- `db/migrations/004_categorias.sql`: categorias de canais (grupos antigos ganham "Canais de texto" e "Canais de voz")
- `db/migrations/005_mensagens_editadas.sql`: marca de mensagem editada
- `db/migrations/006_voz_pelo_banco.sql`: troca de mensagens das salas de voz pelo banco (sem servidor extra)
- `scripts/migrate.mjs`: aplica as migrações que faltam e registra em `schema_migrations`
- `scripts/check-db.mjs`: testa a conexão e lista as tabelas
- `lib/db.js`: lê a conexão só de `DATABASE_URL` / `POSTGRES_URL`
- `api/health.js`: diz ao site se o banco está ok, faltando ou sem tabelas, e se a voz está configurada
- `api/embed.js`: prévia de links (título, descrição e imagem), sem acessar endereços internos
- `api/voice.js`: presença nas salas e a troca de mensagens que conecta os navegadores (pelo Neon, ou chave para o Socket.IO)
- `lib/signal.js`: servidores STUN/TURN e chave do servidor opcional
- `signal/server.mjs`: servidor de sinalização opcional (Socket.IO), publicado à parte no Render (`render.yaml`)
- `public/p2p.js`: ligação P2P entre os navegadores da sala (WebRTC)
- `public/vendor/socket.io.min.js`: cliente do Socket.IO (licença MIT), carregado só quando alguém entra numa sala

## Limites conhecidos

No modo demonstração as outras pessoas são simuladas, então não há som delas.

Ícones: Puffy Filled, da Icons8 (https://icons8.com).
