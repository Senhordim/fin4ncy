# 05 — Arquitetura de Infraestrutura e Deploy no Fly.io (`fin4ncy`)

Este documento define a arquitetura completa de infraestrutura, rede privada, persistência, filas, observabilidade, CI/CD e custos do **fin4ncy** na plataforma **Fly.io**. Todas as decisões respeitam rigorosamente os contratos e invariantes definidos em [00-overview.md](./00-overview.md), [01-domain-and-data.md](./01-domain-and-data.md), [02-rest-api.md](./02-rest-api.md), [03-ai-first-architecture.md](./03-ai-first-architecture.md) e [04-mobile-first-ui.md](./04-mobile-first-ui.md).

---

## 1. Topologia no Fly.io, Rede Privada e Ambientes

### 1.1 Região Primária e Princípios de Hospedagem

- **Região primária:** **`gru` (São Paulo, Brasil)** para todas as Machines de aplicação, workers, PostgreSQL e Redis.
  - **Latência Mobile (4G/5G no Brasil):** reduz o RTT entre o PWA mobile e a API REST/SSE para ~15–40 ms (crítico para Quick-Add IA < 1,2s e Optimistic UI).
  - **Conformidade LGPD:** mantém dados financeiros pessoais, ledger, embeddings (`pgvector`) e recibos em território brasileiro.
- **Rede Privada (`6PN` / `.internal`):** toda comunicação interna entre `fin4ncy-api`, `fin4ncy-worker`, `fin4ncy-db` e `fin4ncy-redis` trafega exclusivamente na rede privada IPv6 criptografada com WireGuard do Fly.io (`*.internal`), **sem exposição pública** de portas de banco de dados ou Redis.
- **Isolamento de Cookies Same-Site:** o frontend (`app.fin4ncy.app`) e a API (`api.fin4ncy.app`) compartilham o mesmo eTLD+1 (`fin4ncy.app`), garantindo que o Refresh Token em cookie `HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth` (definido em [02-rest-api.md](./02-rest-api.md)) funcione nativamente em iOS Safari e Android Chrome sem necessidade de `SameSite=None`.

### 1.2 Diagrama de Topologia (Produção — Região `gru`)

```mermaid
flowchart TB
    User["Usuário Mobile PWA / Desktop\n(HTTPS / TLS 1.3)"]

    subgraph Edge["Fly Proxy (Anycast Edge + TLS Automático)"]
        ProxyWeb["app.fin4ncy.app\n(Force HTTPS, HTTP/2)"]
        ProxyAPI["api.fin4ncy.app\n(Force HTTPS, SSE Streaming)"]
    end

    subgraph FlyPriv["Fly.io Private Network (6PN / WireGuard — Região gru)"]
        subgraph WebApp["App: fin4ncy-web"]
            WebM["SvelteKit (@sveltejs/adapter-node)\nNode 22 | min_machines_running = 1"]
        end

        subgraph ApiApp["App: fin4ncy-api (Process Groups)"]
            ApiM["Process: api\nHono / Node 22 + Drizzle\n/api/v1 + SSE + /health/*"]
            WorkerM["Process: worker (sem HTTP público)\nBullMQ Workers + Crons Proativos\nSempre ativo (auto_stop = off)"]
            RelM["Ephemeral Release Machine\nDrizzle Migrations (release_command)"]
        end

        subgraph DataLayer["Persistência & Filas (.internal — Zero IP Público)"]
            PG[("Fly Managed Postgres\nPostgreSQL 16 + pgvector 0.8+ + pg_trgm\nPgBouncer + HA + PITR")]
            Redis[("App: fin4ncy-redis\nRedis 7 + Fly Volume (AOF)\nnoeviction | BullMQ + Rate Limit + Cache")]
        end
    end

    subgraph StorageExt["Storage & Provedores Externos (Egress HTTPS)"]
        Tigris[("Tigris Object Storage (S3)\nBucket Privado + SSE-S3\nLifecycle TTL 24h–7d (LGPD)")]
        AI["Provedores de IA (PII Redacted)\nLLM Fast/Balanced/Reasoning + STT + Embeddings"]
        Obs["Observabilidade\nSentry + Log Shipper + Fly Metrics"]
    end

    User -->|"PWA Shell / Assets"| ProxyWeb
    User -->|"REST /api/v1 + SSE Copiloto"| ProxyAPI

    ProxyWeb --> WebM
    ProxyAPI --> ApiM

    ApiM -->|"6PN .internal (PgBouncer)"| PG
    ApiM -->|"6PN .internal (TCP 6379)"| Redis
    ApiM -->|"Presigned URL / S3 SDK"| Tigris
    ApiM -->|"HTTPS (Model Routing)"| AI

    WorkerM -->|"6PN .internal (BullMQ)"| Redis
    WorkerM -->|"6PN .internal (SQL/pgvector)"| PG
    WorkerM -->|"Lê/Remove Recibos & Extratos"| Tigris
    WorkerM -->|"Vision OCR / Embeddings / Narrativas"| AI

    RelM -.->|"Migrations pré-rollout"| PG
    ApiM -.-> Obs
    WorkerM -.-> Obs
```

