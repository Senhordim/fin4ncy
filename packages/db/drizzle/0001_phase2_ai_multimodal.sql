-- fin4ncy Phase 2 Migration — Multimodal AI Imports & Financial Copilot
-- Tables: import_jobs, ai_conversations, ai_messages + composite indexes + RLS

-- ============================================================================
-- 1. import_jobs
-- ============================================================================
CREATE TABLE IF NOT EXISTS import_jobs (
    id                  UUID PRIMARY KEY,
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    job_type            VARCHAR(16) NOT NULL
                        CONSTRAINT chk_import_jobs_job_type
                        CHECK (job_type IN ('receipt', 'csv', 'ofx', 'pdf')),
    status              VARCHAR(24) NOT NULL DEFAULT 'pending'
                        CONSTRAINT chk_import_jobs_status
                        CHECK (status IN ('pending', 'processing', 'ready_for_review', 'confirmed', 'failed')),
    file_key            TEXT,
    file_mime           VARCHAR(128),
    original_filename   VARCHAR(255),
    extracted_drafts    JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_message       TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_import_jobs_user_status_created
    ON import_jobs (user_id, status, created_at DESC);

-- ============================================================================
-- 2. ai_conversations
-- ============================================================================
CREATE TABLE IF NOT EXISTS ai_conversations (
    id          UUID PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       VARCHAR(160),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_updated
    ON ai_conversations (user_id, updated_at DESC)
    WHERE deleted_at IS NULL;

-- ============================================================================
-- 3. ai_messages
-- ============================================================================
CREATE TABLE IF NOT EXISTS ai_messages (
    id                  UUID PRIMARY KEY,
    conversation_id     UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role                VARCHAR(16) NOT NULL
                        CONSTRAINT chk_ai_messages_role
                        CHECK (role IN ('user', 'assistant', 'tool')),
    content             TEXT NOT NULL,
    tool_calls          JSONB,
    citations           JSONB NOT NULL DEFAULT '[]'::jsonb,
    model               VARCHAR(64),
    prompt_tokens       INT,
    completion_tokens   INT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_user_conv_created
    ON ai_messages (user_id, conversation_id, created_at ASC);

-- ============================================================================
-- 4. Row-Level Security (RLS) Policies
-- ============================================================================
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'import_jobs',
        'ai_conversations',
        'ai_messages'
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
