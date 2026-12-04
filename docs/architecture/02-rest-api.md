# Arquitetura da API REST e Backend — fin4ncy

Este documento define a arquitetura do backend e o contrato da API REST (`/api/v1`) do **fin4ncy** — um sistema financeiro pessoal **IA-first**, **Mobile-first**, categorizado e desacoplado do frontend Svelte 5 + shadcn-svelte.

> **Contrato formal OpenAPI 3.1:** consulte [openapi-outline.yaml](./openapi-outline.yaml) para os paths, parâmetros e schemas consumidos pela geração de cliente tipado (`openapi-typescript` + `openapi-fetch`).

---

## Invariantes Arquiteturais Compartilhados

Todos os endpoints e serviços do backend obedecem rigorosamente aos invariantes do projeto:

1. **Precisão Monetária:** todo valor monetário trafega e é persistido como inteiro de 64 bits em centavos (`amount_cents: int64`) acompanhado de moeda ISO 4217 (`currency: string`, padrão `"BRL"`). Nunca trafegar `float`/`double` para dinheiro.
   - Em transações, `amount_cents` é sempre **positivo** (`> 0`) e o sentido financeiro é explícito via `type` (`expense`, `income`, `transfer`).
   - Em saldos, totais líquidos e variações (`balance_cents`, `net_cents`, `remaining_cents`), o inteiro pode ser negativo.
2. **Identificadores:** `UUIDv7` em todas as entidades (ordenável por tempo, ótimo para localidade de índice B-tree e paginação por cursor).
3. **Desacoplamento e Versionamento:** API REST JSON versionada em `/api/v1`, com `snake_case` nos campos de payload e datas/horários em ISO 8601 UTC (`occurred_at`, `created_at`, `updated_at`).
4. **Isolamento por Usuário:** toda query e mutação aplica escopo estrito em `user_id` extraído do token autenticado, com preparação estrutural para futuro `workspace_id` (contas compartilhadas).
5. **Categorização Hierárquica + Híbrida:** Categoria -> Subcategoria (máximo 2 níveis) + Tags flexíveis + motor híbrido (regras determinísticas -> memória vetorial -> LLM) com `confidence_score`, `categorization_source` (`user`, `rule`, `ai_semantic`, `ai_llm`, `uncategorized`) e loop de feedback explícito.

---

## 1. Stack Recomendada e Arquitetura Interna

### 1.1 Stack do Backend

| Camada / Responsabilidade | Tecnologia Recomendada | Justificativa |
| :--- | :--- | :--- |
| **Runtime & Linguagem** | **TypeScript + Node.js 22 LTS** | Compartilhamento de tipos e ecossistema com o frontend SvelteKit; excelente ecossistema para SDKs de IA e SSE. |
| **Framework HTTP** | **Hono** (`@hono/node-server` + `@hono/zod-openapi`) | Ultraleve, roteamento rápido, suporte nativo e ergonômico a **SSE streaming** (`streamSSE`), middlewares componíveis e geração automática da especificação **OpenAPI 3.1** diretamente dos schemas Zod (fonte única de verdade). |
| **Validação & Contrato** | **Zod** | Validação estrita de entrada/saída em runtime + inferência estática de tipos + documentação OpenAPI sincronizada. |
| **Acesso a Dados / ORM** | **Drizzle ORM** + `pg` (`node-postgres`) | SQL explícito e previsível (crucial para agregações financeiras determinísticas e queries `pgvector`), zero overhead de engine binária (diferente do Prisma), migrations versionadas em SQL puro. |
| **Banco de Dados** | **PostgreSQL 16 + `pgvector`** | ACID para consistência financeira, `BIGINT` nativo para centavos, índices compostos e busca vetorial por usuário no mesmo banco. |
| **Filas & Cache** | **Redis 7 + BullMQ** | Rate limiting, cache de chaves de idempotência, sessões/revogação e filas resilientes para OCR, importações e jobs de IA. |
| **Object Storage** | **S3 / Cloudflare R2** | Armazenamento criptografado de fotos de recibos, áudios e extratos CSV/OFX/PDF com URLs pré-assinadas de curta duração. |
| **Observabilidade** | **Pino (JSON logs) + OpenTelemetry** | Logging estruturado com redação de PII e rastreamento distribuído (`trace_id`) entre HTTP e Workers. |

