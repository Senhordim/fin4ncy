import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbClient } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { signAccessToken } from './lib/jwt.js';

function authHeaders(token: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

describe('Lote A — Regressões A.1, A.4 e A.8 (apps/api)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // --- A.1: /parse, /quick and inline OCR pass runDb with withUserContext ---
  describe('A.1: runDb (withUserContext) passed to parseTransactionText and extractReceiptDraft', () => {
    it('passes runDb to parseTransactionText in POST /api/v1/transactions/parse', async () => {
      const userId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      let receivedRunDb: unknown;
      vi.doMock('./modules/ai/index.js', async () => {
        const actual = await vi.importActual<typeof import('./modules/ai/index.js')>(
          './modules/ai/index.js',
        );
        return {
          ...actual,
          parseTransactionText: vi.fn(async (_db: unknown, input: { runDb?: unknown }) => {
            receivedRunDb = input.runDb;
            return {
              description: 'Café',
              amount_cents: 1500,
              currency: 'BRL',
              type: 'expense',
              occurred_at: '2026-03-15T12:00:00.000Z',
              overall_confidence: 0.9,
              uncertain_fields: [],
            };
          }),
        };
      });

      const { createApp } = await import('./app.js');
      const app = createApp({ db: {} as unknown as DbClient });

      const res = await app.request('/api/v1/transactions/parse', {
        method: 'POST',
        headers: authHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text: 'gastei 15 reais no café' }),
      });

      expect(res.status).toBe(200);
      expect(typeof receivedRunDb).toBe('function');
    });

    it('passes runDb to extractReceiptDraft in POST /api/v1/imports/receipts inline mode', async () => {
      const userId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      let receivedRunDb: unknown;
      vi.doMock('./modules/ai/index.js', async () => {
        const actual = await vi.importActual<typeof import('./modules/ai/index.js')>(
          './modules/ai/index.js',
        );
        return {
          ...actual,
          extractReceiptDraft: vi.fn(async (_db: unknown, input: { runDb?: unknown }) => {
            receivedRunDb = input.runDb;
            return [];
          }),
        };
      });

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
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          returning: vi.fn().mockResolvedValue([
            {
              id: generateUuidV7(),
              userId,
              jobType: 'receipt',
              status: 'ready_for_review',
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
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      // Minimal valid JPEG magic bytes (FF D8 FF E0)
      const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const form = new FormData();
      form.append('file', new Blob([validJpeg], { type: 'image/jpeg' }), 'receipt.jpg');

      const { createApp } = await import('./app.js');
      const app = createApp({ db: fakeDb });

      const res = await app.request('/api/v1/imports/receipts', {
        method: 'POST',
        headers: authHeaders(token),
        body: form,
      });

      expect(res.status).toBe(202);
      expect(typeof receivedRunDb).toBe('function');
    });
  });

  // --- A.4: Copilot SSE does NOT emit done or persist on abort, empty content, or rateLimited ---
  describe('A.4: Copilot SSE abort / empty / rateLimited handling', () => {
    it('does NOT persist or emit done when streamCopilotReply returns rateLimited: true', async () => {
      const userId = generateUuidV7();
      const convId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      vi.doMock('./modules/ai/index.js', async () => {
        const actual = await vi.importActual<typeof import('./modules/ai/index.js')>(
          './modules/ai/index.js',
        );
        return {
          ...actual,
          streamCopilotReply: vi.fn(
            async (
              _db: unknown,
              _input: unknown,
              emit: (ev: { event: string; data: unknown }) => Promise<void> | void,
            ) => {
              await emit({
                event: 'error',
                data: { code: 'RATE_LIMIT_EXCEEDED', message: 'Limite atingido', retryable: true },
              });
              return {
                content: '',
                citations: [],
                toolCalls: [],
                model: 'rate-limit',
                rateLimited: true,
              };
            },
          ),
        };
      });

      let assistantInserted = false;
      let selectCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCall += 1;
            return selectCall === 1 ? [{ id: convId, userId, title: 'Chat' }] : [];
          }),
        })),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((vals: { role?: string }) => {
            if (vals.role === 'assistant') assistantInserted = true;
            return Promise.resolve([]);
          }),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        }),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const { createApp } = await import('./app.js');
      const app = createApp({ db: fakeDb });

      const res = await app.request(`/api/v1/ai/conversations/${convId}/messages`, {
        method: 'POST',
        headers: authHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ content: 'Oi' }),
      });

      expect(res.status).toBe(200);
      const sseText = await res.text();
      expect(assistantInserted).toBe(false);
      expect(sseText).toContain('event: error');
      expect(sseText).not.toContain('event: done');
    });

    it('does NOT persist or emit done when streamCopilotReply returns aborted: true or empty content', async () => {
      const userId = generateUuidV7();
      const convId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      vi.doMock('./modules/ai/index.js', async () => {
        const actual = await vi.importActual<typeof import('./modules/ai/index.js')>(
          './modules/ai/index.js',
        );
        return {
          ...actual,
          streamCopilotReply: vi.fn(async () => ({
            content: '   ',
            citations: [],
            toolCalls: [],
            model: 'DeepSeek-V4.1-Flash-1017',
            aborted: true,
          })),
        };
      });

      let assistantInserted = false;
      let selectCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCall += 1;
            return selectCall === 1 ? [{ id: convId, userId, title: 'Chat' }] : [];
          }),
        })),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((vals: { role?: string }) => {
            if (vals.role === 'assistant') assistantInserted = true;
            return Promise.resolve([]);
          }),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        }),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const { createApp } = await import('./app.js');
      const app = createApp({ db: fakeDb });

      const res = await app.request(`/api/v1/ai/conversations/${convId}/messages`, {
        method: 'POST',
        headers: authHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ content: 'Oi' }),
      });

      expect(res.status).toBe(200);
      const sseText = await res.text();
      expect(assistantInserted).toBe(false);
      expect(sseText).not.toContain('event: done');
    });
  });

  // --- A.8: Idempotency reclaims stale (>60s) in_progress and expired keys ---
  describe('A.8: Stale in_progress (>60s) & expired idempotency key reclamation', () => {
    it('reclaims a stale in_progress or expired key via atomic UPDATE RETURNING instead of 409 forever', async () => {
      const userId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      let reclaimUpdateCalled = false;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        // Initial INSERT conflicts with stale/expired row -> returns []
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockReturnThis(),
          onConflictDoNothing: vi.fn().mockReturnThis(),
          returning: vi.fn().mockResolvedValue([]),
        }),
        // Atomic reclaim UPDATE ... WHERE (expires_at <= now OR (status='in_progress' AND created_at < now - 60s)) RETURNING id
        update: vi.fn().mockImplementation(() => {
          reclaimUpdateCalled = true;
          return {
            set: vi.fn().mockReturnThis(),
            where: vi.fn().mockReturnValue({
              returning: vi.fn().mockResolvedValue([{ id: generateUuidV7() }]),
            }),
          };
        }),
        delete: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([]),
        }),
        select: vi.fn().mockReturnValue({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          limit: vi.fn().mockResolvedValue([]),
        }),
      };
      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const { createApp } = await import('./app.js');
      const app = createApp({ db: fakeDb });

      // Send invalid body { text: '' } so once reclaimed it hits 422 VALIDATION_ERROR instead of 409!
      const res = await app.request('/api/v1/transactions/quick', {
        method: 'POST',
        headers: authHeaders(token, {
          'Content-Type': 'application/json',
          'Idempotency-Key': generateUuidV7(),
        }),
        body: JSON.stringify({ text: '' }),
      });

      expect(reclaimUpdateCalled).toBe(true);
      expect(res.status).toBe(422);
    });
  });
});