### 1.3 Estratégia de Ambientes (`staging` vs. `production`)

Os ambientes são isolados por **apps separados** (ou organizações Fly distintas para isolamento total de faturamento e rede `6PN`), com arquivos de configuração dedicados (`fly.staging.toml` e `fly.toml`):

| Dimensão | `staging` | `production` |
| :--- | :--- | :--- |
| **Nomenclatura de Apps** | `fin4ncy-web-stg`, `fin4ncy-api-stg`, `fin4ncy-redis-stg`, `fin4ncy-db-stg` | `fin4ncy-web`, `fin4ncy-api`, `fin4ncy-redis`, `fin4ncy-db` |
| **Domínios** | `stg.fin4ncy.app` / `api-stg.fin4ncy.app` | `app.fin4ncy.app` / `api.fin4ncy.app` |
| **Região Primária** | `gru` | `gru` |
| **Auto-Stop (`web` e `api`)** | `auto_stop_machines = "stop"`, `min_machines_running = 0` (economia máxima) | `auto_stop_machines = "stop"`, `min_machines_running = 1` (zero cold start) |
| **Worker (`BullMQ`)** | 1 Machine `shared-cpu-1x` (256 MB) sempre ativa ou ligada sob demanda | 1–2 Machines `shared-cpu-1x` (512 MB), **sempre ativas** (`auto_stop` desabilitado) |
| **Quantidade Padrão de Machines** | **1 Machine** (destruir a 2ª criada por padrão pelo `fly deploy` para economizar) | **2 Machines** para `api` (HA + rolling deploy) e 1–2 para `web` |
| **PostgreSQL** | Instância single-node compacta (`gru`) | Fly Managed Postgres HA (Primary + Standby em `gru`, PITR ativo) |
| **Secrets & Chaves IA** | Chaves de sandbox/quota reduzida; `ENV_PASS` e `FLY_API_TOKEN` exclusivos | Chaves ZDR comerciais; secrets rotacionados e aprovação manual no GitHub |

> **Gotcha operacional do Fly.io:** mesmo com `min_machines_running = 0`, o primeiro `fly deploy` cria **2 Machines** por padrão para HA. Em `staging`, remova a segunda Machine (`fly machine stop <id> && fly machine destroy <id> --force`) para evitar custo dobrado de standby.

---

## 2. Serviços e Processos

### 2.1 Frontend (`fin4ncy-web`)

- **Runtime e Adapter:** SvelteKit compilado com **`@sveltejs/adapter-node`** rodando em Node.js 22 LTS (`HOST="::"`, `PORT="3000"`).
  - As rotas públicas/auth aproveitam SSR/prerender leve; o shell autenticado `(app)/` opera em modo SPA (`ssr = false`), conforme [04-mobile-first-ui.md](./04-mobile-first-ui.md).
- **Headers PWA e Cache HTTP:** configurados no `hooks.server.ts` (ou middleware Node) para garantir atualizações instantâneas do Service Worker sem quebrar o cache agressivo de assets imutáveis:
  - `/_app/immutable/*`: `Cache-Control: public, max-age=31536000, immutable`
  - `/service-worker.js` e `/manifest.webmanifest`: `Cache-Control: no-cache, no-store, must-revalidate`
  - Headers de segurança: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (liberando `microphone=(self)` e `camera=(self)` apenas para a própria origem do Quick-Add multimodal).
- **Disponibilidade (`auto_stop_machines`):**
  - Em **produção**: `min_machines_running = 1` + `auto_stop_machines = "stop"` + `auto_start_machines = true` (absorve picos escalando horizontalmente e retorna a 1 Machine quente, evitando cold start de 3–8s no mobile).
  - Em **staging**: `min_machines_running = 0`.
- **Domínio Customizado, DNS (Cloudflare) e TLS Automático:**
  - Certificados Let's Encrypt gerenciados automaticamente pelo Fly Proxy (`flyctl certs create app.fin4ncy.app -a fin4ncy-web`) com `force_https = true`.
  - **Atenção ao usar Cloudflare DNS:** os registros `A`/`AAAA` (ou `CNAME`) apontando para o Fly.io **devem ficar sem proxy (`proxied = false` / nuvem cinza)** para permitir terminação TLS direta no Fly Proxy e evitar buffering em SSE na API; configure também o CNAME `_acme-challenge` fornecido por `flyctl certs setup`.

### 2.2 API REST (`fin4ncy-api` — Processo `api`)

