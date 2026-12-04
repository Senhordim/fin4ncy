# 01 — Domínio e Arquitetura de Dados (`fin4ncy`)

Este documento define o modelo de domínio (Bounded Contexts e Linguagem Ubíqua), o esquema relacional/vetorial em PostgreSQL + `pgvector`, a estratégia de categorização híbrida (regras determinísticas + IA) e as decisões de performance, auditoria e evolução de dados do **fin4ncy**.

---

## Invariantes Globais de Domínio e Dados

Todos os serviços, endpoints REST (`/api/v1`), pipelines de IA e clientes Svelte 5 devem respeitar rigorosamente os seguintes invariantes:

| Invariante | Regra Canônica | Justificativa |
| :--- | :--- | :--- |
| **Precisão Monetária** | `amount_cents: BIGINT` (sempre inteiro positivo `> 0`) + `currency: CHAR(3)` (ISO 4217, padrão `'BRL'`). **Nunca usar `FLOAT`/`DOUBLE`.** | Elimina erros de ponto flutuante (IEEE 754) e simplifica entrada via UI/LLM sem ambiguidade de sinal. |
| **Identificadores** | `UUIDv7` (`UUID PRIMARY KEY`), gerado preferencialmente na camada de aplicação (ou função `uuidv7()` no PostgreSQL 18+). | Ordenável cronologicamente, preserva localidade em índices B-Tree e serve como desempate determinístico em paginação por cursor. |
| **Isolamento de Dados** | Toda entidade de negócio possui `user_id UUID NOT NULL` + **Row-Level Security (RLS)** no PostgreSQL. | Garante isolamento estrito em queries SQL e em tools read-only do Copiloto de IA, com trilha limpa para futuros `workspaces`. |
| **Hierarquia de Categorias** | Máximo de **2 níveis** (`Categoria` nível 1 → `Subcategoria` nível 2), imposto declarativamente no banco. | Equilibra granularidade analítica com ergonomia mobile (seleção rápida em 1–2 toques). |
| **Tempo e Fuso Horário** | Timestamps sempre em `TIMESTAMPTZ` (UTC); data contábil do lançamento em `DATE` (`occurred_on`) ou `TIMESTAMPTZ` (`occurred_at`) conforme fuso do usuário. | Evita deslocamento de transações na virada do mês em diferentes fusos horários. |

---

## 1. Bounded Contexts e Glossário do Domínio

O domínio do `fin4ncy` é dividido em **6 Bounded Contexts** com fronteiras claras entre lógica financeira determinística e inteligência assistiva.

```mermaid
flowchart LR
    ACC[Accounts<br/>Contas e Cartões]
    TXN[Transactions<br/>Lançamentos e Extrato]
    CAT[Categorization<br/>Taxonomia, Tags e Regras]
    BDG[Budgets<br/>Orçamentos e Limites]
    REC[Recurring<br/>Recorrências e Assinaturas]
    AIM[AI Memory & Insights<br/>Copiloto, Embeddings e Feedback]

    ACC -->|account_id| TXN
    CAT -->|category_id / tags| TXN
    REC -->|gera / projeta| TXN
    TXN -->|consumo real| BDG
    CAT -->|alvo do orçamento| BDG
    TXN -->|contexto read-only| AIM
    AIM -->|sugestão + confidence_score| CAT
    CAT -->|eventos de correção| AIM
```

### 1.1 Descrição dos Bounded Contexts

1. **Accounts (`accounts`)** — Gerencia onde o dinheiro está armazenado ou comprometido: conta corrente (`checking`), poupança (`savings`), carteira/dinheiro (`cash`), cartão de crédito (`credit_card`) e investimentos (`investment`). Controla metadados específicos de cartão (limite, dia de fechamento e vencimento) e saldo em cache reconciliável.
2. **Transactions (`transactions`, `transaction_splits`)** — Núcleo transacional (ledger pessoal). Registra receitas (`income`), despesas (`expense`) e transferências entre contas (`transfer`), sua origem (manual, linguagem natural, voz, OCR de recibo, importação OFX/CSV ou recorrência), status de liquidação e suporte extensível a rateio (*split*) entre múltiplas categorias.
3. **Categorization (`categories`, `tags`, `transaction_tags`, `categorization_rules`)** — Responsável por classificar semanticamente cada lançamento. Combina uma taxonomia hierárquica de 2 níveis (Categoria → Subcategoria), etiquetas livres (*tags* M:N) e regras determinísticas de alta prioridade gerenciadas pelo usuário ou sugeridas pela IA.
4. **Budgets (`budgets`)** — Define tetos de gastos por período (padrão mensal) vinculados a uma categoria (agregando automaticamente suas subcategorias), a uma subcategoria específica ou ao orçamento global (`category_id IS NULL`), com alertas configuráveis (ex.: 80% e 100%) e suporte opcional a saldo remanescente (*rollover*).
5. **Recurring (`recurring_rules`)** — Modela compromissos e receitas recorrentes (assinaturas, aluguel, salário, parcelas fixas). Permite tanto criação explícita pelo usuário quanto detecção automática pela IA, alimentando projeções determinísticas de fluxo de caixa.
6. **AI Memory & Insights (`ai_conversations`, `ai_messages`, `ai_feedback_events`, `ai_insights`)** — Armazena o histórico conversacional do Copiloto, a memória semântica por usuário (vetores em `pgvector` das transações corrigidas/confirmadas), o log de feedback de recategorização e os insights proativos (anomalias, alertas de orçamento, detecção de assinaturas).

