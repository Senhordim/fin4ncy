# fin4ncy

Sistema financeiro pessoal **IA-first**, **Mobile-first** e fortemente categorizado, com **API REST (`/api/v1`) desacoplada** e hospedagem no **Fly.io** (região `gru` — São Paulo).

> **Princípio Central:** *IA na interface, na semântica e na antecipação; determinismo absoluto no dinheiro (`amount_cents: BIGINT`, nunca `float`), nos saldos e nas fronteiras de segurança (`user_id` + PostgreSQL RLS).*

---

## Documentação de Arquitetura

- [00-overview.md](./docs/architecture/00-overview.md) — Visão geral, pilares, diagrama C4, ADRs e roadmap em fases
- [01-domain-and-data.md](./docs/architecture/01-domain-and-data.md) — Domínio, ERD, DDL PostgreSQL 16 + `pgvector` + RLS
- [02-rest-api.md](./docs/architecture/02-rest-api.md) — API REST `/api/v1`, OpenAPI 3.1, Auth, SSE e filas BullMQ
- [openapi-outline.yaml](./docs/architecture/openapi-outline.yaml) — Especificação OpenAPI 3.1
- [03-ai-first-architecture.md](./docs/architecture/03-ai-first-architecture.md) — Categorização híbrida em 3 camadas, entrada multimodal, Copiloto e evals
- [04-mobile-first-ui.md](./docs/architecture/04-mobile-first-ui.md) — Frontend Svelte 5 + SvelteKit + `shadcn-svelte` PWA
- [05-infrastructure-flyio.md](./docs/architecture/05-infrastructure-flyio.md) — Topologia Fly.io (`gru`), 6PN, Managed Postgres, Redis dedicado, Tigris, CI/CD e custos

---

## Estrutura do Monorepo (`pnpm`)

```text
fin4ncy/
├── apps/
│   ├── api/                 # Backend REST (Node 22 + Hono + Zod OpenAPI + BullMQ) + fly.toml/Dockerfile
│   └── web/                 # Frontend Mobile-First PWA (Svelte 5 + SvelteKit + shadcn-svelte) + fly.toml/Dockerfile
├── packages/
│   ├── shared/              # @fin4ncy/shared — UUIDv7, helpers amount_cents, enums, ProblemDetails (RFC 7807)
│   └── db/                  # @fin4ncy/db — Drizzle ORM schema, migrations SQL, RLS helper e seed de categorias
├── infra/
│   └── redis/               # Redis 7 dedicado no Fly.io (AOF + noeviction na rede 6PN)
├── docs/architecture/       # Documentação arquitetural de referência
├── docker-compose.yml       # PostgreSQL 16 + pgvector + Redis 7 para desenvolvimento local
└── .env.example             # Template de variáveis de ambiente
```

---

## Setup Local (Desenvolvimento)

### Pré-requisitos

- **Node.js 22 LTS**
- **pnpm 9+** (`corepack enable`)
- **Docker** e **Docker Compose**

### 1. Variáveis de Ambiente

```bash
cp .env.example .env
```

> Por padrão, `.env.example` vem com `AI_MOCK_MODE=true`, permitindo rodar toda a Fase 1 localmente (categorização determinística + fallback/mock) sem precisar de chaves externas de LLM.

### 2. Subir PostgreSQL 16 (`pgvector`) e Redis 7

```bash
docker compose up -d
```

Verifique se ambos os containers estão saudáveis:

```bash
docker compose ps
```

### 3. Instalar Dependências e Rodar Migrations

```bash
pnpm install
pnpm db:migrate
```

### 4. Iniciar em Modo Desenvolvimento

```bash
pnpm dev
```

- **API REST (`/api/v1`):** `http://localhost:8080` (Healthcheck: `GET /health/ready`)
- **Frontend PWA:** `http://localhost:5173`

### Scripts Úteis

```bash
pnpm typecheck   # Verificação de tipos em todos os workspaces
pnpm build       # Build completo do monorepo
pnpm test        # Testes unitários e de integração
pnpm db:generate # Gera nova migration Drizzle a partir do schema
pnpm db:migrate  # Aplica migrations pendentes no PostgreSQL
```

---

## Deploy no Fly.io (`gru` — São Paulo)

A arquitetura completa de produção está detalhada em [docs/architecture/05-infrastructure-flyio.md](./docs/architecture/05-infrastructure-flyio.md).

### 1. Provisionamento Inicial (uma única vez)

```bash
# Autenticação no CLI
flyctl auth login

# 1) Redis 7 dedicado interno (6PN .internal, noeviction + Volume AOF)
flyctl apps create fin4ncy-redis
flyctl secrets set -a fin4ncy-redis REDIS_PASSWORD="$(openssl rand -hex 32)"
flyctl deploy --config infra/redis/fly.toml

# 2) PostgreSQL 16 + pgvector (Managed Postgres recomendado em produção)
# Após criar o banco em gru, anote DATABASE_URL e configure nos secrets da API.

# 3) Backend API + BullMQ Worker (Process Groups)
flyctl apps create fin4ncy-api
flyctl secrets set -a fin4ncy-api \
  DATABASE_URL="postgres://..." \
  REDIS_PASSWORD="<mesma-senha-do-fin4ncy-redis>" \
  JWT_ACCESS_SECRET="$(openssl rand -hex 32)" \
  REFRESH_TOKEN_SECRET="$(openssl rand -hex 32)" \
  DEEPSEEK_API_KEY="..." \
  CORS_ALLOWED_ORIGINS="https://app.fin4ncy.app"

# 4) Frontend SvelteKit PWA
flyctl apps create fin4ncy-web
```

### 2. Deploy Manual (sempre a partir da raiz do monorepo)

```bash
# Backend (executa migrations Drizzle via release_command antes do rolling deploy)
flyctl deploy --config apps/api/fly.toml --remote-only

# Frontend PWA
flyctl deploy --config apps/web/fly.toml --remote-only
```

### 3. CI/CD e Rollback

- **CI (`.github/workflows/ci.yml`):** executa `typecheck`, `build` e `test` em todo PR e push na `main`.
- **Deploy (`.github/workflows/deploy.yml`):** faz deploy automático em `staging` no push para `main` e deploy controlado em `production` via `workflow_dispatch` (GitHub Environment com aprovação manual) + smoke test em `GET /health/ready`.
- **Rollback imediato:**
  ```bash
  flyctl releases rollback -a fin4ncy-api
  ```