- **Runtime:** Node.js 22 LTS com Hono (`@hono/node-server` + `@hono/zod-openapi`) e Drizzle ORM (`node-postgres`). Escuta em `HOST="::"` e `PORT="8080"` para compatibilidade nativa com IPv6/6PN do Fly.io.
- **SSE Streaming do Copiloto no Fly Proxy (`POST /api/v1/ai/conversations/{id}/messages`):**
  - O Fly Proxy suporta streaming HTTP/1.1 e HTTP/2 sem buffering quando a resposta inclui os headers já definidos em [02-rest-api.md](./02-rest-api.md):
    - `Content-Type: text/event-stream; charset=utf-8`
    - `Cache-Control: no-cache, no-transform` (o `no-transform` impede que proxies intermediários tentem comprimir/bufferizar chunks)
    - `Connection: keep-alive`
    - `X-Accel-Buffering: no`
  - **Prevenção de Idle Timeout do Fly Proxy (~60s) e NAT de operadoras móveis:** embora o Agent Loop tenha timeout global de 25s, chamadas a tools SQL + raciocínio em Tier 3 podem gerar pausas de vários segundos antes do primeiro token. O handler `streamSSE` do Hono **deve enviar comentários de heartbeat (`: keep-alive\n\n`) a cada 10–12 segundos** enquanto aguarda o LLM/tools.
  - **Graceful Shutdown:** `kill_signal = "SIGTERM"` e `kill_timeout = 30` no `fly.toml`. Ao receber `SIGTERM` durante um rolling deploy, o servidor para de aceitar novas conexões e aguarda streams SSE em andamento encerrarem (até o limite de 25–30s).
- **Health Checks:**
  - `GET /health/live`: verificação leve de processo ativo (HTTP `200`, sem I/O externo), usada para liveness básica.
  - `GET /health/ready`: executa `SELECT 1` no PostgreSQL (timeout 2s) e `PING` no Redis (timeout 1s). Configurado em `[[http_service.checks]]` no `fly.toml` para que o Fly Proxy só roteie tráfego para Machines realmente prontas e remova instâncias degradadas do balanceamento.
- **Migrations Drizzle (`release_command`):**
  - Configurado em `[deploy] release_command = "node dist/infra/db/migrate.js"` no `fly.toml`.
  - O Fly executa essa Machine efêmera **antes** de iniciar o rolling deploy das novas versões de `api` e `worker`. Se a migration falhar, o deploy é abortado automaticamente com zero impacto nas Machines em produção.
  - **Regra obrigatória:** todas as migrations devem seguir o padrão *expand-and-contract* (compatíveis com a versão anterior da API que ainda estará rodando durante o rolling deploy).

### 2.3 Workers Assíncronos (`fin4ncy-api` — Processo `worker`)

Os workers BullMQ consomem as **5 filas canônicas** de [02-rest-api.md](./02-rest-api.md):
1. `receipt-ocr` (timeout 30s, 3 retries, DLQ — QR Code NFC-e + Vision LLM)
2. `statement-import` (timeout 120s, 3 retries — OFX/CSV/PDF + reconciliação)
3. `ai-embeddings` (timeout 15s, 5 retries — upsert em `pgvector`)
4. `ai-insights` (timeout 60s, 3 retries — recorrências, anomalias, pacing e crons semanais/mensais)
5. `rule-retroactive` (timeout 60s, 2 retries — aplicação em lote)
*(Além do job agendado de limpeza LGPD para hard-delete de registros com `deleted_at > 30 dias` e remoção de objetos órfãos no Tigris.)*

- **Decisão de Empacotamento — Process Groups no mesmo App (`fin4ncy-api`):**
  - Usar `[processes]` (`api` e `worker`) no mesmo `fly.toml` do backend compartilha a mesma imagem Docker, os mesmos `fly secrets`, a mesma `release_command` de migrations e garante versionamento atômico entre produtores (API) e consumidores (Workers) de payloads BullMQ.
  - Quando a carga de OCR/importação exigir ciclo de deploy totalmente independente, o processo `worker` pode ser promovido a um app separado (`fin4ncy-worker`) sem alterar código.
- **Proteção contra Auto-Stop (Crítico para BullMQ e Crons):**
  - No Fly.io, o `auto_stop_machines` atua apenas sobre Machines vinculadas a `[http_service]` / `[[services]]`. Ao vincular `[http_service]` exclusivamente a `processes = ["api"]`, o grupo `worker` **não possui serviço HTTP público e nunca é parado por inatividade** (comportamento equivalente a `auto_stop_machines = "off"`).
  - Isso garante que jobs enfileirados em background, retries com backoff exponencial e **Job Schedulers / Crons do BullMQ** (resumo semanal segunda 08h, mensal dia 1º, detecção noturna de anomalias) executem pontualmente 24/7.
  - **Graceful Shutdown do Worker:** ao receber `SIGTERM`, o worker chama `worker.close()` (BullMQ pausa o consumo de novos jobs e conclui os ativos dentro de `kill_timeout = 30`, ou até `120s` se houver `statement-import` longo em execução).

---

## 3. Dados, Cache e Object Storage no Ecossistema Fly.io

### 3.1 PostgreSQL 16 + `pgvector` + `pg_trgm`