> **Alternativa considerada:** *Fastify* também atende muito bem com JSON Schema nativo; *Hono + `@hono/zod-openapi`* foi escolhido pela menor cerimônia na geração de OpenAPI 3.1 a partir de Zod, melhor ergonomia para SSE streaming e portabilidade futura (Node, Bun ou Edge).

### 1.2 Arquitetura Interna em Camadas

O backend segue uma **Arquitetura em Camadas (Clean/Hexagonal pragmática)** onde as regras de negócio financeiras ficam isoladas de detalhes de HTTP, banco de dados e provedores de IA:

```mermaid
flowchart TD
    Client["Mobile PWA / Web (Svelte 5)"] -->|HTTPS JSON / SSE| HTTP

    subgraph API["Backend REST (/api/v1)"]
        HTTP["HTTP Layer (Hono Routes, Zod OpenAPI, Middlewares, RFC 7807 Mapper)"]
        APP["Application Layer (Use Cases, Transactions UoW, Idempotency, Event/Job Dispatch)"]
        DOM["Domain Layer (Entities, Money/Cents Invariants, Rule Engine, Budget Math, Ports)"]
        INFRA["Infrastructure Layer (Drizzle/Postgres, pgvector, Redis/BullMQ, S3/R2, AI Adapters)"]
    end

    HTTP --> APP
    APP --> DOM
    APP --> INFRA
    INFRA -.->|implements ports| DOM
```

- **HTTP / Presentation Layer (`src/http/`):** define rotas `/api/v1`, schemas Zod/OpenAPI, autenticação, rate limiting, extração de `Idempotency-Key`, adaptação de respostas SSE e tradução de erros de domínio para **RFC 7807**. Não contém lógica de negócio.
- **Application / UseCases Layer (`src/application/`):** orquestra fluxos de caso de uso (ex.: `CreateTransactionUseCase`, `RecategorizeTransactionUseCase`, `StreamCopilotReplyUseCase`), controla fronteiras transacionais no banco (Unit of Work), verifica idempotência e enfileira jobs assíncronos no BullMQ.
- **Domain Layer (`src/domain/`):** concentra invariantes puros — aritmética de centavos sem float, validação da profundidade máxima de 2 níveis de categoria, avaliação determinística de `categorization_rules`, cálculo de progresso de `budgets` e prevenção de dupla contagem em `transfer`. Zero dependência de frameworks.
- **Infrastructure Layer (`src/infra/`):** implementa os repositórios Drizzle/PostgreSQL, cliente `pgvector`, storage S3/R2, filas BullMQ e adaptadores de provedores de IA (LLM, Vision, STT, Embeddings).

### 1.3 Estrutura de Diretórios Sugerida

```text
apps/api/src/
├── http/
│   ├── middlewares/       # auth, rate-limit, idempotency, error-handler (RFC 7807), trace
│   ├── routes/            # auth, accounts, transactions, categories, tags, rules, budgets, analytics, imports, ai
│   └── openapi.ts         # montagem do documento OpenAPI 3.1 + /docs
├── application/
│   ├── use-cases/         # um caso de uso por ação de negócio
│   └── jobs/              # dispatchers e consumidores BullMQ
├── domain/
│   ├── entities/          # Transaction, Account, Category, Budget, Rule
│   ├── services/          # DeterministicRuleMatcher, TransferPairer, BudgetCalculator
│   ├── errors/            # DomainError, NotFoundError, ConflictError, ValidationError
│   └── ports/             # interfaces de repositórios, AIProvider, StorageProvider
├── infra/
│   ├── db/                # Drizzle schema, migrations, repositories
│   ├── queue/             # BullMQ connection, workers, schedulers
│   ├── storage/           # S3/R2 presigned uploads
│   └── ai/                # adaptadores LLM/STT/Vision/Embeddings
└── server.ts
```

---

## 2. Convenções REST e Contratos Transversais

### 2.1 Versionamento e Evolução
- Prefixo obrigatório na URI: `/api/v1`.
- Mudanças retrocompatíveis (novos campos opcionais, novos endpoints, novos valores de enum documentados) ocorrem dentro de `v1`.
- Mudanças quebrantes exigem nova versão (`/api/v2`) e cabeçalhos de depreciação na versão anterior (`Deprecation: true`, `Sunset: <HTTP-date>`, `Link: <docs>; rel="sunset"`).