### 1.2 Glossário do Domínio (Linguagem Ubíqua)

| Termo (PT-BR) | Identificador Canônico | Definição no Domínio |
| :--- | :--- | :--- |
| **Lançamento / Transação** | `transaction` | Evento financeiro único vinculado a uma conta, com valor em centavos (`amount_cents`), moeda e tipo (`income`, `expense`, `transfer`). |
| **Transferência** | `transfer` | Movimentação entre duas contas do mesmo usuário (inclui pagamento de fatura de cartão). Composta por um par vinculado (`out` e `in`) via `transfer_group_id`; **nunca** conta como receita ou despesa. |
| **Categoria / Subcategoria** | `category` (`level = 1` / `level = 2`) | Classificação principal mútua e hierárquica (máx. 2 níveis). Uma transação aponta para uma categoria folha ou pai. |
| **Etiqueta (Tag)** | `tag` | Rótulo transversal M:N (ex.: `#viagem-nordeste`, `#reembolsavel`) que cruza múltiplas categorias sem alterar a taxonomia principal. |
| **Rateio (Split)** | `transaction_split` | Divisão opcional de uma única transação em múltiplas linhas de categoria (ex.: compra no supermercado dividida em `Alimentação` e `Pets`), cuja soma equivale exatamente a `transaction.amount_cents`. |
| **Regra de Categorização** | `categorization_rule` | Regra determinística (ex.: *merchant contém "UBER"*) avaliada na Camada 1 antes da IA, com prioridade explícita. |
| **Procedência da Categoria** | `categorization_source` | Origem da classificação atual: `user`, `rule`, `ai_semantic`, `ai_llm` ou `uncategorized`. |
| **Índice de Confiança** | `confidence_score` | Valor decimal entre `0.000` e `1.000` emitido pelo motor de IA. Abaixo do limiar do usuário (padrão `< 0.850`), ativa a flag `needs_review = TRUE` para confirmação em 1 toque no mobile. |
| **Evento de Feedback** | `ai_feedback_event` | Registro imutável criado quando o usuário corrige ou confirma uma categorização da IA, contendo embedding vetorial para aprendizado personalizado. |
| **Orçamento** | `budget` | Limite planejado (`limit_cents`) para uma categoria/subcategoria em um período (`monthly`, `weekly`, `yearly`). |
| **Regra de Recorrência** | `recurring_rule` | Definição de periodicidade (`daily`, `weekly`, `monthly`, `yearly`) que projeta ou gera transações recorrentes automaticamente. |

---

## 2. Modelo de Dados Completo (PostgreSQL 16+ & `pgvector`)

### 2.1 Diagrama Entidade-Relacionamento (ERD)

```mermaid
erDiagram
    users ||--o{ accounts : owns
    users ||--o{ categories : owns
    users ||--o{ tags : owns
    users ||--o{ transactions : owns
    users ||--o{ categorization_rules : defines
    users ||--o{ budgets : sets
    users ||--o{ recurring_rules : schedules
    users ||--o{ import_jobs : submits
    users ||--o{ ai_conversations : starts
    users ||--o{ ai_feedback_events : generates
    users ||--o{ ai_insights : receives

    accounts ||--o{ transactions : holds
    accounts ||--o{ recurring_rules : defaults_to
    accounts ||--o{ import_jobs : targets

    categories ||--o{ categories : parent_of
    categories ||--o{ transactions : classifies
    categories ||--o{ transaction_splits : classifies
    categories ||--o{ categorization_rules : assigns
    categories ||--o{ budgets : tracks
    categories ||--o{ recurring_rules : classifies

    transactions ||--o{ transaction_splits : splits_into
    transactions ||--o{ transaction_tags : tagged_with
    tags ||--o{ transaction_tags : applied_to

    recurring_rules ||--o{ transactions : spawns
    categorization_rules ||--o{ transactions : matched_by
    import_jobs ||--o{ transactions : imports
    transactions ||--o{ ai_feedback_events : corrected_in

    ai_conversations ||--o{ ai_messages : contains
```

### 2.2 Convenções de Schema e Extensões

```sql
-- Extensões necessárias no PostgreSQL 16+
CREATE EXTENSION IF NOT EXISTS vector;   -- pgvector (busca semântica / memória IA)
CREATE EXTENSION IF NOT EXISTS pg_trgm;  -- busca fuzzy / ILIKE acelerada no mobile
```

- **Chaves Primárias**: todas as tabelas usam `id UUID PRIMARY KEY` preenchido com **UUIDv7** pela aplicação (garantindo monotonicidade temporal mesmo antes da migração para PG 18).
- **Sinal Monetário Seguro**: `transactions.amount_cents` é sempre **positivo** (`CHECK (amount_cents > 0)`). Para cálculo exato de saldo de conta, a coluna gerada `signed_amount_cents` aplica o sinal determinístico:
  - `+amount_cents` quando `type = 'income'` ou `(type = 'transfer' AND transfer_direction = 'in')`;
  - `-amount_cents` quando `type = 'expense'` ou `(type = 'transfer' AND transfer_direction = 'out')`.
- **Soft-Delete**: entidades mutáveis pelo usuário (`accounts`, `transactions`, `categories`, `tags`, `categorization_rules`, `budgets`, `recurring_rules`, `ai_conversations`) possuem `deleted_at TIMESTAMPTZ NULL`.

### 2.3 DDL Principal (PostgreSQL + `pgvector`)