| Opção Avaliada | Prós | Contras / Riscos | Veredito |
| :--- | :--- | :--- | :--- |
| **Fly Managed Postgres (MPG)** *(Recomendada — Produção)* | Gerenciado pela Fly (HA Primary + Standby, backups automáticos + PITR, PgBouncer nativo, failover automático, suporte a `pgvector` e `pg_trgm`, tráfego privado `6PN` em `gru`). | Custo base inicial (~$38/mês no plano Basic) maior que PG não-gerenciado. | **Escolha principal para Produção.** Dados financeiros exigem PITR e HA gerenciados. |
| **Fly Unmanaged Postgres (`fly pg`)** | Baixíssimo custo (~$3–$7/mês em Machine pequena + Volume) e controle total da imagem Docker (ex.: `pgvector/pgvector:pg16` garantindo `pgvector 0.8+`). | Sem PITR nativo, upgrades manuais, risco operacional elevado em produção financeira. | **Uso aceito apenas em `staging` / MVP pré-lançamento** (com backup diário `pg_dump` para Tigris). |
| **Externo Gerenciado (Supabase / Neon em `sa-east-1`)** | `pgvector 0.8+` garantido, tier gratuito/baixo para MVP inicial. | Tráfego sai da rede `6PN` (latência extra + necessidade de TLS público + gestão de secrets externa). | **Alternativa válida apenas se `pgvector 0.8+` (`hnsw.iterative_scan`) não estiver disponível na imagem do MPG.** |

