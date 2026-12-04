-- fin4ncy Lote 2 Migration — FORCE ROW LEVEL SECURITY, fin4ncy_app role & idempotency_keys.status
-- Fixes Item 10 (RLS enforcement for non-owner app role + FORCE RLS) and Item 12 (atomic idempotency reservation)

-- ============================================================================
-- 1. FORCE ROW LEVEL SECURITY on all 12 tenant-scoped tables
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
        'idempotency_keys',
        'import_jobs',
        'ai_conversations',
        'ai_messages'
    ]
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    END LOOP;
END $$;

-- ============================================================================
-- 2. Dedicated least-privilege application role (distinct from migrator/owner)
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fin4ncy_app') THEN
        CREATE ROLE fin4ncy_app
            LOGIN
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOBYPASSRLS;
    ELSE
        ALTER ROLE fin4ncy_app
            LOGIN
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOBYPASSRLS;
    END IF;
END $$;

GRANT USAGE ON SCHEMA public TO fin4ncy_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fin4ncy_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fin4ncy_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fin4ncy_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO fin4ncy_app;

-- ============================================================================
-- 3. Atomic Idempotency-Key reservation support (Item 12)
-- ============================================================================
ALTER TABLE idempotency_keys
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_idempotency_keys_status'
          AND conrelid = 'idempotency_keys'::regclass
    ) THEN
        ALTER TABLE idempotency_keys
            ADD CONSTRAINT chk_idempotency_keys_status
            CHECK (status IN ('in_progress', 'completed'));
    END IF;
END $$;

ALTER TABLE idempotency_keys
    ALTER COLUMN status_code DROP NOT NULL;

ALTER TABLE idempotency_keys
    ALTER COLUMN response_body DROP NOT NULL;
