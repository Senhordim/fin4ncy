import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { idempotencyKeys } from './schema.js';
import { resolveMigrationDatabaseUrl } from './migrate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DRIZZLE_DIR = path.resolve(__dirname, '../drizzle');
const MIGRATION_PATH = path.join(DRIZZLE_DIR, '0002_rls_force_and_app_role.sql');
const JOURNAL_PATH = path.join(DRIZZLE_DIR, 'meta/_journal.json');

const EXPECTED_RLS_TABLES = [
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
  'ai_messages',
] as const;

describe('Lote 2 — FORCE ROW LEVEL SECURITY, fin4ncy_app role & idempotency_keys.status', () => {
  it('registers 0002_rls_force_and_app_role in drizzle meta/_journal.json', () => {
    expect(fs.existsSync(MIGRATION_PATH)).toBe(true);
    const journal = JSON.parse(fs.readFileSync(JOURNAL_PATH, 'utf8')) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    const entry = journal.entries.find((e) => e.tag === '0002_rls_force_and_app_role');
    expect(entry).toBeDefined();
    expect(entry?.idx).toBe(2);
  });

  it('applies FORCE ROW LEVEL SECURITY to all 12 tenant-scoped tables', () => {
    const sqlText = fs.readFileSync(MIGRATION_PATH, 'utf8');
    expect(sqlText).toMatch(/FORCE ROW LEVEL SECURITY/i);

    for (const table of EXPECTED_RLS_TABLES) {
      expect(sqlText).toContain(`'${table}'`);
    }
  });

  it('creates idempotent fin4ncy_app role with NOBYPASSRLS and least-privilege grants', () => {
    const sqlText = fs.readFileSync(MIGRATION_PATH, 'utf8');
    expect(sqlText).toMatch(/fin4ncy_app/);
    expect(sqlText).toMatch(/LOGIN/i);
    expect(sqlText).toMatch(/NOSUPERUSER/i);
    expect(sqlText).toMatch(/NOCREATEDB/i);
    expect(sqlText).toMatch(/NOCREATEROLE/i);
    expect(sqlText).toMatch(/NOINHERIT/i);
    expect(sqlText).toMatch(/NOBYPASSRLS/i);
    expect(sqlText).toMatch(/GRANT USAGE ON SCHEMA public TO fin4ncy_app/i);
    expect(sqlText).toMatch(
      /GRANT SELECT,\s*INSERT,\s*UPDATE,\s*DELETE ON ALL TABLES IN SCHEMA public TO fin4ncy_app/i,
    );
    expect(sqlText).toMatch(/ALTER DEFAULT PRIVILEGES/i);
  });

  it('adds status column and nullable response columns to idempotency_keys in migration and Drizzle schema', () => {
    const sqlText = fs.readFileSync(MIGRATION_PATH, 'utf8');
    expect(sqlText).toMatch(/ALTER TABLE idempotency_keys/i);
    expect(sqlText).toMatch(/ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed'/i);
    expect(sqlText).toMatch(/in_progress/);
    expect(sqlText).toMatch(/ALTER COLUMN status_code DROP NOT NULL/i);
    expect(sqlText).toMatch(/ALTER COLUMN response_body DROP NOT NULL/i);

    const cols = getTableColumns(idempotencyKeys);
    expect(cols.status).toBeDefined();
    expect(cols.status.name).toBe('status');
    expect(cols.status.notNull).toBe(true);
    expect(cols.statusCode.notNull).toBe(false);
    expect(cols.responseBody.notNull).toBe(false);
  });

  it('prefers DATABASE_MIGRATION_URL over DATABASE_URL in migrate.ts', () => {
    expect(
      resolveMigrationDatabaseUrl({
        DATABASE_MIGRATION_URL: 'postgresql://migrator:pass@db.internal:5432/fin4ncy',
        DATABASE_URL: 'postgresql://fin4ncy_app:pass@db.internal:5432/fin4ncy',
      }),
    ).toBe('postgresql://migrator:pass@db.internal:5432/fin4ncy');

    expect(
      resolveMigrationDatabaseUrl({
        DATABASE_URL: 'postgresql://fin4ncy_app:pass@db.internal:5432/fin4ncy',
      }),
    ).toBe('postgresql://fin4ncy_app:pass@db.internal:5432/fin4ncy');
  });
});