**Detalhes Técnicos Críticos de Banco no Fly.io:**
1. **Extensões:** habilitar `CREATE EXTENSION IF NOT EXISTS vector;` e `CREATE EXTENSION IF NOT EXISTS pg_trgm;` na primeira migration Drizzle. Verificar versão `pgvector >= 0.8.0` para uso de `SET LOCAL hnsw.iterative_scan = strict_order;` nas buscas filtradas por `user_id` ([01-domain-and-data.md](./01-domain-and-data.md)).
2. **Connection Pooling (PgBouncer), `FORCE ROW LEVEL SECURITY` e Separação de Roles (`DATABASE_MIGRATION_URL` vs. `DATABASE_URL`):**
   - Em modo **Transaction Pooling** (padrão do PgBouncer no MPG), **nunca** usar `SET app.current_user_id = ...` a nível de sessão (vazaria contexto entre requisições de usuários diferentes na mesma conexão do pool).
   - **Regra obrigatória no Drizzle:** toda operação com RLS deve executar dentro de uma transação SQL usando **`SET LOCAL app.current_user_id = '<uuid>'`** (ou `set_config('app.current_user_id', $1, true)`), com escopo restrito à transação atual.
   - **Separação de Roles (Owner/Migrator vs. App Runtime):** todas as tabelas multi-tenant aplicam `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` (migration `0002_rls_force_and_app_role.sql`). A API/Worker em runtime deve conectar com **`DATABASE_URL`** apontando para o role dedicado **`fin4ncy_app`** (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`), garantindo que nenhuma query escape do RLS. As migrations Drizzle (`release_command` / `pnpm db:migrate`) usam **`DATABASE_MIGRATION_URL`** (role owner/migrator com permissão de DDL).
   - **Provisionamento manual em PostgreSQL gerenciado (quando o migrator não tem `CREATEROLE`):** no Fly Managed Postgres ou provedores onde o usuário de migration não pode executar `CREATE ROLE`, crie o role `fin4ncy_app` previamente conectado como superuser/admin (via `flyctl proxy 5433:5432 -a fin4ncy-db`) antes do primeiro deploy:
     ```sql
     CREATE ROLE fin4ncy_app
       LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS
       PASSWORD '<senha-forte-gerada>';

     GRANT USAGE ON SCHEMA public TO fin4ncy_app;
     GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fin4ncy_app;
     GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fin4ncy_app;
     ALTER DEFAULT PRIVILEGES IN SCHEMA public
       GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fin4ncy_app;
     ALTER DEFAULT PRIVILEGES IN SCHEMA public
       GRANT USAGE, SELECT ON SEQUENCES TO fin4ncy_app;
     ```
3. **SSL na Rede Interna (`6PN`):**
   - No **Unmanaged Fly Postgres**, `fly pg attach` gera `DATABASE_URL` com `sslmode=disable` (o tráfego já é criptografado via WireGuard na rede `6PN`). Nesses ambientes, configurar `DATABASE_SSL = "false"` no `fly.toml` para evitar falha de handshake no `node-postgres`.
   - No **Fly Managed Postgres**, seguir a string de conexão TLS fornecida pela plataforma (`sslmode=verify-full` ou `require`).
4. **Acesso Administrativo Seguro:** nunca expor a porta `5432` publicamente. Para inspeção local ou backups pontuais, usar sempre túnel autenticado:
   ```bash
   flyctl proxy 5433:5432 -a fin4ncy-db
   ```

### 3.2 Redis 7 (BullMQ + Rate Limiting + Idempotência + Cache)

O Redis do `fin4ncy` acumula 4 papéis críticos: filas **BullMQ**, *sliding window* de **Rate Limiting**, cache de **`Idempotency-Key`** (24h) e **cache de categorização por usuário** (30d).

#### Por que NÃO usar Upstash for Redis para BullMQ?

Embora o Upstash seja integrado ao Fly.io (`fly redis create`), ele apresenta **limitações estruturais severas com BullMQ**:
1. **Política de Eviction (`maxmemory-policy`):** o BullMQ exige estritamente **`noeviction`**. Se o Redis despejar chaves de estado de fila ou locks sob pressão de memória, jobs ficam corrompidos ou presos permanentemente em `active`. Planos compartilhados do Upstash podem impor limites de memória ou eviction inadequados.
2. **Explosão de Comandos / Custos:** o BullMQ executa Lua scripts complexos, polling de `stalled-check` e comandos bloqueantes (`BZPOPMIN`) continuamente — mesmo com **zero usuários ativos**, 5 filas + schedulers geram milhões de comandos/mês, causando surpresas de faturamento no modelo *pay-per-request* do Upstash.
3. **Latência e Conexões Persistentes:** Workers BullMQ mantêm múltiplas conexões TCP persistentes; proxies HTTP/TLS serverless do Upstash adicionam overhead de latência e desconexões intermitentes em comandos bloqueantes longos.

#### Escolha Arquitetural: Redis 7 Dedicado em Machine Fly.io com Volume Persistente (`fin4ncy-redis`)

- **Topologia:** app interno dedicado `fin4ncy-redis` na região `gru`, **sem IP público** (acessível apenas via `fin4ncy-redis.internal:6379` na rede `6PN`).
- **Configuração Segura para BullMQ:**
  - Imagem oficial `redis:7-alpine`.
  - **`--maxmemory-policy noeviction`** (obrigatório para integridade das filas BullMQ).
  - **`--appendonly yes --appendfsync everysec`** montado em um **Fly Volume** (`/data`, 1–3 GB inicialmente) para não perder jobs de `receipt-ocr` ou `statement-import` em reinícios de Machine.
  - Autenticação obrigatória via `--requirepass $REDIS_PASSWORD` (armazenado em `fly secrets`).
  - `auto_stop_machines` desabilitado (sem bloco `[http_service]`), custo fixo e previsível (~$3–$6/mês em `shared-cpu-1x` com 256–512 MB RAM).
- **Separação de Chaves (Namespace) e Evolução:** usar prefixos distintos (`bull:*`, `rl:*`, `idem:*`, `catcache:*`) e TTL obrigatório em chaves de rate limit/cache para evitar exaustão de RAM sob `noeviction`. Em escala maior, mover apenas `catcache:*`/`rl:*` para uma segunda instância Redis (com `allkeys-lru`), mantendo `fin4ncy-redis` exclusivo para BullMQ.

### 3.3 Object Storage — Tigris (Recibos, Áudios e Extratos + LGPD)

O **Tigris** é o object storage S3-compatible nativo do ecossistema Fly.io, provisionado via `flyctl storage create` (que injeta automaticamente `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION` e `BUCKET_NAME` como secrets do app).

- **Segurança e Privacidade:**
  - Bucket estritamente **privado** (`--public=false`).
  - Criptografia em trânsito (TLS 1.3) e em repouso (SSE-S3 / AES-256).
  - Isolamento lógico por prefixo de usuário e tipo: `users/{user_id}/receipts/{import_id}.webp`, `users/{user_id}/statements/{import_id}.{ext}`.
  - Acesso do frontend (quando o usuário visualiza um comprovante salvo) exclusivamente via **Presigned URLs de curta duração (TTL 5 minutos)** geradas pela API após validar posse do `user_id` ([02-rest-api.md](./02-rest-api.md)).
  - **Fluxo de Upload:** no MVP, uploads multipart (`<= 10 MB`, validados por *magic bytes*) passam por `POST /api/v1/imports` e `POST /api/v1/imports/receipts` que validam, fazem stream direto para o Tigris via `@aws-sdk/client-s3` e enfileiram o job BullMQ (mantendo o contrato OpenAPI 3.1 intacto).
- **Lifecycle Policy e LGPD:**
  - **Expiração automática (S3 Lifecycle Rule):** objetos sob prefixos temporários (`tmp/receipts/`, `tmp/audio/`, `tmp/statements/`) recebem regra de expiração automática de **7 dias** (ou **24h** para áudios e extratos já processados), atendendo à retenção mínima definida em [03-ai-first-architecture.md](./03-ai-first-architecture.md).
  - **Exclusão imediata:** `DELETE /api/v1/imports/{import_id}` e o fluxo LGPD de exclusão de conta (`DELETE /users/me`) disparam remoção explícita via `DeleteObjectCommand` / `DeleteObjectsCommand` no Tigris.

---

## 4. Arquivos de Configuração Base, Secrets e Observabilidade

### 4.1 `fly.toml` — Backend (`apps/api/fly.toml`: Process Groups `api` + `worker`)

```toml
app = "fin4ncy-api"
primary_region = "gru"
kill_signal = "SIGTERM"
kill_timeout = 30

[build]
  dockerfile = "Dockerfile"

[deploy]
  release_command = "node dist/infra/db/migrate.js"
  strategy = "rolling"

[env]
  NODE_ENV = "production"
  HOST = "::"
  PORT = "8080"
  LOG_LEVEL = "info"
  REDIS_HOST = "fin4ncy-redis.internal"
  REDIS_PORT = "6379"
  AI_PROVIDER = "deepseek"
  AI_FAST_MODEL = "DeepSeek-V4.1-Flash-1017"
  AI_BALANCED_MODEL = "DeepSeek-V4.1-Flash-1017"
  DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1"
  # Set DATABASE_SSL = "false" only when using Unmanaged Fly PG over 6PN
  DATABASE_SSL = "true"

[processes]
  api = "node dist/server.js"
  worker = "node dist/infra/queue/worker.js"

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 1
  processes = ["api"]

  [http_service.concurrency]
    type = "requests"
    hard_limit = 200
    soft_limit = 160

  [[http_service.checks]]
    grace_period = "15s"
    interval = "15s"
    method = "GET"
    timeout = "5s"
    path = "/health/ready"

[metrics]
  port = 9091
  path = "/metrics"
  processes = ["api", "worker"]

[[vm]]
  size = "shared-cpu-1x"
  memory = "512mb"
  processes = ["api"]

[[vm]]
  size = "shared-cpu-1x"
  memory = "512mb"
  processes = ["worker"]
```

### 4.2 `fly.toml` — Frontend (`apps/web/fly.toml`: SvelteKit PWA)

```toml
app = "fin4ncy-web"
primary_region = "gru"
kill_signal = "SIGTERM"
kill_timeout = 10

[build]
  dockerfile = "Dockerfile"
  [build.args]
    VITE_API_BASE_URL = "https://api.fin4ncy.app/api/v1"

[env]
  NODE_ENV = "production"
  HOST = "::"
  PORT = "3000"
  ORIGIN = "https://app.fin4ncy.app"

[http_service]
  internal_port = 3000
  force_https = true
  auto_stop_machines = "stop"
  auto_start_machines = true
  min_machines_running = 1

  [http_service.concurrency]
    type = "requests"
    hard_limit = 250
    soft_limit = 200

  [[http_service.checks]]
    grace_period = "10s"
    interval = "30s"
    method = "GET"
    timeout = "5s"
    path = "/health"

[[vm]]
  size = "shared-cpu-1x"
  memory = "256mb"
```

### 4.3 `fly.toml` — Redis Dedicado (`infra/redis/fly.toml`)

```toml
app = "fin4ncy-redis"
primary_region = "gru"

[build]
  image = "redis:7-alpine"

[processes]
  app = "sh -c 'exec redis-server --dir /data --appendonly yes --appendfsync everysec --maxmemory 200mb --maxmemory-policy noeviction --requirepass \"$REDIS_PASSWORD\" --bind :: 0.0.0.0'"

[[mounts]]
  source = "fin4ncy_redis_data"
  destination = "/data"
  initial_size = "1gb"

[[vm]]
  size = "shared-cpu-1x"
  memory = "256mb"
```

### 4.4 Dockerfile Multi-Stage Enxuto (Node 22 + `pnpm` — Exemplo `apps/api/Dockerfile`)

```dockerfile
# syntax=docker/dockerfile:1.7
FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9 --activate

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY tsconfig.json ./
COPY src ./src
COPY drizzle ./drizzle
RUN pnpm build && pnpm prune --prod

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app

COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/dist ./dist
COPY --from=build --chown=app:app /app/drizzle ./drizzle
COPY --from=build --chown=app:app /app/package.json ./package.json

USER app
EXPOSE 8080
CMD ["node", "dist/server.js"]
```

*(O Dockerfile de `apps/web` segue o mesmo padrão multi-stage de 3 estágios, executando `pnpm build` do SvelteKit com `@sveltejs/adapter-node` e copiando apenas `build/`, `node_modules` de produção e `package.json` para o runtime não-root.)*

### 4.5 Gerenciamento de Secrets (`fly secrets`)

- **Nunca** commitar `.env` em texto claro nem embutir secrets em `Dockerfile` ou `[env]` do `fly.toml`.
- Secrets são gerenciados exclusivamente via `flyctl secrets set` (armazenados criptografados no cofre do Fly.io e injetados em runtime):

```bash
# Exemplo de provisionamento de secrets na API/Worker
flyctl secrets set -a fin4ncy-api \
  DATABASE_URL="postgres://fin4ncy_app:<senha-app>@fin4ncy-db.internal:5432/fin4ncy" \
  DATABASE_MIGRATION_URL="postgres://fin4ncy_migrator:<senha-owner>@fin4ncy-db.internal:5432/fin4ncy" \
  REDIS_PASSWORD="<strong-random-32-bytes>" \
  JWT_PRIVATE_KEY_PEM="$(cat jwt_ed25519_private.pem)" \
  JWT_PUBLIC_KEY_PEM="$(cat jwt_ed25519_public.pem)" \
  DEEPSEEK_API_KEY="..." \
  OPENAI_API_KEY="..." \
  SENTRY_DSN="..." \
  CORS_ALLOWED_ORIGINS="https://app.fin4ncy.app"
```

*(As variáveis do Tigris — `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `BUCKET_NAME` — são injetadas automaticamente ao anexar o bucket com `flyctl storage attach`.)*

