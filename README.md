# Game List - Back-end

API REST do app **Game List** (biblioteca pessoal de jogos).

**Stack:** NestJS 12, TypeScript, bcrypt 6.0.0, Prisma 7.10.0, PostgreSQL (Neon), Swagger.

## Como rodar (passo a passo)

### 1. Pré-requisitos

- Node.js (versão LTS) e Git
- A `DATABASE_URL` do banco, enviada em **mensagem privada**

### 2. Clonar e instalar

```bash
git clone https://github.com/JucyaraFerreira/game-list-backend.git
cd game-list-backend
git checkout main
git pull
npm install
```

### 3. Criar o `.env`

Na raiz do projeto (ao lado do `package.json`):

```bash
cp .env.example .env
```

Abra o `.env` e troque o valor pela string recebida, **inteira**, entre aspas duplas:

```env
DATABASE_URL="COLE_AQUI_A_STRING_RECEBIDA"
AUTH_ALLOWED_ORIGINS=http://localhost:8081,http://127.0.0.1:8081,http://localhost:3000,http://127.0.0.1:3000
AUTH_COOKIE_SAME_SITE=lax
JWT_SECRET=troque-por-uma-string-aleatoria-com-32-ou-mais-caracteres
SUPABASE_URL=https://SEU_PROJETO.supabase.co
SUPABASE_SERVICE_KEY=sua-secret-key-do-supabase
SUPABASE_BUCKET=covers
IGDB_CLIENT_ID=seu-client-id-da-twitch
IGDB_CLIENT_SECRET=seu-client-secret-da-twitch
STEAM_API_KEY=sua-chave-da-steam-obrigatoria-para-vincular-e-sincronizar
PUBLIC_API_URL=https://sua-api.exemplo.com
```

- `STEAM_API_KEY`: obrigatória para vincular e sincronizar a Steam; só é opcional se você apenas importa conquistas da IGDB.
- `PUBLIC_API_URL`: URL pública da API, com `https` e sem barra no final; usada como `return_to` do login da Steam.
- Sem espaços ao redor do `=` e sem vírgula no final.
- O arquivo deve se chamar exatamente `.env` (no Windows, confira que não virou `.env.txt`).
- O `.env` está no `.gitignore`. **Nunca** commitar nem colar a string em chats, prints ou issues.

### 4. Gerar o client do Prisma

A pasta `src/generated` não vai para o Git, então cada pessoa gera a sua:

```bash
npx prisma generate --config prisma7.config.ts
```

### 5. Subir a API

```bash
npm run start:dev
```

Abra o Swagger em http://localhost:3000/api

### Conferências

```bash
npx tsc --noEmit
```

Deve terminar sem nenhuma saída.

> **Atenção:** o projeto usa o **Prisma 7.10.0**. Se o `npx` perguntar para instalar o Prisma 8 (ou o pacote `tsc`), responda **n** e confira se o terminal está na pasta do projeto.

## Banco de dados (Neon)

O banco é **compartilhado**: os dois usam o mesmo projeto no Neon.
As migrations já foram aplicadas e o seed já foi rodado (5 plataformas e 1 usuário
de teste). **Não é preciso rodar `migrate` nem `seed`** para começar.

Tabelas: `User`, `Platform`, `Game` (enum `GameStatus`: WISHLIST, PLAYING, PAUSED, COMPLETED).

### Conta no Neon (para ver as tabelas no painel)

A conta no Neon serve só para **visualizar** o banco. O código conecta usando a
`DATABASE_URL` recebida, **não** uma string gerada pela sua conta.

Sem convite, também dá para ver as tabelas pelo terminal:

```bash
npx prisma studio --config prisma7.config.ts
```

No SQL Editor do Neon, os nomes das tabelas precisam de aspas duplas:

```sql
SELECT * FROM "platforms";
SELECT id, name, email FROM "users";
```

(Evite `SELECT *` em `users` ao compartilhar a tela: a coluna `password` aparece.)

### Cuidados com o banco compartilhado

- A string dá acesso total, inclusive de apagar dados. Não compartilhe com ninguém.
- Os jogos criados nos testes de um aparecem para o outro.
- Antes de alterar o `prisma/schema.prisma` ou rodar migration, combinem: a mudança afeta o banco dos dois. Depois, o outro faz `git pull` e `npx prisma generate --config prisma7.config.ts`.
- Rodar o seed de novo é seguro (usa `upsert`, não duplica).

## Rotas

As rotas de jogos exigem autenticação. O proprietário é identificado pela sessão; não envie `userId` na URL ou no corpo.