### 2.2 Paginação por Cursor (Mobile Scroll Infinito)
Paginação por `offset` degrada em performance e gera duplicatas/omissões quando novas transações entram durante o scroll no mobile. Todas as coleções listáveis usam **paginação por cursor opaco (`base64url`)**:

- **Query params:** `cursor` (opcional), `limit` (padrão `25`, máximo `100`).
- **Chave composta do cursor em transações:** codifica `(occurred_at, id)` (ambos determinísticos e indexados, usando `UUIDv7` como desempate estável).
- **Envelope de resposta:**

```json
{
  "data": [
    { "id": "0195a2b0-...", "amount_cents": 8990, "currency": "BRL" }
  ],
  "pagination": {
    "next_cursor": "eyJvY2N1cnJlZF9hdCI6IjIwMjYtMTItMDNUMTg6MDA6MDBaIiwiaWQiOiIwMTk1YTJiMC0uLi4ifQ",
    "prev_cursor": null,
    "has_more": true,
    "limit": 25
  }
}
```

### 2.3 Filtros, Busca e Ordenação
- **Transações (`GET /api/v1/transactions`):**
  - Filtros: `account_id`, `category_id`, `include_subcategories=true|false` (padrão `true` quando filtrar por categoria pai), `tag_ids` (lista separada por vírgula), `type` (`expense|income|transfer`), `date_from` e `date_to` (ISO 8601), `min_amount_cents`, `max_amount_cents`, `needs_review=true|false`, `categorization_source`, `q` (busca textual em descrição/estabelecimento/notas).
  - Ordenação: `sort=occurred_at:desc` (padrão), `occurred_at:asc`, `amount_cents:desc`, `amount_cents:asc`.

### 2.4 Idempotência (`Idempotency-Key`)
Redes móveis oscilam e retentativas automáticas podem duplicar lançamentos financeiros.

- **Aplicação:** obrigatório/fortemente recomendado em `POST /transactions`, `POST /transactions/quick`, `POST /imports`, `POST /imports/receipts` e `POST /imports/{id}/confirm`.
- **Header:** `Idempotency-Key: <UUIDv4 ou UUIDv7>` gerado pelo cliente antes do envio (inclusive em rascunhos offline do PWA).
- **Semântica no servidor (Redis + persistência de fallback por 24h):**
  1. Primeira requisição: grava estado `in_progress` + `SHA-256` do payload normalizado e executa o caso de uso; ao concluir, armazena `status_code` e corpo da resposta.
  2. Replay com **mesma chave e mesmo payload**: retorna imediatamente a resposta armazenada com header `Idempotency-Replayed: true`.
  3. Replay com **mesma chave e payload diferente**: retorna `409 Conflict` (`code: "IDEMPOTENCY_PAYLOAD_MISMATCH"`).
  4. Replay enquanto a primeira ainda executa: retorna `409 Conflict` (`code: "IDEMPOTENCY_IN_PROGRESS"`) com `Retry-After: 1`.

### 2.5 Erros Padronizados (RFC 7807 / RFC 9457 Problem Details)
Todas as respostas `4xx` e `5xx` usam `Content-Type: application/problem+json`:

```json
{
  "type": "https://api.fin4ncy.app/errors/validation-error",
  "title": "Validation Failed",
  "status": 422,
  "detail": "One or more fields failed validation.",
  "instance": "/api/v1/transactions",
  "code": "VALIDATION_ERROR",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "errors": [
    {
      "field": "amount_cents",
      "message": "Must be a positive integer in cents"
    }
  ]
}
```

Códigos HTTP adotados: `400` (malformado), `401` (não autenticado), `403` (sem permissão), `404` (recurso inexistente ou de outro usuário — evita enumeração), `409` (conflito/idempotência/duplicata), `413` (arquivo acima do limite), `422` (erro de validação semântica), `429` (rate limit), `500`/`503` (falha interna/serviço indisponível).

### 2.6 Rate Limiting
Implementado com *sliding window* em Redis, chaveado por `user_id` (autenticado) ou IP (rotas públicas), retornando cabeçalhos padronizados (`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` e `Retry-After` em `429`):