- **Rotação e Backup de Configuração:** quando for necessário versionar templates de variáveis entre ambientes, utilizar arquivos criptografados (`openssl enc -aes-256-cbc -pbkdf2 -salt`) ou um cofre externo (1Password / Doppler), nunca `.env` puro.

### 4.6 Observabilidade (Logs, Métricas, Traces e Erros)

| Pilar | Stack no Fly.io | Detalhes de Implementação no `fin4ncy` |
| :--- | :--- | :--- |
| **Logs Estruturados** | **Pino (JSON em `stdout`)** + `flyctl logs` + **Fly Log Shipper** (Vector -> Axiom / Better Stack / Grafana Cloud) | Redação obrigatória de PII no Pino (`authorization`, `cookie`, tokens, CPF/CNPJ, cartão). Retenção pesquisável fora do buffer efêmero do `fly logs`. |
| **Métricas & Alertas** | **Fly Metrics (Prometheus + Fly Managed Grafana)** via bloco `[metrics]` | Expõe métricas customizadas em `:9091/metrics`: latência HTTP p95 por rota, profundidade/atraso das 5 filas BullMQ, taxa de acerto por camada de categorização (L1/L2/L3), uso de tokens/custo estimado de IA e conexões PG/Redis. Alertas para DLQ > 0, RAM > 85% ou 5xx > 1%. |
| **Error Tracking** | **Sentry** (`@sentry/node` + `@sentry/sveltekit`) | Captura exceções não tratadas na API, falhas definitivas de jobs BullMQ (DLQ) e erros de runtime/PWA no Svelte 5, com scrubbing de payloads financeiros. |
| **Distributed Tracing** | **OpenTelemetry (OTLP)** | Propaga `trace_id` da requisição HTTP (retornado nos erros RFC 7807) até os jobs BullMQ, queries Drizzle e chamadas ao AI Provider Adapter. |

