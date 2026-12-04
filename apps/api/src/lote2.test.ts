import { describe, expect, it, vi } from 'vitest';
import type { DbClient } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { createApp } from './app.js';
import { signAccessToken } from './lib/jwt.js';
import { resolveRateLimitKey } from './middleware/rate-limit.js';

const mockDb = {} as unknown as DbClient;

function makeAuthHeaders(token: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

describe('Lote 2 — Isolamento entre usuários & Segurança (apps/api)', () => {
  // --- Item 9: IDOR / Foreign ID ownership checks ---
  describe('Item 9: Foreign ID ownership & category kind validation', () => {
    it('exports ownership helpers that reject unowned accounts, categories, mismatched kind, and unowned tags', async () => {
      const ownership = await import('./lib/ownership.js');
      const userId = generateUuidV7();
      const otherCatId = generateUuidV7();
      const incomeCatId = generateUuidV7();

      // Mock tx returning empty rows (foreign/unowned resource)
      const emptyChain = {
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue([]),
      };
      const emptyTx = { select: vi.fn().mockReturnValue(emptyChain) } as never;

      await expect(ownership.assertOwnedAccount(emptyTx, userId, generateUuidV7())).rejects.toThrow();
      await expect(ownership.assertOwnedCategory(emptyTx, userId, otherCatId, 'expense')).rejects.toThrow();

      // Mock tx returning income category when expense is expected
      const incomeChain = {
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue([{ id: incomeCatId, kind: 'income' }]),
      };
      const incomeTx = { select: vi.fn().mockReturnValue(incomeChain) } as never;
      await expect(
        ownership.assertOwnedCategory(incomeTx, userId, incomeCatId, 'expense'),
      ).rejects.toMatchObject({ status: 422, code: 'CATEGORY_KIND_MISMATCH' });

      // Mock tx returning only 1 of 2 requested tags
      const tagA = generateUuidV7();
      const tagB = generateUuidV7();
      const partialTagChain = {
        from: vi.fn().mockReturnThis(),
        where: vi.fn().mockResolvedValue([{ id: tagA }]),
      };
      const partialTagTx = { select: vi.fn().mockReturnValue(partialTagChain) } as never;
      await expect(ownership.assertOwnedTags(partialTagTx, userId, [tagA, tagB])).rejects.toThrow();
    });
  });

  // --- Item 11: Refresh token rotation race & logout family revocation ---
  describe('Item 11: Atomic refresh rotation & family revocation', () => {
    it('revokes entire token family when atomic UPDATE returns 0 rows (concurrent refresh reuse)', async () => {
      const userId = generateUuidV7();
      const tokenId = generateUuidV7();
      const familyId = generateUuidV7();
      const updateWhereSpy = vi.fn().mockResolvedValue([]);

      let updateCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([
            {
              id: tokenId,
              userId,
              familyId,
              expiresAt: new Date(Date.now() + 60_000),
              revokedAt: null,
            },
          ]),
        }),
        update: vi.fn().mockImplementation(() => {
          updateCall += 1;
          if (updateCall === 1) {
            // Atomic claim UPDATE ... WHERE id = $1 AND revoked_at IS NULL RETURNING * -> returns 0 rows (race lost!)
            return {
              set: vi.fn().mockReturnThis(),
              where: vi.fn().mockReturnThis(),
              returning: vi.fn().mockResolvedValue([]),
            };
          }
          // Second update must revoke entire family
          return {
            set: vi.fn().mockReturnThis(),
            where: updateWhereSpy,
          };
        }),
      };

      const fakeDb = {
        select: fakeTx.select,
        update: fakeTx.update,
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request('/api/v1/auth/refresh', {
        method: 'POST',
        headers: {
          Cookie: 'fin4ncy_refresh=raw-concurrent-token',
          'X-Requested-With': 'fin4ncy-web',
          Origin: 'http://localhost:5173',
        },
      });

      expect(res.status).toBe(401);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('TOKEN_REUSE_DETECTED');
      expect(updateWhereSpy).toHaveBeenCalledTimes(1);
    });
  });

  // --- Item 12: Idempotency atomic reservation & mandatory header ---
  describe('Item 12: Mandatory Idempotency-Key & atomic in_progress reservation', () => {
    it('returns 400 when Idempotency-Key header is missing on POST /api/v1/transactions', async () => {
      const { token } = await signAccessToken({ sub: generateUuidV7(), email: 'a@b.com' });
      const app = createApp({ db: mockDb });

      const res = await app.request('/api/v1/transactions', {
        method: 'POST',
        headers: makeAuthHeaders(token),
        body: JSON.stringify({
          account_id: generateUuidV7(),
          type: 'expense',
          amount_cents: 1500,
          description: 'Café',
          occurred_at: new Date().toISOString(),
        }),
      });

      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    it('returns 400 when Idempotency-Key header is missing on POST /api/v1/transactions/quick', async () => {
      const { token } = await signAccessToken({ sub: generateUuidV7(), email: 'a@b.com' });
      const app = createApp({ db: mockDb });

      const res = await app.request('/api/v1/transactions/quick', {
        method: 'POST',
        headers: makeAuthHeaders(token),
        body: JSON.stringify({ text: 'gastei 15 reais no café' }),
      });

      expect(res.status).toBe(400);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    });

    it('returns 409 IDEMPOTENCY_IN_PROGRESS when concurrent request hits existing in_progress reservation', async () => {
      const userId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        // Atomic INSERT ... ON CONFLICT DO NOTHING RETURNING -> returns [] (conflict!)
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockReturnThis(),
          onConflictDoNothing: vi.fn().mockReturnThis(),
          returning: vi.fn().mockResolvedValue([]),
        }),
        // Reclaim UPDATE returns [] because reservation is still fresh (<60s)
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnValue({
            returning: vi.fn().mockResolvedValue([]),
          }),
        }),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([
            {
              id: generateUuidV7(),
              status: 'in_progress',
              requestHash: 'any',
              statusCode: null,
              responseBody: null,
            },
          ]),
        }),
      };

      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const app = createApp({ db: fakeDb });
      const res = await app.request('/api/v1/transactions/quick', {
        method: 'POST',
        headers: makeAuthHeaders(token, { 'Idempotency-Key': generateUuidV7() }),
        body: JSON.stringify({ text: 'gastei 15 reais no café' }),
      });

      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('IDEMPOTENCY_IN_PROGRESS');
    });
  });

  // --- Item 13: Origin/Referer, x-request-id sanitization, rate-limit key ---
  describe('Item 13: Origin/Referer check, x-request-id sanitization & rate-limit IP trust', () => {
    it('rejects disallowed Origin on POST /api/v1/auth/refresh with 403', async () => {
      const app = createApp({ db: mockDb });
      const res = await app.request('/api/v1/auth/refresh', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fin4ncy-web',
          Origin: 'https://evil.example.com',
        },
      });

      expect(res.status).toBe(403);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('ORIGIN_NOT_ALLOWED');
    });

    it('sanitizes invalid/oversized x-request-id headers and generates a fresh UUIDv7', async () => {
      const app = createApp({ db: mockDb });
      const maliciousHeader = 'bad<script>alert(1)</script>' + 'a'.repeat(150);
      const res = await app.request('/health/live', {
        headers: { 'x-request-id': maliciousHeader },
      });

      expect(res.status).toBe(200);
      const traceId = res.headers.get('x-trace-id') ?? '';
      expect(traceId.length).toBeLessThanOrEqual(128);
      expect(traceId).not.toContain('<script>');
      expect(/^[a-zA-Z0-9._-]+$/.test(traceId)).toBe(true);
    });

    it('ignores spoofable x-forwarded-for and trusts only userId or fly-client-ip in rate limiter', () => {
      const keyWithXffOnly = resolveRateLimitKey({
        keyPrefix: 'auth',
        userId: undefined,
        flyClientIp: undefined,
      });
      expect(keyWithXffOnly).toBe('auth:unknown');

      const keyWithFlyIp = resolveRateLimitKey({
        keyPrefix: 'auth',
        userId: undefined,
        flyClientIp: '203.0.113.10',
      });
      expect(keyWithFlyIp).toBe('auth:203.0.113.10');

      const keyWithUser = resolveRateLimitKey({
        keyPrefix: 'api',
        userId: 'user-123',
        flyClientIp: '203.0.113.10',
      });
      expect(keyWithUser).toBe('api:user-123');
    });
  });
});