| Perfil de Rota | Limite Padrão | Motivação |
| :--- | :--- | :--- |
| **Auth** (`/auth/login`, `/auth/register`, `/auth/refresh`) | 10 req / min por IP + lockout progressivo | Prevenção de brute-force e credential stuffing. |
| **CRUD Padrão** (`/accounts`, `/transactions`, `/categories`, `/budgets`, `/analytics`) | 120 req / min por usuário | Fluidez em mobile com navegação rápida e optimistic sync. |
| **IA Síncrona** (`/transactions/parse`, `/transactions/quick`, `/ai/conversations/*/messages`) | 20 req / min e cota diária configurável por usuário | Controle de custo de tokens e proteção contra abuso. |
| **Uploads / Importação** (`/imports`, `/imports/receipts`) | 10 req / min por usuário | Proteção de bandwidth, storage e filas de OCR/parsing. |

---

## 3. Autenticação e Segurança de Dados Financeiros

### 3.1 Fluxo de Autenticação Mobile-Friendly (PWA + Web)
Para equilibrar ergonomia mobile (sessões longas sem relogin constante) e segurança contra XSS/CSRF:

1. **Access Token (JWT, assinatura EdDSA/RS256, TTL 15 min):** retornado no corpo JSON de `/auth/login` e `/auth/refresh`, mantido apenas em memória no frontend e enviado em `Authorization: Bearer <token>`.
2. **Refresh Token (opaco, 256 bits aleatórios, hash SHA-256 no banco, TTL 30 dias):** entregue em cookie **`HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth`** (invisível ao JavaScript).
3. **Refresh Token Rotation + Reuse Detection:** a cada `POST /api/v1/auth/refresh`, o refresh token atual é invalidado e um novo par é emitido dentro da mesma `session_family_id`. Se um refresh token já rotacionado for reutilizado, toda a família da sessão é revogada imediatamente (proteção contra roubo de token).
4. **Suporte Mobile/PWA:**
   - Metadados de dispositivo (`device_name`, `user_agent`, `last_seen_at`) permitindo visualizar e revogar sessões ativas (`/auth/sessions`).
   - Preparado para **Passkeys / WebAuthn** (login biométrico FaceID/TouchID no mobile) e OAuth2 com PKCE (Google/Apple) como provedores adicionais em `/auth/oauth/*`.
5. **Proteção CSRF:** rotas baseadas em cookie (`/auth/refresh`, `/auth/logout`) validam `Origin`/`Referer` contra a allowlist do frontend e exigem header customizado `X-Requested-With: fin4ncy-web` (ou `Content-Type: application/json`), bloqueando submissões cross-site simples.

### 3.2 Proteção de Dados Financeiros e LGPD
- **Transporte e Armazenamento:** TLS 1.3 obrigatório; senhas com `Argon2id`; recibos e extratos no Object Storage com criptografia *at-rest* (SSE-S3/KMS) e acesso apenas via URLs pré-assinadas com expiração de 5 minutos.
- **Validação Estrita de Uploads:** verificação de tamanho máximo (ex.: 10 MB para recibos/PDFs, 5 MB para CSV/OFX, 5 MB para áudio) e validação de MIME type real por *magic bytes* (nunca confiar apenas na extensão do arquivo).
- **Redação de PII e Logs:** Pino configurado com `redact` para headers `authorization`, `cookie`, tokens, CPF/CNPJ e números de conta/cartão. Antes de acionar LLMs externos, dados sensíveis não necessários (como número completo de conta ou CPF) são mascarados.
- **Isolamento de Dados:** todo repositório exige `user_id` como parâmetro obrigatório; nunca confiar em `user_id` enviado no payload.
- **Headers HTTP de Segurança:** `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, CORS restrito às origens conhecidas com `credentials: true`.

---

## 4. Catálogo Completo de Endpoints (`/api/v1`)

> **Convenção:** todas as rotas abaixo são prefixadas por `/api/v1` e exigem `Authorization: Bearer <access_token>`, exceto quando marcadas como **Pública**.

### 4.1 Auth & Sessões

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Cria conta de usuário e semeia categorias padrão | Pública; retorna `user` + `access_token` + cookie refresh |
| `POST` | `/auth/login` | Autentica por e-mail/senha | Pública; rate limit estrito |
| `POST` | `/auth/refresh` | Rotaciona refresh token e emite novo access token | Usa cookie `HttpOnly` + validação `Origin` |
| `POST` | `/auth/logout` | Revoga a sessão atual e limpa cookie | Idempotente |
| `GET` | `/auth/me` | Retorna perfil, moeda padrão e preferências (ex.: limiar de confiança IA) | — |
| `PATCH` | `/auth/me` | Atualiza perfil e preferências do usuário | — |
| `GET` | `/auth/sessions` | Lista dispositivos/sessões ativas do usuário | — |
| `DELETE` | `/auth/sessions/{session_id}` | Revoga sessão específica remotamente | — |

### 4.2 Accounts (Contas e Cartões)

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/accounts` | Lista contas ativas (ou `?include_archived=true`) com saldo atual em `balance_cents` | Tipos: `checking`, `savings`, `credit_card`, `cash`, `investment` |
| `POST` | `/accounts` | Cria conta (`name`, `type`, `currency`, `initial_balance_cents`, `institution`, `color`, `icon`) | Para `credit_card`, aceita `credit_limit_cents`, `closing_day`, `due_day` |
| `GET` | `/accounts/{account_id}` | Detalhes da conta e saldo consolidado | — |
| `PATCH` | `/accounts/{account_id}` | Atualiza metadados ou arquiva conta (`is_archived`) | — |
| `DELETE` | `/accounts/{account_id}` | Soft-delete (apenas se sem transações ou via arquivamento) | — |
| `POST` | `/accounts/{account_id}/reconcile` | Cria ajuste determinístico de saldo (`target_balance_cents`) | Suporta `Idempotency-Key` |

