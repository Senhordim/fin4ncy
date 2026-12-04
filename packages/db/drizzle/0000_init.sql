-- fin4ncy Phase 1 Initial Migration
-- PostgreSQL 16+ with pgvector & pg_trgm

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ============================================================================
-- 1. users
-- ============================================================================
CREATE TABLE IF NOT EXISTS users (
    id                      UUID PRIMARY KEY,
    email                   VARCHAR(320) NOT NULL,
    full_name               VARCHAR(160) NOT NULL,
    password_hash           TEXT,
    default_currency        CHAR(3) NOT NULL DEFAULT 'BRL',
    locale                  VARCHAR(16) NOT NULL DEFAULT 'pt-BR',
    timezone                VARCHAR(64) NOT NULL DEFAULT 'America/Sao_Paulo',
    ai_auto_categorize      BOOLEAN NOT NULL DEFAULT TRUE,
    ai_confidence_threshold NUMERIC(4,3) NOT NULL DEFAULT 0.850
                            CONSTRAINT chk_users_ai_confidence_threshold
                            CHECK (ai_confidence_threshold >= 0.000 AND ai_confidence_threshold <= 1.000),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at              TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_email_active
    ON users (LOWER(email))
    WHERE deleted_at IS NULL;

-- ============================================================================
-- 2. refresh_tokens
-- ============================================================================
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id                      UUID PRIMARY KEY,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash              CHAR(64) NOT NULL,
    family_id               UUID NOT NULL,
    user_agent              VARCHAR(255),
    ip_address              VARCHAR(64),
    expires_at              TIMESTAMPTZ NOT NULL,
    revoked_at              TIMESTAMPTZ,
    replaced_by_token_id    UUID REFERENCES refresh_tokens(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_refresh_tokens_hash
    ON refresh_tokens (token_hash);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_active
    ON refresh_tokens (user_id, expires_at)
    WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family
    ON refresh_tokens (family_id);

-- ============================================================================
-- 3. accounts
-- ============================================================================
CREATE TABLE IF NOT EXISTS accounts (
    id                      UUID PRIMARY KEY,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name                    VARCHAR(120) NOT NULL,
    type                    VARCHAR(24) NOT NULL
                            CONSTRAINT chk_accounts_type
                            CHECK (type IN ('checking', 'savings', 'cash', 'credit_card', 'investment')),
    institution_name        VARCHAR(120),
    currency                CHAR(3) NOT NULL DEFAULT 'BRL',
    initial_balance_cents   BIGINT NOT NULL DEFAULT 0,
    cached_balance_cents    BIGINT NOT NULL DEFAULT 0,
    credit_limit_cents      BIGINT
                            CONSTRAINT chk_accounts_credit_limit
                            CHECK (credit_limit_cents IS NULL OR credit_limit_cents >= 0),
    closing_day             SMALLINT
                            CONSTRAINT chk_accounts_closing_day
                            CHECK (closing_day IS NULL OR closing_day BETWEEN 1 AND 31),
    due_day                 SMALLINT
                            CONSTRAINT chk_accounts_due_day
                            CHECK (due_day IS NULL OR due_day BETWEEN 1 AND 31),
    color                   CHAR(7) NOT NULL DEFAULT '#0F172A',
    icon                    VARCHAR(48) NOT NULL DEFAULT 'wallet',
    is_archived             BOOLEAN NOT NULL DEFAULT FALSE,
    include_in_net_worth    BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at              TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_accounts_user_active
    ON accounts (user_id, is_archived)
    WHERE deleted_at IS NULL;

-- ============================================================================
-- 4. categories (strict max 2-level hierarchy)
-- ============================================================================
CREATE TABLE IF NOT EXISTS categories (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id       UUID,
    level           SMALLINT NOT NULL DEFAULT 1
                    CONSTRAINT chk_categories_level CHECK (level IN (1, 2)),
    parent_level    SMALLINT GENERATED ALWAYS AS (
                        CASE WHEN parent_id IS NOT NULL THEN 1 ELSE NULL END
                    ) STORED,
    kind            VARCHAR(16) NOT NULL
                    CONSTRAINT chk_categories_kind CHECK (kind IN ('expense', 'income')),
    name            VARCHAR(80) NOT NULL,
    slug            VARCHAR(96) NOT NULL,
    system_key      VARCHAR(96),
    icon            VARCHAR(48) NOT NULL DEFAULT 'tag',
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

CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_user_slug_active
    ON categories (user_id, kind, slug)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_categories_user_kind_sort
    ON categories (user_id, kind, sort_order)
    WHERE deleted_at IS NULL;

-- ============================================================================
-- 5. categorization_rules
-- ============================================================================
CREATE TABLE IF NOT EXISTS categorization_rules (
    id                  UUID PRIMARY KEY,
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id         UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    name                VARCHAR(120) NOT NULL,
    match_field         VARCHAR(24) NOT NULL DEFAULT 'description'
                        CONSTRAINT chk_rules_match_field
                        CHECK (match_field IN ('description', 'merchant_name', 'any')),
    match_operator      VARCHAR(24) NOT NULL DEFAULT 'contains'
                        CONSTRAINT chk_rules_match_operator
                        CHECK (match_operator IN ('equals', 'contains', 'starts_with', 'regex')),
    match_value         TEXT NOT NULL,
    transaction_type    VARCHAR(16)
                        CONSTRAINT chk_rules_transaction_type
                        CHECK (transaction_type IS NULL OR transaction_type IN ('expense', 'income')),
    min_amount_cents    BIGINT CHECK (min_amount_cents IS NULL OR min_amount_cents > 0),
    max_amount_cents    BIGINT CHECK (max_amount_cents IS NULL OR max_amount_cents > 0),
    account_id          UUID REFERENCES accounts(id) ON DELETE SET NULL,
    auto_tag_ids        UUID[] NOT NULL DEFAULT '{}'::uuid[],
    priority            INT NOT NULL DEFAULT 100,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_by          VARCHAR(16) NOT NULL DEFAULT 'user'
                        CONSTRAINT chk_rules_created_by CHECK (created_by IN ('user', 'ai_suggested')),
    hit_count           INT NOT NULL DEFAULT 0,
    last_matched_at     TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at          TIMESTAMPTZ,

    CONSTRAINT chk_rules_amount_range CHECK (
        min_amount_cents IS NULL OR max_amount_cents IS NULL OR min_amount_cents <= max_amount_cents
    )
);

CREATE INDEX IF NOT EXISTS idx_rules_user_active_priority
    ON categorization_rules (user_id, priority ASC)
    WHERE deleted_at IS NULL AND is_active = TRUE;

-- ============================================================================
-- 6. transactions
-- ============================================================================
CREATE TABLE IF NOT EXISTS transactions (
    id                          UUID PRIMARY KEY,
    user_id                     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id                  UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    category_id                 UUID REFERENCES categories(id) ON DELETE SET NULL,
    type                        VARCHAR(16) NOT NULL
                                CONSTRAINT chk_tx_type CHECK (type IN ('expense', 'income', 'transfer')),
    transfer_direction          VARCHAR(3)
                                CONSTRAINT chk_tx_transfer_direction CHECK (
                                    (type = 'transfer' AND transfer_direction IN ('in', 'out')) OR
                                    (type <> 'transfer' AND transfer_direction IS NULL)
                                ),
    transfer_group_id           UUID,
    counterpart_transaction_id  UUID REFERENCES transactions(id) ON DELETE SET NULL,
    amount_cents                BIGINT NOT NULL
                                CONSTRAINT chk_tx_amount_positive CHECK (amount_cents > 0),
    currency                    CHAR(3) NOT NULL DEFAULT 'BRL',
    signed_amount_cents         BIGINT GENERATED ALWAYS AS (
                                    CASE
                                        WHEN type = 'income' OR (type = 'transfer' AND transfer_direction = 'in')
                                            THEN amount_cents
                                        ELSE -amount_cents
                                    END
                                ) STORED,
    occurred_at                 TIMESTAMPTZ NOT NULL,
    occurred_on                 DATE NOT NULL,
    description                 VARCHAR(255) NOT NULL,
    normalized_description      VARCHAR(255) NOT NULL,
    merchant_name               VARCHAR(160),
    notes                       TEXT,
    status                      VARCHAR(16) NOT NULL DEFAULT 'posted'
                                CONSTRAINT chk_tx_status
                                CHECK (status IN ('pending', 'posted', 'reconciled', 'voided')),
    entry_source                VARCHAR(24) NOT NULL DEFAULT 'manual'
                                CONSTRAINT chk_tx_entry_source
                                CHECK (entry_source IN (
                                    'manual', 'natural_language', 'voice',
                                    'receipt_ocr', 'import_ofx', 'import_csv', 'recurring'
                                )),
    categorization_source       VARCHAR(24) NOT NULL DEFAULT 'uncategorized'
                                CONSTRAINT chk_tx_categorization_source
                                CHECK (categorization_source IN (
                                    'user', 'rule', 'ai_semantic', 'ai_llm', 'uncategorized'
                                )),
    categorization_rule_id      UUID REFERENCES categorization_rules(id) ON DELETE SET NULL,
    confidence_score            NUMERIC(4,3)
                                CONSTRAINT chk_tx_confidence_score
                                CHECK (confidence_score IS NULL OR (confidence_score >= 0.000 AND confidence_score <= 1.000)),
    ai_rationale                VARCHAR(280),
    needs_review                BOOLEAN NOT NULL DEFAULT FALSE,
    is_split                    BOOLEAN NOT NULL DEFAULT FALSE,
    external_id                 VARCHAR(128),
    idempotency_key             VARCHAR(128),
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at                  TIMESTAMPTZ,

    CONSTRAINT chk_tx_transfer_group CHECK (
        (type = 'transfer' AND transfer_group_id IS NOT NULL AND category_id IS NULL) OR
        (type <> 'transfer' AND transfer_group_id IS NULL)
    ),
    CONSTRAINT chk_tx_split_no_single_category CHECK (
        NOT is_split OR category_id IS NULL
    )
);

CREATE INDEX IF NOT EXISTS idx_tx_user_feed
    ON transactions (user_id, occurred_at DESC, id DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tx_user_account_feed
    ON transactions (user_id, account_id, occurred_at DESC, id DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tx_user_monthly_agg
    ON transactions (user_id, type, occurred_on, category_id)
    INCLUDE (amount_cents, is_split)
    WHERE deleted_at IS NULL AND status <> 'voided';

CREATE INDEX IF NOT EXISTS idx_tx_user_needs_review
    ON transactions (user_id, occurred_at DESC)
    WHERE deleted_at IS NULL AND needs_review = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tx_user_external_id
    ON transactions (user_id, account_id, external_id)
    WHERE external_id IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_tx_user_idempotency
    ON transactions (user_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tx_desc_trgm
    ON transactions USING GIN (normalized_description gin_trgm_ops)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tx_merchant_trgm
    ON transactions USING GIN (merchant_name gin_trgm_ops)
    WHERE deleted_at IS NULL AND merchant_name IS NOT NULL;

-- ============================================================================
-- 7. tags & transaction_tags
-- ============================================================================
CREATE TABLE IF NOT EXISTS tags (
    id          UUID PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        VARCHAR(48) NOT NULL,
    slug        VARCHAR(56) NOT NULL,
    color       CHAR(7) NOT NULL DEFAULT '#6366F1',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_tags_user_slug_active
    ON tags (user_id, slug)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS transaction_tags (
    transaction_id  UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    tag_id          UUID NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (transaction_id, tag_id)
);

CREATE INDEX IF NOT EXISTS idx_tx_tags_tag_id
    ON transaction_tags (tag_id, transaction_id);

-- ============================================================================
-- 8. budgets (category_id nullable for global period budget)
-- ============================================================================
CREATE TABLE IF NOT EXISTS budgets (
    id                      UUID PRIMARY KEY,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category_id             UUID REFERENCES categories(id) ON DELETE RESTRICT,
    period_type             VARCHAR(16) NOT NULL DEFAULT 'monthly'
                            CONSTRAINT chk_budgets_period_type
                            CHECK (period_type IN ('weekly', 'monthly', 'yearly')),
    period_start            DATE NOT NULL,
    limit_cents             BIGINT NOT NULL
                            CONSTRAINT chk_budgets_limit_positive CHECK (limit_cents > 0),
    currency                CHAR(3) NOT NULL DEFAULT 'BRL',
    rollover_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
    alert_threshold_pct     SMALLINT NOT NULL DEFAULT 80
                            CONSTRAINT chk_budgets_alert_threshold_pct
                            CHECK (alert_threshold_pct BETWEEN 1 AND 100),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at              TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_budgets_user_category_period_active
    ON budgets (user_id, category_id, period_type, period_start)
    WHERE category_id IS NOT NULL AND deleted_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_budgets_user_global_period_active
    ON budgets (user_id, period_type, period_start)
    WHERE category_id IS NULL AND deleted_at IS NULL;

-- ============================================================================
-- 9. ai_feedback_events (pgvector semantic memory)
-- ============================================================================
CREATE TABLE IF NOT EXISTS ai_feedback_events (
    id                      UUID PRIMARY KEY,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_id          UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    normalized_description  VARCHAR(255) NOT NULL,
    merchant_name           VARCHAR(160),
    amount_cents            BIGINT NOT NULL
                            CONSTRAINT chk_ai_feedback_amount_positive CHECK (amount_cents > 0),
    transaction_type        VARCHAR(16) NOT NULL
                            CONSTRAINT chk_ai_feedback_transaction_type
                            CHECK (transaction_type IN ('expense', 'income')),
    previous_category_id    UUID REFERENCES categories(id) ON DELETE SET NULL,
    corrected_category_id   UUID NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
    previous_source         VARCHAR(24),
    previous_confidence     NUMERIC(4,3),
    feedback_action         VARCHAR(24) NOT NULL
                            CONSTRAINT chk_ai_feedback_action
                            CHECK (feedback_action IN ('corrected', 'confirmed', 'rule_created')),
    embedding_model         VARCHAR(64) NOT NULL DEFAULT 'text-embedding-3-small',
    embedding               vector(1536),
    suggested_rule_id       UUID REFERENCES categorization_rules(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_feedback_embedding_hnsw
    ON ai_feedback_events USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS idx_ai_feedback_user_merchant
    ON ai_feedback_events (user_id, merchant_name, created_at DESC);

-- ============================================================================
-- 10. idempotency_keys
-- ============================================================================
CREATE TABLE IF NOT EXISTS idempotency_keys (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key             VARCHAR(128) NOT NULL,
    method          VARCHAR(10) NOT NULL,
    path            VARCHAR(255) NOT NULL,
    request_hash    CHAR(64) NOT NULL,
    status_code     SMALLINT NOT NULL,
    response_body   JSONB NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_idempotency_keys_user_key_method_path
    ON idempotency_keys (user_id, key, method, path);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at
    ON idempotency_keys (expires_at);

-- ============================================================================
-- 11. Row-Level Security (RLS) Policies
-- Requires transaction-scoped: SELECT set_config('app.current_user_id', $1, true)
-- ============================================================================
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'accounts',
        'categories',
        'categorization_rules',
        'transactions',
        'tags',
        'transaction_tags',
        'budgets',
        'ai_feedback_events',
        'idempotency_keys'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I_user_isolation ON %I;', tbl, tbl);
        EXECUTE format(
            'CREATE POLICY %I_user_isolation ON %I
                USING (user_id = NULLIF(current_setting(''app.current_user_id'', true), '''')::UUID)
                WITH CHECK (user_id = NULLIF(current_setting(''app.current_user_id'', true), '''')::UUID);',
            tbl,
            tbl
        );
    END LOOP;
END $$;