---

## 5. CI/CD (GitHub Actions), Zero-Downtime Deploy e Estimativa de Custos

### 5.1 Pipeline de Deploy (GitHub Actions)

- **Autenticação Segura:** utilizar **Deploy Tokens escopados por app/organização** (`flyctl tokens create deploy -a fin4ncy-api -x 8760h`) armazenados em **GitHub Environments** (`staging` e `production`) com **proteção de aprovação manual** para `production` — evitando tokens pessoais globais (`fly auth token`).
- **Portões de Qualidade (Gates):**
  1. `typecheck` + `lint` + testes unitários/integração (incluindo verificação de contrato OpenAPI 3.1).
  2. **Suite de Evals IA** ([03-ai-first-architecture.md](./03-ai-first-architecture.md)) disparada sempre que houver alteração em prompts, JSON Schemas ou thresholds.
  3. Deploy automático em `staging` no merge para `main` + smoke test em `GET /health/ready`.
  4. Promoção para `production` (manual ou via tag `v*`) usando `--remote-only` (build nos builders remotos do Fly.io).

```yaml
# .github/workflows/deploy-api.yml
name: Deploy fin4ncy-api (Fly.io)

on:
  push:
    branches: [main]
    paths: ["apps/api/**", "packages/**"]
  workflow_dispatch:

concurrency:
  group: deploy-api-${{ github.ref }}
  cancel-in-progress: false

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: 9
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @fin4ncy/api typecheck
      - run: pnpm --filter @fin4ncy/api test

  deploy-staging:
    needs: verify
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - uses: actions/checkout@v4
      - uses: superfly/flyctl-actions/setup-flyctl@master
      - name: Deploy API + Worker to Staging
        run: flyctl deploy --config apps/api/fly.staging.toml --remote-only --wait-timeout 300
        env:
          FLY_API_TOKEN: ${{ secrets.FLY_API_TOKEN_STAGING }}
      - name: Smoke Test (/health/ready)
        run: curl -fsS --retry 5 --retry-delay 5 https://api-stg.fin4ncy.app/health/ready

  deploy-production:
    needs: deploy-staging
    runs-on: ubuntu-latest
    environment: production # Requer aprovação manual no GitHub
    steps:
      - uses: actions/checkout@v4
      - uses: superfly/flyctl-actions/setup-flyctl@master
      - name: Deploy API + Worker to Production
        run: flyctl deploy --config apps/api/fly.toml --remote-only --wait-timeout 300
        env:
          FLY_API_TOKEN: ${{ secrets.FLY_API_TOKEN_PROD }}
      - name: Smoke Test (/health/ready)
        run: curl -fsS --retry 5 --retry-delay 5 https://api.fin4ncy.app/health/ready
```

### 5.2 Zero-Downtime Rolling Deploy e Rollback

1. **Sequência Zero-Downtime:**
   - Fly.io constrói a nova imagem -> executa `release_command` (`migrate.js`) em Machine efêmera -> se falhar, aborta sem tocar na produção -> se passar, substitui as Machines de `api` uma a uma (`strategy = "rolling"`), aguardando `GET /health/ready` retornar `200 OK` antes de drenar (`SIGTERM`) a Machine antiga -> em seguida atualiza as Machines de `worker` com drenagem limpa do BullMQ.