#### `users`
```sql
CREATE TABLE users (
    id                  UUID PRIMARY KEY, -- UUIDv7
    email               VARCHAR(320) NOT NULL,
    full_name           VARCHAR(160) NOT NULL,
    password_hash       TEXT,             -- NULL se OAuth/Passkey apenas
    default_currency    CHAR(3) NOT NULL DEFAULT 'BRL',
    locale              VARCHAR(16) NOT NULL DEFAULT 'pt-BR',
    timezone            VARCHAR(64) NOT NULL DEFAULT 'America/Sao_Paulo',
    ai_auto_categorize      BOOLEAN NOT NULL DEFAULT TRUE,
    ai_confidence_threshold NUMERIC(4,3) NOT NULL DEFAULT 0.850
                            CHECK (ai_confidence_threshold >= 0.000 AND ai_confidence_threshold <= 1.000),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at          TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_users_email_active
    ON users (LOWER(email))
    WHERE deleted_at IS NULL;
```

#### `accounts`
```sql
CREATE TABLE accounts (
    id                      UUID PRIMARY KEY, -- UUIDv7
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name                    VARCHAR(120) NOT NULL,
    type                    VARCHAR(24) NOT NULL
                            CHECK (type IN ('checking', 'savings', 'cash', 'credit_card', 'investment')),
    institution_name        VARCHAR(120),
    currency                CHAR(3) NOT NULL DEFAULT 'BRL',
    initial_balance_cents   BIGINT NOT NULL DEFAULT 0,
    cached_balance_cents    BIGINT NOT NULL DEFAULT 0, -- reconciliado transacionalmente
    -- Campos específicos de cartão de crédito
    credit_limit_cents      BIGINT CHECK (credit_limit_cents IS NULL OR credit_limit_cents >= 0),
    closing_day             SMALLINT CHECK (closing_day IS NULL OR closing_day BETWEEN 1 AND 31),
    due_day                 SMALLINT CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 31),
    color                   CHAR(7) NOT NULL DEFAULT '#0F172A',
    icon                    VARCHAR(48) NOT NULL DEFAULT 'wallet',
    is_archived             BOOLEAN NOT NULL DEFAULT FALSE,
    include_in_net_worth    BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at              TIMESTAMPTZ
);
```

#### `categories` (Hierarquia estrita de até 2 níveis)
```sql
CREATE TABLE categories (
    id              UUID PRIMARY KEY, -- UUIDv7
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id       UUID,
    level           SMALLINT NOT NULL DEFAULT 1 CHECK (level IN (1, 2)),
    -- Coluna auxiliar para garantir declarativamente que o pai tem sempre level = 1
    parent_level    SMALLINT GENERATED ALWAYS AS (
                        CASE WHEN parent_id IS NOT NULL THEN 1 ELSE NULL END
                    ) STORED,
    kind            VARCHAR(16) NOT NULL CHECK (kind IN ('expense', 'income')),
    name            VARCHAR(80) NOT NULL,
    slug            VARCHAR(96) NOT NULL,
    system_key      VARCHAR(96), -- ex: 'food.restaurants' (chave canônica estável p/ IA e seed)
    icon            VARCHAR(48) NOT NULL DEFAULT 'tag', -- nome do ícone Lucide
    color           CHAR(7) NOT NULL DEFAULT '#64748B',
    sort_order      INT NOT NULL DEFAULT 0,
    is_system       BOOLEAN NOT NULL DEFAULT FALSE,
    is_archived     BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at      TIMESTAMPTZ,

    CONSTRAINT chk_categories_hierarchy CHECK (
        (level = 1 AND parent_id IS NULL) OR
        (level = 2 AND parent_id IS NOT NULL)
    ),
    CONSTRAINT uq_categories_id_level_user_kind UNIQUE (id, level, user_id, kind),
    CONSTRAINT fk_categories_parent_must_be_level1
        FOREIGN KEY (parent_id, parent_level, user_id, kind)
        REFERENCES categories (id, level, user_id, kind)
        ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_categories_user_slug_active
    ON categories (user_id, kind, slug)
    WHERE deleted_at IS NULL;
```

> **Destaque arquitetural**: a chave estrangeira composta `(parent_id, parent_level, user_id, kind) REFERENCES categories(id, level, user_id, kind)` garante **no próprio motor do PostgreSQL** (sem triggers complexas) três invariantes críticos simultaneamente: (1) máximo de 2 níveis, (2) pai e filha pertencem ao mesmo `user_id` e (3) ambos possuem o mesmo `kind` (`expense` ou `income`).

#### `categorization_rules`
```sql
CREATE TABLE categorization_rules (
    id                  UUID PRIMARY KEY, -- UUIDv7
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id         UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    name                VARCHAR(120) NOT NULL,
    match_field         VARCHAR(24) NOT NULL DEFAULT 'description'
                        CHECK (match_field IN ('description', 'merchant_name', 'any')),
    match_operator      VARCHAR(24) NOT NULL DEFAULT 'contains'
                        CHECK (match_operator IN ('equals', 'contains', 'starts_with', 'regex')),
    match_value         TEXT NOT NULL,
    transaction_type    VARCHAR(16) CHECK (transaction_type IS NULL OR transaction_type IN ('expense', 'income')),
    min_amount_cents    BIGINT CHECK (min_amount_cents IS NULL OR min_amount_cents > 0),
    max_amount_cents    BIGINT CHECK (max_amount_cents IS NULL OR max_amount_cents > 0),
    account_id          UUID REFERENCES accounts(id) ON DELETE SET NULL,
    auto_tag_ids        UUID[] NOT NULL DEFAULT '{}',
    priority            INT NOT NULL DEFAULT 100, -- menor valor = maior prioridade
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_by          VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (created_by IN ('user', 'ai_suggested')),
    hit_count           INT NOT NULL DEFAULT 0,
    last_matched_at     TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at          TIMESTAMPTZ,

    CONSTRAINT chk_rule_amount_range CHECK (
        min_amount_cents IS NULL OR max_amount_cents IS NULL OR min_amount_cents <= max_amount_cents
    )
);
```

