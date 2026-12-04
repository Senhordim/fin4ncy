import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbClient } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { createApp } from './app.js';
import { signAccessToken } from './lib/jwt.js';

function authHeaders(token: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

describe('Lote B1 — API / DB / RLS / Financeiro (apps/api)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // --- Item 10: migrate.ts prefers DATABASE_MIGRATION_URL over DATABASE_URL ---
  describe('Item 10: infra/db/migrate.ts resolves DATABASE_MIGRATION_URL ?? DATABASE_URL', () => {
    it('exports resolveMigrationDatabaseUrl preferring DATABASE_MIGRATION_URL', async () => {
      const mod = (await import('./infra/db/migrate.js')) as {
        resolveMigrationDatabaseUrl?: (env?: NodeJS.ProcessEnv) => string | undefined;
      };
      expect(typeof mod.resolveMigrationDatabaseUrl).toBe('function');
      expect(
        mod.resolveMigrationDatabaseUrl?.({
          DATABASE_MIGRATION_URL: 'postgresql://migrator:pass@db:5432/fin4ncy',
          DATABASE_URL: 'postgresql://fin4ncy_app:pass@db:5432/fin4ncy',
        }),
      ).toBe('postgresql://migrator:pass@db:5432/fin4ncy');
      expect(
        mod.resolveMigrationDatabaseUrl?.({
          DATABASE_URL: 'postgresql://fin4ncy_app:pass@db:5432/fin4ncy',
        }),
      ).toBe('postgresql://fin4ncy_app:pass@db:5432/fin4ncy');
    });
  });

  // --- Item 16: budgets rejects invalid calendar date 2026-02-30 with 422 (never 500) ---
  describe('Item 16: budgets calendar date validation & imports/confirm currency/archived checks', () => {
    it('returns 422 (never 500) when POST /api/v1/budgets receives invalid calendar date 2026-02-30', async () => {
      const { token } = await signAccessToken({ sub: generateUuidV7(), email: 'a@b.com' });
      const app = createApp({ db: {} as unknown as DbClient });

      const res = await app.request('/api/v1/budgets', {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({
          period_start: '2026-02-30',
          limit_cents: 50000,
        }),
      });

      expect(res.status).toBe(422);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
    });

    it('rejects POST /api/v1/imports/:id/confirm when destination account is archived (422 ACCOUNT_ARCHIVED)', async () => {
      const userId = generateUuidV7();
      const jobId = generateUuidV7();
      const accId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      let selectCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          for: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCall += 1;
            if (selectCall === 1) {
              return [
                {
                  id: jobId,
                  userId,
                  status: 'ready_for_review',
                  extractedDrafts: [
                    {
                      description: 'Padaria',
                      amount_cents: 2500,
                      currency: 'BRL',
                      type: 'expense',
                      occurred_at: '2026-03-15T12:00:00Z',
                      account_id: accId,
                      overall_confidence: 0.9,
                      uncertain_fields: [],
                    },
                  ],
                },
              ];
            }
            if (selectCall === 2) {
              return [{ timezone: 'America/Sao_Paulo' }];
            }
            return [{ id: accId, userId, currency: 'BRL', isArchived: true }];
          }),
        })),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request(`/api/v1/imports/${jobId}/confirm`, {
        method: 'POST',
        headers: authHeaders(token),
        body: JSON.stringify({ account_id: accId }),
      });

      expect(res.status).toBe(422);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('ACCOUNT_ARCHIVED');
    });
  });

  // --- Item 15: PATCH on transfer leg with missing/deleted counterpart returns 409 TRANSFER_PAIR_BROKEN ---
  describe('Item 15: Broken transfer pair rejected on PATCH', () => {
    it('returns 409 TRANSFER_PAIR_BROKEN when transfer counterpart is missing or deleted', async () => {
      const userId = generateUuidV7();
      const outId = generateUuidV7();
      const missingInId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      let selectCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          for: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCall += 1;
            if (selectCall === 1) {
              return [
                {
                  id: outId,
                  userId,
                  accountId: generateUuidV7(),
                  type: 'transfer',
                  transferDirection: 'out',
                  transferGroupId: generateUuidV7(),
                  counterpartTransactionId: missingInId,
                  amountCents: 10000,
                },
              ];
            }
            // Counterpart missing/deleted
            return [];
          }),
        })),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request(`/api/v1/transactions/${outId}`, {
        method: 'PATCH',
        headers: authHeaders(token),
        body: JSON.stringify({ amount_cents: 12000 }),
      });

      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('TRANSFER_PAIR_BROKEN');
    });
  });

  // --- Item 20: Inline OCR failure marks import_job as failed & returns RFC 7807 ---
  describe('Item 20: Inline OCR failure marks import_jobs as failed', () => {
    it('marks import_job status=failed with errorMessage and returns 502 RFC 7807 when extractReceiptDraft throws', async () => {
      const userId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      vi.doMock('./modules/ai/index.js', async () => {
        const actual = await vi.importActual<typeof import('./modules/ai/index.js')>(
          './modules/ai/index.js',
        );
        return {
          ...actual,
          extractReceiptDraft: vi.fn(async () => {
            throw new Error('Vision provider timeout');
          }),
        };
      });

      let markedFailed = false;
      const now = new Date();
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockReturnThis(),
          returning: vi.fn().mockResolvedValue([
            {
              id: generateUuidV7(),
              userId,
              jobType: 'receipt',
              status: 'pending',
              fileKey: 'tmp/test.jpg',
              fileMime: 'image/jpeg',
              originalFilename: 'receipt.jpg',
              extractedDrafts: [],
              errorMessage: null,
              createdAt: now,
              updatedAt: now,
              confirmedAt: null,
            },
          ]),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockImplementation((vals: { status?: string }) => {
            if (vals.status === 'failed') markedFailed = true;
            return {
              where: vi.fn().mockReturnValue({
                returning: vi.fn().mockResolvedValue([]),
              }),
            };
          }),
        }),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const form = new FormData();
      form.append('file', new Blob([validJpeg], { type: 'image/jpeg' }), 'receipt.jpg');

      const { createApp: createFreshApp } = await import('./app.js');
      const app = createFreshApp({ db: fakeDb });

      const res = await app.request('/api/v1/imports/receipts', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });

      expect(markedFailed).toBe(true);
      expect(res.status).toBe(502);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('RECEIPT_OCR_FAILED');
    });
  });

  // --- Minor: PATCH /categorization-rules/:id checks category kind compatibility ---
  describe('PATCH /categorization-rules/:id validates category kind compatibility', () => {
    it('rejects PATCH /api/v1/categorization-rules/:id when category kind mismatches rule transactionType', async () => {
      const userId = generateUuidV7();
      const ruleId = generateUuidV7();
      const incomeCatId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      let selectCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCall += 1;
            if (selectCall === 1) {
              // Existing rule is for 'expense'
              return [{ id: ruleId, userId, transactionType: 'expense' }];
            }
            // Category being patched is 'income' -> mismatch!
            return [{ id: incomeCatId, userId, kind: 'income' }];
          }),
        })),
        update: vi.fn(),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request(`/api/v1/categorization-rules/${ruleId}`, {
        method: 'PATCH',
        headers: authHeaders(token),
        body: JSON.stringify({ category_id: incomeCatId }),
      });

      expect(res.status).toBe(422);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('CATEGORY_KIND_MISMATCH');
    });
  });

  // --- Item 28: Real Postgres RLS integration test as fin4ncy_app role ---
  describe('Item 28: Real Postgres RLS isolation as fin4ncy_app across /parse, /quick, imports/confirm, and Copilot', () => {
    it('enforces RLS isolation for 2 users under fin4ncy_app role (fails in CI if Postgres is unreachable)', async () => {
      const { accounts, aiConversations, createDb, importJobs, sql, users } = await import('@fin4ncy/db');
      const ownerConn = createDb(process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL, {
        connectTimeout: 1,
        max: 2,
      });

      let reachable = false;
      try {
        await ownerConn.db.execute(sql`SELECT 1`);
        reachable = true;
      } catch {
        reachable = false;
      }

      if (!reachable) {
        await ownerConn.close().catch(() => undefined);
        if (process.env.CI === 'true') {
          throw new Error('PostgreSQL is required in CI for fin4ncy_app RLS integration test');
        }
        return;
      }

      const appUrl = process.env.DATABASE_APP_URL;
      const appConn = appUrl ? createDb(appUrl, { connectTimeout: 2, max: 2 }) : ownerConn;

      const userA = generateUuidV7();
      const userB = generateUuidV7();
      const accA = generateUuidV7();
      const accB = generateUuidV7();
      const convA = generateUuidV7();
      const jobA = generateUuidV7();

      try {
        await ownerConn.db.insert(users).values([
          { id: userA, email: `rls-a-${userA}@fin4ncy.test`, fullName: 'User A' },
          { id: userB, email: `rls-b-${userB}@fin4ncy.test`, fullName: 'User B' },
        ]);

        await ownerConn.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.current_user_id', ${userA}, true)`);
          await tx.insert(accounts).values({
            id: accA,
            userId: userA,
            name: 'Conta A',
            type: 'checking',
            currency: 'BRL',
            initialBalanceCents: 100000,
            cachedBalanceCents: 100000,
          });
          await tx.insert(aiConversations).values({
            id: convA,
            userId: userA,
            title: 'Conversa Privada A',
          });
          await tx.insert(importJobs).values({
            id: jobA,
            userId: userA,
            jobType: 'receipt',
            status: 'ready_for_review',
            extractedDrafts: [
              {
                description: 'Mercado A',
                amount_cents: 4500,
                currency: 'BRL',
                type: 'expense',
                occurred_at: '2026-03-15T15:00:00.000Z',
                account_id: accA,
                overall_confidence: 0.95,
                uncertain_fields: [],
              },
            ],
          });
        });

        await ownerConn.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('app.current_user_id', ${userB}, true)`);
          await tx.insert(accounts).values({
            id: accB,
            userId: userB,
            name: 'Conta B',
            type: 'checking',
            currency: 'BRL',
            initialBalanceCents: 50000,
            cachedBalanceCents: 50000,
          });
        });

        const { token: tokenA } = await signAccessToken({ sub: userA, email: `rls-a-${userA}@fin4ncy.test` });
        const { token: tokenB } = await signAccessToken({ sub: userB, email: `rls-b-${userB}@fin4ncy.test` });
        const app = createApp({ db: appConn.db });

        // 1. /parse works for User A under RLS
        const parseRes = await app.request('/api/v1/transactions/parse', {
          method: 'POST',
          headers: authHeaders(tokenA),
          body: JSON.stringify({ text: 'gastei 20 reais na padaria' }),
        });
        expect(parseRes.status).toBe(200);

        // 2. /quick works for User A under RLS
        const quickRes = await app.request('/api/v1/transactions/quick', {
          method: 'POST',
          headers: authHeaders(tokenA, { 'Idempotency-Key': generateUuidV7() }),
          body: JSON.stringify({ text: 'gastei 30 reais no uber', account_id: accA }),
        });
        expect([200, 201]).toContain(quickRes.status);

        // 3. User B CANNOT confirm User A's import job (404 under RLS)
        const confirmByB = await app.request(`/api/v1/imports/${jobA}/confirm`, {
          method: 'POST',
          headers: authHeaders(tokenB),
          body: JSON.stringify({ account_id: accB }),
        });
        expect(confirmByB.status).toBe(404);

        // 4. User A CAN confirm User A's import job (200)
        const confirmByA = await app.request(`/api/v1/imports/${jobA}/confirm`, {
          method: 'POST',
          headers: authHeaders(tokenA),
          body: JSON.stringify({ account_id: accA }),
        });
        expect(confirmByA.status).toBe(200);

        // 5. User B CANNOT send message to User A's Copilot conversation (404 under RLS)
        const copilotByB = await app.request(`/api/v1/ai/conversations/${convA}/messages`, {
          method: 'POST',
          headers: authHeaders(tokenB),
          body: JSON.stringify({ content: 'Me diga o saldo do usuário A' }),
        });
        expect(copilotByB.status).toBe(404);
      } finally {
        await ownerConn.db.execute(sql`DELETE FROM users WHERE id IN (${userA}::uuid, ${userB}::uuid)`);
        if (appConn !== ownerConn) {
          await appConn.close();
        }
        await ownerConn.close();
      }
    });
  });
});