2. **Procedimento de Rollback:**
   ```bash
   # Listar releases recentes
   flyctl releases -a fin4ncy-api

   # Rollback imediato para a versão anterior (ou versão específica)
   flyctl releases rollback -a fin4ncy-api
   ```
   - **Nota sobre Migrations em Rollback:** como todas as migrations seguem *expand-and-contract* (mudanças destrutivas como `DROP COLUMN` só entram em release posterior), o rollback de código para a versão `N-1` continua 100% compatível com o schema migrado, evitando `down` migrations arriscadas em produção.

### 5.3 Estimativa Realista de Custos Mensais no Fly.io

Valores aproximados em **USD/mês** com base na tabela pública do Fly.io (região `gru` tem pequeno acréscimo de egress em relação a `iad`, mas compute base é uniforme; não inclui consumo variável de APIs externas de LLM/STT):

| Componente | MVP Enxuto (Lançamento / < 500 MAU) | Escala Inicial (~2k–5k MAU, HA Completo) |
| :--- | :--- | :--- |
| **`fin4ncy-web`** (SvelteKit) | 1x `shared-cpu-1x` (256 MB, sempre quente): **~$2,00** | 2x `shared-cpu-1x` (512 MB, HA): **~$6,40** |
| **`fin4ncy-api` (`api`)** (Hono) | 1x `shared-cpu-1x` (512 MB, sempre quente): **~$3,20** | 2x `shared-cpu-2x` (1 GB, HA + SSE): **~$22,00** |
| **`fin4ncy-api` (`worker`)** (BullMQ) | 1x `shared-cpu-1x` (512 MB, 24/7): **~$3,20** | 2x `shared-cpu-1x` (1 GB, 24/7): **~$11,40** |
| **`fin4ncy-redis`** (Redis 7 + Volume) | 1x `shared-cpu-1x` (256 MB) + 1 GB Vol: **~$2,15** | 1x `shared-cpu-1x` (1 GB) + 3 GB Vol: **~$6,15** |
| **PostgreSQL 16 + `pgvector`** | Unmanaged PG `gru` (512 MB + 10 GB Vol): **~$4,70** *(ou Fly MPG Basic: **~$38,00**)* | Fly Managed Postgres HA (Primary + Standby + PITR + PgBouncer): **~$75,00–$110,00** |
| **Tigris Object Storage** | < 5 GB armazenados + lifecycle 7d (Free tier / uso mínimo): **~$0,00–$1,00** | ~50 GB + requisições/egress moderado: **~$2,00–$5,00** |
| **IPs & Egress (`gru`)** | Shared IPv4 ($0) + IPv6 ($0) + egress baixo: **~$1,00–$3,00** | Shared IPv4 ($0) + egress mobile/SSE: **~$5,00–$12,00** |
| **Ambiente `staging`** | `min_machines_running = 0` (`web`+`api`), PG/Redis mínimos: **~$4,00–$6,00** | Mesmo perfil enxuto sob demanda: **~$6,00–$10,00** |
| **Total Estimado / Mês** | **~$20–$25/mês** *(PG não-gerenciado)* ou **~$55–$60/mês** *(com Fly MPG Basic)* | **~$135–$185/mês** |

> **Recomendação pragmática:** iniciar o MVP em produção já com **Fly Managed Postgres Basic (~$55–$60/mês no total)** assim que houver usuários reais com dados financeiros, pois o custo adicional (~$33/mês) elimina o risco operacional de perda de dados (PITR + backups automáticos + PgBouncer) e economiza dezenas de horas de engenharia de banco.

---

## 6. Checklist de Validação Pré-Go-Live no Fly.io

- [ ] Apps criados na região `gru` (`primary_region = "gru"`) com `fin4ncy-redis` e PostgreSQL sem IP público.
- [ ] Extensões `vector` (`pgvector`) e `pg_trgm` habilitadas; políticas RLS testadas com `SET LOCAL app.current_user_id` via PgBouncer.
- [ ] `fin4ncy-redis` validado com `CONFIG GET maxmemory-policy` retornando `noeviction` e `appendonly = yes`.
- [ ] Bucket Tigris privado com regra de Lifecycle (TTL 24h–7d em `tmp/`) e Presigned URLs testadas.
- [ ] Domínios `app.fin4ncy.app` e `api.fin4ncy.app` com certificados TLS emitidos (`proxied = false` no Cloudflare) e fluxo de cookie `SameSite=Lax` validado no iOS Safari e Android Chrome.
- [ ] SSE do Copiloto validado em rede 4G real com heartbeat a cada 10–12s e `X-Accel-Buffering: no`.
- [ ] Process group `worker` confirmado ativo 24/7 (sem `http_service`), consumindo as 5 filas BullMQ e executando crons de `ai-insights`.
- [ ] Pipeline GitHub Actions com Deploy Tokens escopados, aprovação manual em `production`, smoke test em `/health/ready` e procedimento de `flyctl releases rollback` testado em `staging`.