### 4.3 Transactions (Transações, Quick-Add IA e Recategorização)

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/transactions` | Lista transações paginadas por cursor com filtros completos | Ver seção 2.3 |
| `POST` | `/transactions` | Cria transação estruturada (ou transferência entre contas) | Exige `Idempotency-Key`; se `category_id` omitido, dispara motor híbrido de categorização |
| `POST` | `/transactions/parse` | **Preview IA (dry-run):** interpreta texto natural ou áudio (síncronos) e retorna rascunho estruturado + categoria sugerida + `confidence_score` | Não persiste; ideal para tela de confirmação em 1 toque no mobile (OCR de recibos usa exclusivamente `POST /imports/receipts`) |
| `POST` | `/transactions/quick` | **Lançamento rápido por texto natural** (ex.: `"paguei 89,90 na farmácia no crédito ontem"`) | Exige `Idempotency-Key`; suporta `auto_confirm` (se confiança < limiar e `auto_confirm=false`, marca `needs_review=true`) |
| `GET` | `/transactions/{transaction_id}` | Detalhes completos da transação (categoria, subcategoria, tags, metadados IA, anexos) | — |
| `PATCH` | `/transactions/{transaction_id}` | Atualiza campos da transação (valor, data, conta, descrição, tags, notas) | — |
| `DELETE` | `/transactions/{transaction_id}` | Soft-delete da transação (e par de transferência, se aplicável) | Retorna `204 No Content`; permite "Desfazer" via restore opcional |
| `PATCH` | `/transactions/{transaction_id}/category` | **Recategorização com loop de feedback IA** | Registra `ai_feedback_events`, enfileira atualização de embedding e opcionalmente sugere/cria regra determinística |
| `POST` | `/transactions/bulk-categorize` | Aplica categoria/tags em lote para múltiplos `transaction_ids` | Máx. 100 IDs por chamada; registra feedback |

#### Exemplo — Criação Rápida por Texto Natural (`POST /api/v1/transactions/quick`)

**Request:**
```json
{
  "text": "paguei 89,90 na Drogasil no crédito ontem",
  "default_account_id": "0195a100-0000-7000-8000-000000000002",
  "timezone": "America/Sao_Paulo"
}
```

**Response (`201 Created`):**
```json
{
  "data": {
    "id": "0195a2b0-4f1a-7c30-9a12-000000000101",
    "account_id": "0195a100-0000-7000-8000-000000000002",
    "type": "expense",
    "amount_cents": 8990,
    "currency": "BRL",
    "description": "Drogasil",
    "merchant_name": "Drogasil",
    "occurred_at": "2026-12-02T15:00:00Z",
    "category_id": "0195a050-0000-7000-8000-000000000042",
    "category": {
      "id": "0195a050-0000-7000-8000-000000000042",
      "name": "Farmácia",
      "parent_id": "0195a050-0000-7000-8000-000000000040",
      "parent_name": "Saúde"
    },
    "tags": [],
    "categorization_source": "ai_llm",
    "confidence_score": 0.96,
    "ai_rationale": "Estabelecimento 'Drogasil' corresponde à subcategoria Saúde > Farmácia.",
    "needs_review": false
  }
}
```

#### Exemplo — Recategorização com Feedback (`PATCH /api/v1/transactions/{id}/category`)

**Request:**
```json
{
  "category_id": "0195a050-0000-7000-8000-000000000015",
  "tag_ids": ["0195a080-0000-7000-8000-000000000003"],
  "create_rule": false
}
```

**Response (`200 OK`):**
```json
{
  "data": {
    "transaction": {
      "id": "0195a2b0-4f1a-7c30-9a12-000000000101",
      "category_id": "0195a050-0000-7000-8000-000000000015",
      "categorization_source": "user",
      "needs_review": false
    },
    "feedback_recorded": true,
    "suggested_rule": {
      "match_field": "merchant_name",
      "match_operator": "contains",
      "match_value": "Drogasil",
      "category_id": "0195a050-0000-7000-8000-000000000015"
    }
  }
}
```

### 4.4 Categories & Subcategories

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/categories` | Lista categorias do usuário (`?format=tree\|flat`, `?kind=expense\|income`, `?include_archived=false`) | Em `tree`, cada categoria pai traz `subcategories[]` |
| `POST` | `/categories` | Cria categoria raiz (`parent_id: null`) ou subcategoria (`parent_id: <uuid>`) | Valida limite máximo de **2 níveis** (`422` se `parent_id` já for subcategoria) |
| `GET` | `/categories/{category_id}` | Detalhes da categoria e suas subcategorias | — |
| `PATCH` | `/categories/{category_id}` | Renomeia, altera cor/ícone ou arquiva | — |
| `DELETE` | `/categories/{category_id}` | Remove/arquiva categoria (`?reassign_to_category_id=<uuid>` obrigatório se houver transações vinculadas) | Evita transações órfãs |