#### `recurring_rules`
```sql
CREATE TABLE recurring_rules (
    id                      UUID PRIMARY KEY, -- UUIDv7
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id              UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    category_id             UUID REFERENCES categories(id) ON DELETE SET NULL,
    type                    VARCHAR(16) NOT NULL CHECK (type IN ('expense', 'income', 'transfer')),
    description             VARCHAR(255) NOT NULL,
    merchant_name           VARCHAR(160),
    amount_cents            BIGINT NOT NULL CHECK (amount_cents > 0),
    currency                CHAR(3) NOT NULL DEFAULT 'BRL',
    frequency               VARCHAR(16) NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
    interval_value          SMALLINT NOT NULL DEFAULT 1 CHECK (interval_value >= 1),
    day_of_month            SMALLINT CHECK (day_of_month IS NULL OR day_of_month BETWEEN 1 AND 31),
    day_of_week             SMALLINT CHECK (day_of_week IS NULL OR day_of_week BETWEEN 0 AND 6),
    start_date              DATE NOT NULL,
    end_date                DATE,
    next_run_date           DATE NOT NULL,
    auto_post               BOOLEAN NOT NULL DEFAULT FALSE, -- FALSE = cria como 'pending'
    origin                  VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (origin IN ('user', 'ai_detected')),
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at              TIMESTAMPTZ
);
```

#### `import_jobs`
```sql
CREATE TABLE import_jobs (
    id                  UUID PRIMARY KEY, -- UUIDv7
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id          UUID REFERENCES accounts(id) ON DELETE SET NULL,
    source_type         VARCHAR(16) NOT NULL
                        CHECK (source_type IN ('ofx', 'csv', 'pdf', 'receipt_image')),
    status              VARCHAR(24) NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'processing', 'awaiting_review', 'confirmed', 'failed')),
    original_filename   VARCHAR(255),
    storage_key         TEXT NOT NULL, -- objeto criptografado em S3/R2
    total_items         INT NOT NULL DEFAULT 0,
    imported_items      INT NOT NULL DEFAULT 0,
    duplicate_items     INT NOT NULL DEFAULT 0,
    parsed_payload      JSONB,         -- drafts extraídos (OCR/OFX/CSV) antes da confirmação
    error_message       TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at        TIMESTAMPTZ
);
```

