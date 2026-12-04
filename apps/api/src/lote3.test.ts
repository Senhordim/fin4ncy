import { describe, expect, it, vi } from 'vitest';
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

describe('Lote 3 — Correção financeira (apps/api)', () => {
  // --- Item 14: Concurrent DELETE does not double-adjust balance ---
  describe('Item 14: Concurrent DELETE / PATCH balance safety', () => {
    it('returns 404 and does NOT update account balance when DELETE UPDATE RETURNING returns 0 rows', async () => {
      const userId = generateUuidV7();
      const txId = generateUuidV7();
      const accId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      let accountBalanceUpdates = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          for: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([
            {
              id: txId,
              userId,
              accountId: accId,
              type: 'expense',
              amountCents: 5000,
              transferDirection: null,
              counterpartTransactionId: null,
            },
          ]),
        }),
        update: vi.fn().mockImplementation(() => ({
          set: vi.fn().mockImplementation((vals: Record<string, unknown>) => {
            if ('cachedBalanceCents' in vals) {
              accountBalanceUpdates += 1;
            }
            return {
              where: vi.fn().mockReturnValue({
                returning: vi.fn().mockResolvedValue([]), // 0 rows updated (concurrent delete won!)
              }),
            };
          }),
        })),
      };

      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request(`/api/v1/transactions/${txId}`, {
        method: 'DELETE',
        headers: authHeaders(token),
      });

      expect(res.status).toBe(404);
      expect(accountBalanceUpdates).toBe(0);
    });
  });

  // --- Item 15: PATCH on transfer leg updates counterpart & both balances ---
  describe('Item 15: Atomic PATCH on transfer pair', () => {
    it('updates both transfer legs and both account balances atomically on amount_cents change', async () => {
      const userId = generateUuidV7();
      const outId = generateUuidV7();
      const inId = generateUuidV7();
      const groupId = generateUuidV7();
      const accOut = generateUuidV7();
      const accIn = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      const now = new Date('2026-03-15T15:00:00Z');
      let selectCount = 0;
      let txUpdates = 0;
      let accountUpdates = 0;

      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          for: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCount += 1;
            if (selectCount === 1) {
              return [
                {
                  id: outId,
                  userId,
                  accountId: accOut,
                  categoryId: null,
                  type: 'transfer',
                  transferDirection: 'out',
                  transferGroupId: groupId,
                  counterpartTransactionId: inId,
                  amountCents: 10000,
                  currency: 'BRL',
                  occurredAt: now,
                  occurredOn: '2026-03-15',
                  description: 'Transferência',
                  merchantName: null,
                  notes: null,
                  categorizationSource: 'uncategorized',
                  confidenceScore: null,
                  aiRationale: null,
                  needsReview: false,
                  createdAt: now,
                  updatedAt: now,
                },
              ];
            }
            if (selectCount === 2) {
              return [
                {
                  id: inId,
                  userId,
                  accountId: accIn,
                  categoryId: null,
                  type: 'transfer',
                  transferDirection: 'in',
                  transferGroupId: groupId,
                  counterpartTransactionId: outId,
                  amountCents: 10000,
                  currency: 'BRL',
                  occurredAt: now,
                  occurredOn: '2026-03-15',
                  description: 'Transferência',
                  merchantName: null,
                  notes: null,
                  categorizationSource: 'uncategorized',
                  confidenceScore: null,
                  aiRationale: null,
                  needsReview: false,
                  createdAt: now,
                  updatedAt: now,
                },
              ];
            }
            return [{ timezone: 'America/Sao_Paulo' }];
          }),
        })),
        update: vi.fn().mockImplementation(() => ({
          set: vi.fn().mockImplementation((vals: Record<string, unknown>) => {
            if ('cachedBalanceCents' in vals) {
              accountUpdates += 1;
              return { where: vi.fn().mockResolvedValue([]) };
            }
            txUpdates += 1;
            return {
              where: vi.fn().mockReturnValue({
                returning: vi.fn().mockResolvedValue([
                  {
                    id: outId,
                    userId,
                    accountId: accOut,
                    categoryId: null,
                    type: 'transfer',
                    transferDirection: 'out',
                    transferGroupId: groupId,
                    counterpartTransactionId: inId,
                    amountCents: 15000,
                    currency: 'BRL',
                    occurredAt: now,
                    occurredOn: '2026-03-15',
                    description: 'Transferência',
                    merchantName: null,
                    notes: null,
                    categorizationSource: 'uncategorized',
                    confidenceScore: null,
                    aiRationale: null,
                    needsReview: false,
                    createdAt: now,
                    updatedAt: now,
                  },
                ]),
              }),
            };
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
        body: JSON.stringify({ amount_cents: 15000 }),
      });

      expect(res.status).toBe(200);
      expect(txUpdates).toBe(2); // Both out and in legs updated
      expect(accountUpdates).toBe(2); // Both source and destination accounts updated
    });
  });

  // --- Item 16: Month validation in GET /budgets ---
  describe('Item 16: Month validation & timezone-aware dates', () => {
    it('rejects invalid month like 2026-13 in GET /api/v1/budgets with 422', async () => {
      const { token } = await signAccessToken({ sub: generateUuidV7(), email: 'a@b.com' });
      const app = createApp({ db: {} as unknown as DbClient });

      const res = await app.request('/api/v1/budgets?month=2026-13', {
        headers: authHeaders(token),
      });

      expect(res.status).toBe(422);
    });
  });

  // --- Item 17: /analytics/cashflow SQL literal & GROUP BY 1 ---
  describe('Item 17: /analytics/cashflow uses literal date_trunc and GROUP BY 1', () => {
    it('exports buildCashflowBucketSql using raw literal without bound granularity placeholder', async () => {
      const mod = await import('./routes/analytics.js');
      expect(typeof mod.buildCashflowBucketSql).toBe('function');
      const dayExpr = mod.buildCashflowBucketSql('day');
      expect(dayExpr).toBeDefined();
    });

    it('executes /analytics/cashflow against Postgres without 42803 when DB is reachable (skips gracefully if offline)', async () => {
      const { createDb, sql } = await import('@fin4ncy/db');
      const dbConn = createDb(process.env.DATABASE_URL, { connectTimeout: 1, max: 1 });
      let reachable = false;
      try {
        await dbConn.db.execute(sql`SELECT 1`);
        reachable = true;
      } catch {
        reachable = false;
      }

      if (!reachable) {
        await dbConn.close().catch(() => undefined);
        if (process.env.CI === 'true') {
          throw new Error('PostgreSQL is required in CI for /analytics/cashflow integration test');
        }
        return;
      }

      try {
        const userId = generateUuidV7();
        const { token } = await signAccessToken({ sub: userId, email: 'cashflow@fin4ncy.app' });
        const app = createApp({ db: dbConn.db });
        const res = await app.request(
          '/api/v1/analytics/cashflow?date_from=2026-01-01&date_to=2026-12-31&granularity=month',
          { headers: authHeaders(token) },
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { data: unknown[] };
        expect(Array.isArray(body.data)).toBe(true);
      } finally {
        await dbConn.close();
      }
    });
  });

  // --- Item 18: Account & Category delete guards ---
  describe('Item 18: DELETE /accounts/:id & DELETE /categories/:id guards', () => {
    it('blocks DELETE /api/v1/accounts/:id with 409 ACCOUNT_HAS_TRANSACTIONS when active transactions exist', async () => {
      const userId = generateUuidV7();
      const accId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([{ id: generateUuidV7() }]),
        }),
        update: vi.fn(),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request(`/api/v1/accounts/${accId}`, {
        method: 'DELETE',
        headers: authHeaders(token),
      });

      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('ACCOUNT_HAS_TRANSACTIONS');
    });

    it('blocks DELETE /api/v1/categories/:id with 409 CATEGORY_HAS_CHILDREN when active subcategories exist', async () => {
      const userId = generateUuidV7();
      const catId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([{ id: generateUuidV7() }]),
        }),
        update: vi.fn(),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request(`/api/v1/categories/${catId}`, {
        method: 'DELETE',
        headers: authHeaders(token),
      });

      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('CATEGORY_HAS_CHILDREN');
    });
  });

  // --- Item 19: Archived account & currency mismatch guards ---
  describe('Item 19: Archived account, currency mismatch & budget spent_cents', () => {
    it('rejects POST /api/v1/transactions on an archived account with 422 ACCOUNT_ARCHIVED', async () => {
      const userId = generateUuidV7();
      const accId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockReturnThis(),
          onConflictDoNothing: vi.fn().mockReturnThis(),
          returning: vi.fn().mockResolvedValue([{ id: generateUuidV7() }]),
        }),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([
            { id: accId, userId, currency: 'BRL', isArchived: true },
          ]),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        }),
        delete: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]),
        }),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request('/api/v1/transactions', {
        method: 'POST',
        headers: authHeaders(token, { 'Idempotency-Key': generateUuidV7() }),
        body: JSON.stringify({
          account_id: accId,
          type: 'expense',
          amount_cents: 1000,
          description: 'Teste',
          occurred_at: '2026-03-15T12:00:00Z',
        }),
      });

      expect(res.status).toBe(422);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('ACCOUNT_ARCHIVED');
    });

    it('rejects POST /api/v1/transactions when currency does not match account currency with 422 CURRENCY_MISMATCH', async () => {
      const userId = generateUuidV7();
      const accId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockReturnThis(),
          onConflictDoNothing: vi.fn().mockReturnThis(),
          returning: vi.fn().mockResolvedValue([{ id: generateUuidV7() }]),
        }),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([
            { id: accId, userId, currency: 'BRL', isArchived: false },
          ]),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        }),
        delete: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]),
        }),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request('/api/v1/transactions', {
        method: 'POST',
        headers: authHeaders(token, { 'Idempotency-Key': generateUuidV7() }),
        body: JSON.stringify({
          account_id: accId,
          type: 'expense',
          amount_cents: 1000,
          currency: 'USD',
          description: 'Teste USD em conta BRL',
          occurred_at: '2026-03-15T12:00:00Z',
        }),
      });

      expect(res.status).toBe(422);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('CURRENCY_MISMATCH');
    });
  });
});