### 4.5 Tags

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/tags` | Lista tags do usuário com contagem de uso | Suporta `?q=` para autocomplete |
| `POST` | `/tags` | Cria nova tag (`name`, `color`) | Nome único por usuário (case-insensitive) |
| `PATCH` | `/tags/{tag_id}` | Atualiza nome ou cor | — |
| `DELETE` | `/tags/{tag_id}` | Remove tag e desvincula de transações | — |

### 4.6 Categorization Rules (Regras Determinísticas)

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/categorization-rules` | Lista regras ordenadas por `priority` crescente | Camada 1 do motor híbrido |
| `POST` | `/categorization-rules` | Cria regra (`match_field`, `match_operator`, `match_value`, `category_id`, `tag_ids`, `priority`, `is_active`) | Operadores: `contains`, `equals`, `starts_with`, `regex` (com proteção contra ReDoS) |
| `PATCH` | `/categorization-rules/{rule_id}` | Edita condição, prioridade ou ativa/desativa regra | — |
| `DELETE` | `/categorization-rules/{rule_id}` | Remove regra | — |
| `POST` | `/categorization-rules/test` | Simula uma regra (dry-run) contra transações recentes do usuário | Retorna contagem e amostra de matches |
| `POST` | `/categorization-rules/{rule_id}/apply` | Enfileira aplicação retroativa da regra em transações existentes (`only_uncategorized=true\|false`) | Retorna `202 Accepted` com `job_id` |

### 4.7 Budgets (Orçamentos)

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/budgets` | Lista orçamentos para o período (`?month=2026-12`) com progresso calculado em SQL | Retorna `limit_cents`, `spent_cents`, `remaining_cents`, `usage_percent`, `alert_threshold_percent` |
| `POST` | `/budgets` | Cria orçamento por categoria (inclui gastos de subcategorias) ou global (`category_id: null`) | Período `monthly` (extensível) |
| `GET` | `/budgets/{budget_id}` | Detalhes do orçamento + histórico recente de aderência | — |
| `PATCH` | `/budgets/{budget_id}` | Atualiza `limit_cents` ou `alert_threshold_percent` | — |
| `DELETE` | `/budgets/{budget_id}` | Remove orçamento | — |

### 4.8 Recurring Rules (Recorrências e Assinaturas)

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/recurring-rules` | Lista despesas/receitas recorrentes cadastradas ou detectadas pela IA | Inclui `next_expected_date` e `expected_amount_cents` |
| `POST` | `/recurring-rules` | Cria regra recorrente manual ou confirma assinatura sugerida | — |
| `PATCH` | `/recurring-rules/{recurring_id}` | Atualiza frequência, valor esperado ou pausa | — |
| `DELETE` | `/recurring-rules/{recurring_id}` | Remove regra recorrente | — |