#### `transactions` e `transaction_splits`
```sql
CREATE TABLE transactions (
    id                          UUID PRIMARY KEY, -- UUIDv7
    user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id                  UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    category_id                 UUID REFERENCES categories(id) ON DELETE SET NULL,
    type                        VARCHAR(16) NOT NULL CHECK (type IN ('expense', 'income', 'transfer')),
    transfer_direction          VARCHAR(3) CHECK (
                                    (type = 'transfer' AND transfer_direction IN ('in', 'out')) OR
                                    (type <> 'transfer' AND transfer_direction IS NULL)
                                ),
    transfer_group_id           UUID, -- mesmo UUIDv7 une as duas pontas (out/in) da transferência
    counterpart_transaction_id  UUID REFERENCES transactions(id) ON DELETE SET NULL,
    amount_cents                BIGINT NOT NULL CHECK (amount_cents > 0),
    currency                    CHAR(3) NOT NULL DEFAULT 'BRL',
    signed_amount_cents         BIGINT GENERATED ALWAYS AS (
                                    CASE
                                        WHEN type = 'income' OR (type = 'transfer' AND transfer_direction = 'in')
                                            THEN amount_cents
                                        ELSE -amount_cents
                                    END
                                ) STORED,
    occurred_at                 TIMESTAMPTZ NOT NULL,
    occurred_on                 DATE NOT NULL, -- data local do usuário para agrupamento mensal exato
    description                 VARCHAR(255) NOT NULL,
    normalized_description      VARCHAR(255) NOT NULL, -- lowercase, sem acentos/ruído bancário
    merchant_name               VARCHAR(160),
    notes                       TEXT,
    status                      VARCHAR(16) NOT NULL DEFAULT 'posted'
                                CHECK (status IN ('pending', 'posted', 'reconciled', 'voided')),
    entry_source                VARCHAR(24) NOT NULL DEFAULT 'manual'
                                CHECK (entry_source IN (
                                    'manual', 'natural_language', 'voice',
                                    'receipt_ocr', 'import_ofx', 'import_csv', 'recurring'
                                )),
    -- Metadados de categorização híbrida
    categorization_source       VARCHAR(24) NOT NULL DEFAULT 'uncategorized'
                                CHECK (categorization_source IN (
                                    'user', 'rule', 'ai_semantic', 'ai_llm', 'uncategorized'
                                )),
    categorization_rule_id      UUID REFERENCES categorization_rules(id) ON DELETE SET NULL,
    confidence_score            NUMERIC(4,3)
                                CHECK (confidence_score IS NULL OR (confidence_score >= 0.000 AND confidence_score <= 1.000)),
    ai_rationale                VARCHAR(280), -- justificativa curta exibida no mobile
    needs_review                BOOLEAN NOT NULL DEFAULT FALSE,
    is_split                    BOOLEAN NOT NULL DEFAULT FALSE,
    recurring_rule_id           UUID REFERENCES recurring_rules(id) ON DELETE SET NULL,
    import_batch_id             UUID REFERENCES import_jobs(id) ON DELETE SET NULL,
    external_id                 VARCHAR(128), -- FITID do OFX / hash de deduplicação
    idempotency_key             VARCHAR(128), -- suporte a Idempotency-Key da REST API
    receipt_storage_key         TEXT,         -- referência ao objeto (S3/R2) do recibo
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at                  TIMESTAMPTZ,

    CONSTRAINT chk_transfer_has_group CHECK (
        (type = 'transfer' AND transfer_group_id IS NOT NULL AND category_id IS NULL) OR
        (type <> 'transfer' AND transfer_group_id IS NULL)
    ),
    CONSTRAINT chk_split_no_single_category CHECK (
        NOT is_split OR category_id IS NULL
    )
);

-- Suporte opcional/extensível a split de transações em múltiplas categorias
CREATE TABLE transaction_splits (
    id              UUID PRIMARY KEY, -- UUIDv7
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_id  UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    category_id     UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    amount_cents    BIGINT NOT NULL CHECK (amount_cents > 0),
    description     VARCHAR(160),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

#### `tags` e `transaction_tags`
```sql
CREATE TABLE tags (
    id          UUID PRIMARY KEY, -- UUIDv7
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        VARCHAR(48) NOT NULL,
    slug        VARCHAR(56) NOT NULL,
    color       CHAR(7) NOT NULL DEFAULT '#6366F1',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_tags_user_slug_active
    ON tags (user_id, slug)
    WHERE deleted_at IS NULL;

CREATE TABLE transaction_tags (
    transaction_id  UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    tag_id          UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (transaction_id, tag_id)
);
```

#### `budgets`
```sql
CREATE TABLE budgets (
    id                      UUID PRIMARY KEY, -- UUIDv7
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id             UUID REFERENCES categories(id) ON DELETE RESTRICT, -- NULL = orçamento global do período
    period_type             VARCHAR(16) NOT NULL DEFAULT 'monthly'
                            CHECK (period_type IN ('weekly', 'monthly', 'yearly')),
    period_start            DATE NOT NULL, -- ex: '2026-12-01' para orçamento mensal
    limit_cents             BIGINT NOT NULL CHECK (limit_cents > 0),
    currency                CHAR(3) NOT NULL DEFAULT 'BRL',
    rollover_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
    alert_threshold_pct     SMALLINT NOT NULL DEFAULT 80
                            CHECK (alert_threshold_pct BETWEEN 1 AND 100),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at              TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_budgets_user_category_period_active
    ON budgets (user_id, category_id, period_type, period_start)
    WHERE category_id IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX uq_budgets_user_global_period_active
    ON budgets (user_id, period_type, period_start)
    WHERE category_id IS NULL AND deleted_at IS NULL;
```

#### `ai_conversations`, `ai_messages`, `ai_feedback_events` e `ai_insights`
```sql
CREATE TABLE ai_conversations (
    id              UUID PRIMARY KEY, -- UUIDv7
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title           VARCHAR(160),
    context_type    VARCHAR(24) NOT NULL DEFAULT 'copilot'
                    CHECK (context_type IN ('copilot', 'quick_entry', 'monthly_review')),
    last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at      TIMESTAMPTZ
);

CREATE TABLE ai_messages (
    id                      UUID PRIMARY KEY, -- UUIDv7
    conversation_id         UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role                    VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
    content                 TEXT NOT NULL,
    tool_calls              JSONB, -- registro auditável de tools invocadas pelo copiloto
    cited_transaction_ids   UUID[] NOT NULL DEFAULT '{}',
    model_id                VARCHAR(64),
    tokens_in               INT,
    tokens_out              INT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Memória semântica e histórico de recategorização para aprendizado contínuo da IA
CREATE TABLE ai_feedback_events (
    id                      UUID PRIMARY KEY, -- UUIDv7
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_id          UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    normalized_description  VARCHAR(255) NOT NULL,
    merchant_name           VARCHAR(160),
    amount_cents            BIGINT NOT NULL CHECK (amount_cents > 0),
    transaction_type        VARCHAR(16) NOT NULL CHECK (transaction_type IN ('expense', 'income')),
    previous_category_id    UUID REFERENCES categories(id) ON DELETE SET NULL,
    corrected_category_id   UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    previous_source         VARCHAR(24),
    previous_confidence     NUMERIC(4,3),
    feedback_action         VARCHAR(24) NOT NULL
                            CHECK (feedback_action IN ('corrected', 'confirmed', 'rule_created')),
    embedding_model         VARCHAR(64) NOT NULL DEFAULT 'text-embedding-3-small',
    embedding               vector(1536), -- dimensão configurável conforme modelo escolhido
    suggested_rule_id       UUID REFERENCES categorization_rules(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Insights proativos gerados por workers determinísticos + síntese LLM (/api/v1/ai/insights)
CREATE TABLE ai_insights (
    id                      UUID PRIMARY KEY, -- UUIDv7
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind                    VARCHAR(32) NOT NULL
                            CHECK (kind IN (
                                'spending_anomaly', 'budget_pacing', 'recurring_detected',
                                'weekly_summary', 'monthly_summary', 'saving_opportunity'
                            )),
    severity                VARCHAR(16) NOT NULL DEFAULT 'info'
                            CHECK (severity IN ('info', 'warning', 'critical')),
    title                   VARCHAR(160) NOT NULL,
    body                    TEXT NOT NULL,
    metadata                JSONB NOT NULL DEFAULT '{}', -- métricas determinísticas (ex: delta_cents, pct)
    related_category_id     UUID REFERENCES categories(id) ON DELETE SET NULL,
    cited_transaction_ids   UUID[] NOT NULL DEFAULT '{}',
    status                  VARCHAR(16) NOT NULL DEFAULT 'unread'
                            CHECK (status IN ('unread', 'read', 'dismissed', 'acted')),
    expires_at              TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

---

## 3. Estratégia de Categorização

### 3.1 Taxonomia Padrão (Seed Clonado por Usuário)

**Decisão Arquitetural**: No onboarding de cada usuário, o sistema clona a taxonomia padrão para o namespace do próprio usuário (`user_id = new_user.id`, `is_system = TRUE`, `system_key = '<canonical>'`).

- **Por que clonar em vez de linhas globais com `user_id IS NULL`?**
  1. Mantém `user_id NOT NULL` e políticas RLS 100% uniformes em todas as tabelas.
  2. Permite ao usuário renomear, mudar cor/ícone, arquivar (`is_archived = TRUE`) ou adicionar subcategorias sob categorias padrão sem precisar de tabelas de *override*.
  3. O campo `system_key` preserva um identificador semântico imutável para prompts de IA, benchmarks e migrações futuras.

#### Seed Padrão — Despesas (`kind = 'expense'`)

| Categoria (Nível 1) | `system_key` | Ícone (Lucide) | Subcategorias Padrão (Nível 2) |
| :--- | :--- | :--- | :--- |
| **Alimentação** | `food` | `utensils` | Supermercado (`food.groceries`), Restaurantes (`food.restaurants`), Delivery (`food.delivery`), Café & Lanches (`food.coffee`) |
| **Moradia** | `housing` | `home` | Aluguel / Financiamento (`housing.rent`), Condomínio (`housing.hoa`), Energia / Água / Gás (`housing.utilities`), Internet & Telefonia (`housing.internet`), Manutenção (`housing.maintenance`) |
| **Transporte** | `transport` | `car` | Combustível (`transport.fuel`), Apps de Mobilidade (`transport.rideshare`), Transporte Público (`transport.public`), Estacionamento & Pedágio (`transport.parking`), Manutenção & Seguro (`transport.maintenance`) |
| **Saúde** | `health` | `heart-pulse` | Farmácia (`health.pharmacy`), Consultas & Exames (`health.medical`), Plano de Saúde (`health.insurance`), Academia & Bem-estar (`health.fitness`) |
| **Lazer & Entretenimento** | `leisure` | `gamepad-2` | Streaming & Assinaturas (`leisure.subscriptions`), Cinema & Eventos (`leisure.events`), Viagens (`leisure.travel`), Hobbies (`leisure.hobbies`) |
| **Compras & Pessoal** | `shopping` | `shopping-bag` | Vestuário (`shopping.clothing`), Eletrônicos (`shopping.electronics`), Casa & Decoração (`shopping.home`), Cuidados Pessoais (`shopping.personal_care`) |
| **Educação** | `education` | `graduation-cap` | Cursos & Faculdades (`education.courses`), Livros (`education.books`) |
| **Serviços Financeiros** | `finance` | `landmark` | Tarifas & Juros (`finance.fees`), Impostos (`finance.taxes`), Seguros (`finance.insurance`) |
| **Família & Pets** | `family` | `paw-print` | Pets (`family.pets`), Presentes & Doações (`family.gifts`) |
| **Outros** | `other_expense` | `circle-ellipsis` | Não Categorizado (`other_expense.uncategorized`) — *fallback seguro* |

#### Seed Padrão — Receitas (`kind = 'income'`)

| Categoria (Nível 1) | `system_key` | Ícone (Lucide) | Subcategorias Padrão (Nível 2) |
| :--- | :--- | :--- | :--- |
| **Salário & Trabalho** | `salary` | `briefcase` | Salário Mensal (`salary.paycheck`), Freelance / Projetos (`salary.freelance`), Bônus & 13º (`salary.bonus`) |
| **Rendimentos** | `investments` | `trending-up` | Dividendos & JCP (`investments.dividends`), Renda Fixa / Juros (`investments.interest`) |
| **Outras Receitas** | `other_income` | `plus-circle` | Reembolsos (`other_income.reimbursements`), Vendas (`other_income.sales`), Cashback (`other_income.cashback`) |

### 3.2 Categorias Customizadas, Hierarquia e Arquivamento

- **Criação customizada**: usuários podem criar novas categorias nível 1 ou subcategorias nível 2 vinculadas a qualquer categoria nível 1 do mesmo `kind`.
- **Agregação hierárquica (Roll-up)**: relatórios mensais e orçamentos vinculados a uma categoria nível 1 somam automaticamente transações classificadas diretamente na categoria pai **e** em todas as suas subcategorias (`WHERE c.id = :cat_id OR c.parent_id = :cat_id`).
- **Exclusão segura**: categorias com histórico vinculado são arquivadas (`is_archived = TRUE`) em vez de removidas fisicamente, impedindo que deixem de aparecer em extratos passados enquanto somem dos seletores de novas transações.

### 3.3 Loop de Aprendizado da IA via `ai_feedback_events`

Quando um lançamento entra no sistema, o motor híbrido executa em cascata:
1. **Camada 1 — Regras Determinísticas (`categorization_rules`)**: avaliadas por `priority ASC`. Match imediato define `categorization_source = 'rule'`, `confidence_score = 1.000`, `needs_review = FALSE`.
2. **Camada 2 — Memória Semântica (`ai_feedback_events` via `pgvector`)**: busca os *k* vizinhos mais próximos (cosine similarity) do usuário para a descrição normalizada. Se houver consenso forte (ex.: similaridade `>= 0.88` com mesma `corrected_category_id`), classifica com `categorization_source = 'ai_semantic'`.
3. **Camada 3 — LLM com Structured Output**: restrita exclusivamente aos IDs ativos de `categories` do usuário, retornando `category_id`, `confidence_score` e `ai_rationale`. Se `confidence_score < users.ai_confidence_threshold` (padrão `0.850`), grava `needs_review = TRUE`.

**Quando o usuário corrige a categoria no mobile**:
1. Atualiza `transactions.category_id`, `categorization_source = 'user'`, `confidence_score = 1.000`, `needs_review = FALSE`.
2. Insere um registro em `ai_feedback_events` (`feedback_action = 'corrected'`) e dispara job assíncrono para gerar o `embedding` vetorial.
3. **Detecção de padrão para regra**: se o mesmo `merchant_name` (ou padrão normalizado) acumular `>= 2` correções consistentes para a mesma `corrected_category_id`, a API sinaliza sugestão de criação de `categorization_rule` (exibida como toast/card no mobile).

### 3.4 Split de Transações (Opcional e Extensível)

Para manter o caminho comum (95%+ das transações sem split) ultrarrápido no mobile sem `JOIN` extra:
- Transações simples mantêm `is_split = FALSE` e `category_id` preenchido diretamente em `transactions`.
- Transações rateadas definem `is_split = TRUE`, `category_id = NULL` e gravam `N >= 2` linhas em `transaction_splits`.
- **Invariante de soma**: validado na transação SQL da camada de aplicação (e opcionalmente por `CONSTRAINT TRIGGER DEFERRABLE INITIALLY DEFERRED`):
  $$\sum_{i=1}^{N} \text{transaction\_splits}_i.\text{amount\_cents} = \text{transactions}.\text{amount\_cents}$$
- Consultas de agregação por categoria utilizam uma CTE/view unificada (`v_effective_transaction_lines`) que lê `(category_id, amount_cents)` de `transactions` quando `is_split = FALSE` e de `transaction_splits` quando `is_split = TRUE`.

### 3.5 Transferências entre Contas (Sem Dupla Contagem)

Uma transferência de `R$ 500,00` da Conta Corrente para a Poupança — ou o **pagamento de fatura de Cartão de Crédito** — gera exatamente **duas linhas atômicas** em `transactions` dentro da mesma transação SQL:

| Linha | `account_id` | `type` | `transfer_direction` | `amount_cents` | `signed_amount_cents` | `transfer_group_id` |
| :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| Origem | Conta Corrente | `transfer` | `out` | `50000` | `-50000` | `0193...abc` |
| Destino | Cartão / Poupança | `transfer` | `in` | `50000` | `+50000` | `0193...abc` |

**Efeitos garantidos**:
- **Saldo de cada conta**: `initial_balance_cents + SUM(signed_amount_cents)` reflete imediatamente `-R$ 500,00` na origem e `+R$ 500,00` no destino.
- **Patrimônio líquido (Net Worth)**: a soma entre contas cancela `-50000 + 50000 = 0`.
- **Relatórios de Gastos, Receitas e Orçamentos**: filtram estritamente `WHERE type = 'expense'` ou `WHERE type = 'income'`, garantindo **zero dupla contagem** (especialmente em compras no cartão de crédito, que entram como despesa na data da compra e nunca novamente no pagamento da fatura).

---

## 4. Índices, Performance Mobile, Auditoria e Evolução

### 4.1 Índices Otimizados para Consultas Mobile

Todas as listas no mobile usam **paginação por cursor (keyset pagination)** baseada em `(occurred_at DESC, id DESC)` — nunca `OFFSET`, evitando degradação linear em scroll infinito.

```sql
-- 1. Extrato principal paginado (Home / Feed Mobile)
CREATE INDEX idx_tx_user_feed
    ON transactions (user_id, occurred_at DESC, id DESC)
    WHERE deleted_at IS NULL;

-- 2. Extrato filtrado por conta específica
CREATE INDEX idx_tx_user_account_feed
    ON transactions (user_id, account_id, occurred_at DESC, id DESC)
    WHERE deleted_at IS NULL;

-- 3. Agregações mensais por categoria e cálculo de orçamentos (Index-Only Scan)
CREATE INDEX idx_tx_user_monthly_agg
    ON transactions (user_id, type, occurred_on, category_id)
    INCLUDE (amount_cents, is_split)
    WHERE deleted_at IS NULL AND status <> 'voided';

-- 4. Inbox de revisão rápida da IA ("Precisa de confirmação" no mobile)
CREATE INDEX idx_tx_user_needs_review
    ON transactions (user_id, occurred_at DESC)
    WHERE deleted_at IS NULL AND needs_review = TRUE;

-- 5. Deduplicação de importação (OFX/CSV) e Idempotency-Key da API REST
CREATE UNIQUE INDEX uq_tx_user_external_id
    ON transactions (user_id, account_id, external_id)
    WHERE external_id IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX uq_tx_user_idempotency
    ON transactions (user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- 6. Busca textual instantânea (Command Palette / barra de busca mobile)
CREATE INDEX idx_tx_desc_trgm
    ON transactions USING GIN (normalized_description gin_trgm_ops)
    WHERE deleted_at IS NULL;

CREATE INDEX idx_tx_merchant_trgm
    ON transactions USING GIN (merchant_name gin_trgm_ops)
    WHERE deleted_at IS NULL AND merchant_name IS NOT NULL;

-- 7. Lookup de regras determinísticas ativas por prioridade
CREATE INDEX idx_rules_user_active_priority
    ON categorization_rules (user_id, priority ASC)
    WHERE deleted_at IS NULL AND is_active = TRUE;

-- 8. Lookup de splits e tags
CREATE INDEX idx_splits_transaction_id ON transaction_splits (transaction_id);
CREATE INDEX idx_splits_user_category ON transaction_splits (user_id, category_id) INCLUDE (amount_cents);
CREATE INDEX idx_tx_tags_tag_id ON transaction_tags (tag_id, transaction_id);

-- 9. Memória semântica por usuário (pgvector HNSW com cosine distance)
CREATE INDEX idx_ai_feedback_embedding_hnsw
    ON ai_feedback_events USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

CREATE INDEX idx_ai_feedback_user_merchant
    ON ai_feedback_events (user_id, merchant_name, created_at DESC);

-- 10. Fila/histórico de importações e inbox de insights proativos
CREATE INDEX idx_import_jobs_user_status
    ON import_jobs (user_id, status, created_at DESC);

CREATE INDEX idx_ai_insights_user_unread
    ON ai_insights (user_id, created_at DESC)
    WHERE status = 'unread';
```

> **Nota sobre `pgvector` multi-tenant**: no `pgvector 0.8+`, habilitar `SET hnsw.iterative_scan = strict_order;` nas queries de busca vetorial filtradas por `WHERE user_id = $1` garante recall alto mesmo quando o usuário representa uma fração pequena da tabela global.

### 4.2 Estratégia de Performance e Particionamento

- **Volumetria esperada**: um usuário ativo gera ~100–300 transações/mês (~3.600/ano). Com 100.000 usuários ativos, `transactions` cresce ~360 milhões de linhas/ano.
- **Fase 1 (MVP até ~50M linhas)**: tabela `transactions` não particionada com os índices parciais acima + `accounts.cached_balance_cents` atualizado atomicamente na mesma transação SQL de escrita/edição/soft-delete (evitando `SUM()` histórico completo para renderizar o saldo na Home mobile em `< 20ms`).
- **Fase 2 (Escala > 50M linhas)**:
  - **Particionamento declarativo por `HASH (user_id)`** (ex.: 32 ou 64 partições) para `transactions` e `ai_feedback_events`. Como **100% das queries** filtram por `user_id`, *partition pruning* reduz cada consulta e cada índice HNSW a uma única partição, sem quebrar a unicidade de `(user_id, idempotency_key)` ou `(user_id, account_id, external_id)`.
  - **Tabela de rollup materializado (`monthly_category_summaries`)**: mantida via atualização incremental (worker ou trigger leve) para dashboards anuais e comparativos de 12 meses no Copiloto sem varredura de anos anteriores.

### 4.3 Isolamento (RLS), Auditoria, Soft-Delete e LGPD

#### Row-Level Security (RLS)
Todas as tabelas com `user_id` ativam RLS como segunda camada de defesa além do filtro explícito da aplicação (especialmente crítica para tools do Copiloto IA):

```sql
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY transactions_user_isolation ON transactions
    USING (user_id = current_setting('app.current_user_id', true)::UUID)
    WITH CHECK (user_id = current_setting('app.current_user_id', true)::UUID);
```

#### Soft-Delete vs. Estorno (`voided`) vs. LGPD
- **Soft-delete (`deleted_at`)**: usado para exclusão pelo usuário com suporte imediato a **"Desfazer" (Undo)** no toast mobile (janela curta) e preservação de integridade em referências recentes. Consultas padrão filtram `WHERE deleted_at IS NULL`.
- **Estorno (`status = 'voided'`)**: preserva o lançamento visível como cancelado/estornado na trilha contábil sem impactar saldo ou orçamentos.
- **Auditoria**: alterações críticas (exclusão de conta, exportação de dados, alteração de senha/sessão, execução de tools IA) são registradas com `created_at`/`updated_at` e em trilha de auditoria append-only (`audit_logs` na camada de infraestrutura).
- **LGPD (Direito ao Esquecimento)**: job dedicado de *hard-delete* remove fisicamente registros com `deleted_at` expirado (ex.: > 30 dias) ou executa `DELETE FROM users WHERE id = $1` (com `ON DELETE CASCADE` + remoção assíncrona de recibos no Object Storage).

### 4.4 Caminho de Evolução para Contas Compartilhadas / Workspaces

Para suportar no futuro finanças de casal ou família sem reescrever o schema:
1. Introduzir `workspaces (id, name, default_currency, ...)` e `workspace_members (workspace_id, user_id, role CHECK (role IN ('owner', 'editor', 'viewer')))`.
2. Adicionar coluna `workspace_id UUID` (inicialmente preenchida com o workspace pessoal 1:1 de cada `user_id` via migração *expand-and-contract* sem downtime).
3. Atualizar as políticas de RLS de `user_id = app.current_user_id` para `workspace_id = app.current_workspace_id` (validado contra `workspace_members`), preservando `created_by_user_id` em `transactions` para auditoria de quem lançou cada gasto.