| Método | Rota | Acesso | Descrição |
|---|---|---|---|
| POST | `/auth/register` | Público | Cria conta; retorna `202` com a mesma mensagem para contas novas e duplicadas. Não inicia sessão. |
| POST | `/auth/login` | Público | Entra com e-mail ou nome de usuário. Por padrão define cookie HttpOnly; use `X-Auth-Transport: bearer` para receber `accessToken` (JWT) e `refreshToken` no corpo. |
| POST | `/auth/refresh` | Público | Troca o refresh token (cookie ou `refreshToken` no corpo) por um novo par; o anterior é consumido. |
| GET | `/auth/me` | Sessão | Retorna o usuário autenticado e a expiração do access token. |
| POST | `/auth/logout` | Público | Revoga o refresh token apresentado (cookie ou corpo) e limpa os cookies; retorna `204`. |
| GET | `/platforms` | Público | Lista as plataformas disponíveis. |
| GET | `/catalog/games` | Sessão | Busca jogos do catálogo compartilhado (`?search=`, até 50). Com `search`, inclui jogos da IGDB ainda não importados (`id` nulo, com `igdbId`); se a IGDB falhar, devolve só o catálogo local. Use o `id` em `catalogGameId` ao criar um jogo. |
| POST | `/catalog/games/:igdbId/import` | Sessão | Importa um jogo da IGDB (dados e capa) para o catálogo e devolve o jogo com seu `id`. As conquistas vêm da Steam, quando o jogo tem ID da Steam e `STEAM_API_KEY` está definida. Pode ser repetido sem duplicar; `502` se a IGDB falhar. |
| POST | `/steam/link` | Sessão | Inicia o vínculo com a Steam e devolve `{ url }` do login da Steam para abrir no navegador. `503` se `PUBLIC_API_URL` não estiver configurada. |
| GET | `/steam/callback` | Público | Retorno do login da Steam; responde `302` para `gamelist://steam?status=linked` ou `gamelist://steam?status=error&reason=<motivo>`. |
| DELETE | `/steam/link` | Sessão | Desvincula a conta Steam; retorna `204`. |
| GET | `/steam/status` | Sessão | Informa `linked`, `steamId`, `linkedAt` e `syncedAt`. |
| POST | `/steam/sync` | Sessão | Importa a biblioteca da Steam para a do usuário (`imported`, `alreadyInLibrary`); pode ser repetido sem duplicar. `409` com `steam_not_linked` ou `steam_profile_private`; `502`/`503` se a Steam falhar. |
| POST | `/games/:id/steam-sync` | Sessão | Desbloqueia as conquistas do jogo já obtidas na Steam (`total`, `unlocked`, `newlyUnlocked`); nunca bloqueia as marcadas à mão. `409` com `steam_not_linked` ou `steam_profile_private`; `502`/`503` se a Steam falhar. |
| POST | `/games` | Sessão | Adiciona um jogo à biblioteca do usuário; retorna `201`. Com `catalogGameId`, título, desenvolvedora, gênero e capa vêm do catálogo; sem ele, o jogo é privado da conta e `title` é obrigatório. |
| GET | `/games` | Sessão | Lista os jogos da biblioteca do usuário. |
| GET | `/games/:id` | Sessão | Consulta um jogo da própria biblioteca. |
| PATCH | `/games/:id` | Sessão | Atualiza os metadados do jogo. |
| PATCH | `/games/:id/status` | Sessão | Atualiza ou limpa o status do jogo. |
| PATCH | `/games/:id/favorite` | Sessão | Alterna favorito. |
| PATCH | `/games/:id/rating` | Sessão | Atualiza a nota (0 a 5). |
| DELETE | `/games/:id` | Sessão | Remove o jogo da biblioteca; retorna `204`. |
| PUT | `/games/:id/cover` | Sessão | Envia a capa (`multipart/form-data`, campo `file`; JPEG, PNG ou WebP de até 2 MB). Guarda no Supabase Storage e salva a URL pública em `coverUrl`. |
| GET | `/games/:id/achievements` | Sessão | Lista as conquistas do jogo (catálogo, se houver `catalogGameId`, mais as próprias) com `unlocked`. |
| POST | `/games/:id/achievements` | Sessão | Cria uma conquista própria no jogo (`title`, `description`, `xp`), com ou sem catálogo; `409` se o título repetir. |
| GET | `/games/:id/achievements/progress` | Sessão | Retorna `unlocked`, `total`, `percent`, `xp` e `totalXp`. |
| PUT | `/games/:id/achievements/:achievementId` | Sessão | Marca a conquista como desbloqueada (idempotente). |
| DELETE | `/games/:id/achievements/:achievementId` | Sessão | Desmarca a conquista; retorna `204` (idempotente). |

Para sessão por cookie, o cliente deve enviar cookies nas requisições. Clientes nativos usam o `accessToken` com `Authorization: Bearer <token>` e guardam o `refreshToken`. O access token expira em 15 minutos; o refresh token, em 30 dias e só vale uma vez (rotação em `/auth/refresh`).

Respostas comuns: `400` (validação), `401` (sessão ou credenciais inválidas), `403` (origem/CSRF), `404` (jogo ausente ou de outra conta), `409` (jogo duplicado) e `429` (limite de tentativas).

No Swagger em `/api`, faça login e configure a autenticação correspondente antes de chamar as rotas protegidas.

## Docker para testes

O arquivo `compose.test.yml` inicia somente um PostgreSQL local para testes. O banco usa armazenamento temporário em memória (`tmpfs`) e uma porta local aleatória; os dados desaparecem quando o contêiner é removido. Não use a `DATABASE_URL` do Neon neste ambiente.

Consultar o serviço e a porta escolhida:

```powershell
docker compose -f compose.test.yml ps
docker compose -f compose.test.yml port postgres 5432
```

Ao terminar, remova o contêiner e limpe as variáveis da sessão do terminal:

```powershell
docker compose -f compose.test.yml down
Remove-Item Env:AUTH_TEST_POSTGRES_PASSWORD, Env:AUTH_TEST_RUN_ID
```

## Frontend

Repositório do frontend: **[[REPO](https://github.com/Demicouto/GameList)]**