### 4.9 Analytics & Summaries (Agregações 100% Determinísticas)

Todos os endpoints de analytics executam agregações **exclusivamente em SQL determinístico** sobre `amount_cents` (nunca via LLM) e excluem `type = 'transfer'` de receitas/despesas para evitar dupla contagem:

| Método | Path | Descrição | Query Params Principais |
| :--- | :--- | :--- | :--- |
| `GET` | `/analytics/summary` | Resumo do período: `total_income_cents`, `total_expense_cents`, `net_cents`, `total_balance_cents`, `pending_review_count` e variação vs. período anterior | `date_from`, `date_to`, `account_id`, `currency` |
| `GET` | `/analytics/by-category` | Quebra de gastos/receitas agrupada por Categoria pai com drill-down em Subcategorias e percentual do total | `date_from`, `date_to`, `type=expense\|income`, `account_id` |
| `GET` | `/analytics/cashflow` | Série temporal de entradas, saídas e saldo acumulado (`granularity=day\|week\|month`) | `date_from`, `date_to`, `granularity`, `account_id` |
| `GET` | `/analytics/trends` | Comparativo mensal dos últimos N meses por categoria ou total (para gráficos de tendência) | `months=6`, `category_id` |

### 4.10 Imports & Multimodal Ingestion (OFX / CSV / PDF / Recibos)

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `POST` | `/imports` | Inicia importação assíncrona de extrato bancário (`multipart/form-data`: `file` CSV/OFX/PDF + `account_id`) | Retorna `202 Accepted` com `ImportJob` (`status: "pending"`); suporta `Idempotency-Key` |
| `POST` | `/imports/receipts` | Envia foto de recibo/nota fiscal (`multipart/form-data`: `file` JPEG/PNG/WebP/PDF + `account_id` opcional) para OCR/Vision assíncrono | Retorna `202 Accepted` com `ImportJob` |
| `GET` | `/imports` | Lista histórico de jobs de importação/OCR do usuário | Paginado por cursor |
| `GET` | `/imports/{import_id}` | Consulta status (`pending`, `processing`, `awaiting_review`, `completed`, `failed`), progresso e itens extraídos | Permite polling leve ou acompanhamento via SSE |
| `POST` | `/imports/{import_id}/confirm` | Confirma e efetiva os itens revisados pelo usuário (descartando duplicatas ou ajustando categorias) | Exige `Idempotency-Key`; cria transações em lote atomicamente |
| `DELETE` | `/imports/{import_id}` | Cancela importação pendente ou descarta rascunhos não confirmados | Remove artefato temporário do storage |

### 4.11 AI Copilot (SSE Streaming) & Proactive Insights

| Método | Path | Descrição | Notas |
| :--- | :--- | :--- | :--- |
| `GET` | `/ai/conversations` | Lista conversas do copiloto ordenadas por atividade recente | Paginado por cursor |
| `POST` | `/ai/conversations` | Inicia nova conversa com o copiloto | Retorna `conversation_id` |
| `GET` | `/ai/conversations/{conversation_id}/messages` | Histórico de mensagens e citações de uma conversa | Paginado por cursor |
| `POST` | `/ai/conversations/{conversation_id}/messages` | Envia pergunta do usuário e retorna resposta em **SSE (`text/event-stream`)** | Executa tools read-only escopadas em `user_id` |
| `GET` | `/ai/insights` | Lista insights proativos (`anomaly`, `budget_alert`, `recurring_detected`, `period_summary`) | Filtros: `status=unread\|read\|dismissed`, `type` |
| `PATCH` | `/ai/insights/{insight_id}` | Marca insight como `read`, `dismissed` ou `acted` | — |

#### Protocolo SSE do Copiloto (`POST /api/v1/ai/conversations/{id}/messages`)

Headers de resposta: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`.

Eventos emitidos em ordem:

```text
event: tool_call
data: {"tool":"get_spending_by_category","args":{"date_from":"2026-11-01","date_to":"2026-11-30"}}

event: tool_result
data: {"tool":"get_spending_by_category","summary":"6 categorias retornadas"}

event: token
data: {"delta":"Em novembro, você gastou "}

event: token
data: {"delta":"R$ 1.240,50 em Alimentação."}

event: citations
data: {"transaction_ids":["0195a2b0-..."],"category_ids":["0195a050-..."]}

event: done
data: {"message_id":"0195a2c1-...","usage":{"input_tokens":840,"output_tokens":195}}
```

Em caso de erro durante o stream, o servidor emite `event: error` com payload no formato Problem Details (`code`, `detail`, `trace_id`) e encerra a conexão graciosamente.

---

## 5. Processamento Assíncrono (Filas e Workers)

Operações lentas ou dependentes de I/O externo (Vision LLM, STT, parsing de extratos grandes, geração de embeddings e análises periódicas) são desacopladas do ciclo HTTP via **BullMQ + Redis**, garantindo latência p95 < 150 ms nas rotas síncronas do app mobile.

```mermaid
sequenceDiagram
    participant Mobile as Mobile PWA (Svelte 5)
    participant API as REST API (Hono)
    participant Storage as S3 / R2
    participant Queue as BullMQ (Redis)
    participant Worker as Async Workers
    participant DB as PostgreSQL + pgvector

    Mobile->>API: POST /api/v1/imports/receipts (foto + Idempotency-Key)
    API->>Storage: Upload criptografado do recibo
    API->>DB: Cria ImportJob (status=pending)
    API->>Queue: Enfileira job em "receipt-ocr"
    API-->>Mobile: 202 Accepted { id, status: "pending" }

    Queue->>Worker: Consome job "receipt-ocr"
    Worker->>Storage: Baixa imagem via URL interna
    Worker->>Worker: Vision LLM extrai valor (centavos), data, estabelecimento
    Worker->>DB: Motor híbrido sugere categoria + salva rascunho (status=awaiting_review)
    Mobile->>API: GET /api/v1/imports/{id}
    API-->>Mobile: 200 OK { status: "awaiting_review", items: [...] }
    Mobile->>API: POST /api/v1/imports/{id}/confirm
    API->>DB: Persiste transação + dispara job "ai-embeddings"
    API-->>Mobile: 201 Created
```

### 5.1 Catálogo de Filas e Políticas de Resiliência

| Fila (`BullMQ`) | Gatilho | Responsabilidade | Retry & Timeout |
| :--- | :--- | :--- | :--- |
| `receipt-ocr` | `POST /imports/receipts` | Extração estruturada via Vision LLM de recibos/notas fiscais + pré-categorização híbrida. | Timeout 30s; 3 retries (backoff exponencial 2s, 8s, 30s); DLQ em falha definitiva. |
| `statement-import` | `POST /imports` | Parsing de OFX/CSV/PDF, normalização de datas/moedas, deduplicação por hash `(account_id, occurred_at, amount_cents, description)` e categorização em lote. | Timeout 120s; 3 retries; checkpoint por lote para arquivos grandes. |
| `ai-embeddings` | Criação ou recategorização de transação | Gera embedding normalizado do texto/estabelecimento e faz upsert na memória semântica do usuário no `pgvector`. | Timeout 15s; 5 retries; debounce/batch por usuário. |
| `ai-insights` | Agendamento (cron diário/semanal/mensal) + eventos de limite de orçamento | Detecta assinaturas/recorrências, anomalias de gasto, proximidade de teto de orçamento e gera resumos periódicos em `ai_insights`. | Timeout 60s; 3 retries; execução idempotente por `(user_id, period)`. |
| `rule-retroactive` | `POST /categorization-rules/{id}/apply` | Reaplica regra determinística sobre transações históricas do usuário sem travar a API. | Timeout 60s; 2 retries; atualiza em lotes de 200 registros. |

### 5.2 Observabilidade e Operação
- **Healthchecks:** `GET /health/live` (processo ativo) e `GET /health/ready` (verifica conexão PostgreSQL e Redis).
- **Propagação de Contexto:** o `trace_id` da requisição HTTP é gravado nos metadados do job BullMQ, permitindo rastrear de ponta a ponta um upload de recibo até a inserção no banco.
- **Dead-Letter Queue (DLQ):** jobs que esgotam retries são movidos para fila de falha com atualização do `ImportJob.status = "failed"` e mensagem amigável (`error_code`), nunca deixando o usuário em estado infinito de `processing`.
