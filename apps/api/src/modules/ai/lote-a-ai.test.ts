import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accounts,
  categories,
  categorizationRules,
  type DbExecutor,
} from '@fin4ncy/db';
import type { CopilotSseEvent } from '@fin4ncy/shared';
import {
  AiCircuitBreaker,
  aiCircuitBreaker,
  aiRateLimiter,
  categorizeTransaction,
  extractReceiptDraft,
  parseTransactionText,
  streamCopilotReply,
} from './index.js';

const USER_ID = '0195f1a2-0000-7000-8000-000000000001';
const CONV_ID = '0195f1a2-0000-7000-8000-0000000000cc';
const ACC_CHECKING = '0195f1a2-0000-7000-8000-000000000101';
const CAT_PHARMACY = '0195f1a2-0000-7000-8000-000000000202';

function createTrackedDb() {
  let inRunDb = false;
  let directDbReadsOutsideRunDb = 0;
  let runDbCalls = 0;

  const makeExecutor = (isScopedTx: boolean): DbExecutor =>
    ({
      select: () => ({
        from: (table: unknown) => {
          if (!isScopedTx) {
            directDbReadsOutsideRunDb += 1;
          }
          let rows: Array<Record<string, unknown>> = [];
          if (table === accounts) {
            rows = [{ id: ACC_CHECKING, name: 'Itaú Conta Corrente', type: 'checking' }];
          } else if (table === categories) {
            rows = [
              {
                id: CAT_PHARMACY,
                name: 'Farmácia',
                slug: 'farmacia',
                systemKey: 'health_pharmacy',
                parentId: null,
                level: 2,
                kind: 'expense',
              },
            ];
          } else if (table === categorizationRules) {
            rows = [];
          }

          const chain = {
            where: () => chain,
            orderBy: () => chain,
            limit: (n: number) => Promise.resolve(rows.slice(0, n)),
            then: (
              onFulfilled?: (val: unknown) => unknown,
              onRejected?: (err: unknown) => unknown,
            ) => Promise.resolve(rows).then(onFulfilled, onRejected),
          };
          return chain;
        },
      }),
      update: () => ({
        set: () => ({
          where: () => {
            if (!isScopedTx) directDbReadsOutsideRunDb += 1;
            return Promise.resolve([]);
          },
        }),
      }),
      insert: () => ({ values: () => Promise.resolve([]) }),
      execute: () => {
        if (!isScopedTx) directDbReadsOutsideRunDb += 1;
        return Promise.resolve([]);
      },
    }) as unknown as DbExecutor;

  const rawDb = makeExecutor(false);
  const scopedTx = makeExecutor(true);

  const runDb = async <T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> => {
    runDbCalls += 1;
    inRunDb = true;
    try {
      return await fn(scopedTx);
    } finally {
      inRunDb = false;
    }
  };

  return {
    rawDb,
    runDb,
    isInRunDb: () => inRunDb,
    getDirectDbReadsOutsideRunDb: () => directDbReadsOutsideRunDb,
    getRunDbCalls: () => runDbCalls,
  };
}

describe('Lote A — Regressões IA (A.1, A.3, A.4)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    aiCircuitBreaker.reset();
    aiRateLimiter.reset();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    aiCircuitBreaker.reset();
    aiRateLimiter.reset();
  });

  // --- A.1: runDb for RLS in parseTransactionText, categorizeTransaction, extractReceiptDraft ---
  describe('A.1: runDb RLS scoping with all external network calls strictly outside transactions', () => {
    it('categorizeTransaction runs DB reads via runDb and keeps embedding + LLM fetch outside runDb', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.DEEPSEEK_API_KEY = 'sk-deepseek-live';
      process.env.OPENAI_API_KEY = 'sk-openai-live';

      const tracked = createTrackedDb();
      let fetchInsideTx = false;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (tracked.isInRunDb()) {
            fetchInsideTx = true;
          }
          if (String(url).includes('/embeddings')) {
            return new Response(
              JSON.stringify({ data: [{ embedding: new Array(1536).fill(0.01) }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      category_id: CAT_PHARMACY,
                      confidence_score: 0.95,
                      rationale: 'Farmácia',
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );

      const result = await categorizeTransaction(tracked.rawDb, {
        userId: USER_ID,
        description: 'Compra Drogasil',
        merchantName: 'Drogasil',
        amountCents: 8990,
        type: 'expense',
        runDb: tracked.runDb,
      } as Parameters<typeof categorizeTransaction>[1]);

      expect(result.categoryId).toBe(CAT_PHARMACY);
      expect(tracked.getDirectDbReadsOutsideRunDb()).toBe(0);
      expect(tracked.getRunDbCalls()).toBeGreaterThanOrEqual(3); // rules, pgvector, categories
      expect(fetchInsideTx).toBe(false);
    });

    it('parseTransactionText runs account + categorization DB reads via runDb and keeps LLM fetch outside runDb', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.DEEPSEEK_API_KEY = 'sk-deepseek-live';
      process.env.OPENAI_API_KEY = 'sk-openai-live';

      const tracked = createTrackedDb();
      let fetchInsideTx = false;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (tracked.isInRunDb()) {
            fetchInsideTx = true;
          }
          if (String(url).includes('/embeddings')) {
            return new Response(
              JSON.stringify({ data: [{ embedding: new Array(1536).fill(0.01) }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          // Parse or categorize chat completion
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      raw_amount: '89,90',
                      type: 'expense',
                      relative_days_offset: 0,
                      iso_date: null,
                      merchant_name: 'Drogasil',
                      description: 'Farmácia Drogasil',
                      matched_account_id: ACC_CHECKING,
                      confidence: 0.92,
                      category_id: CAT_PHARMACY,
                      confidence_score: 0.95,
                      rationale: 'Farmácia',
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );

      const draft = await parseTransactionText(tracked.rawDb, {
        userId: USER_ID,
        text: 'Paguei 89,90 na Drogasil hoje',
        runDb: tracked.runDb,
      } as Parameters<typeof parseTransactionText>[1]);

      expect(draft.amount_cents).toBe(8990);
      expect(tracked.getDirectDbReadsOutsideRunDb()).toBe(0);
      expect(tracked.getRunDbCalls()).toBeGreaterThanOrEqual(4); // accounts + rules + pgvector + categories
      expect(fetchInsideTx).toBe(false);
    });

    it('extractReceiptDraft passes runDb into categorizeTransaction so Vision + embedding + LLM fetches all stay outside runDb', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.DEEPSEEK_API_KEY = 'sk-deepseek-live';
      process.env.OPENAI_API_KEY = 'sk-openai-live';

      const tracked = createTrackedDb();
      let fetchInsideTx = false;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (tracked.isInRunDb()) {
            fetchInsideTx = true;
          }
          if (String(url).includes('/embeddings')) {
            return new Response(
              JSON.stringify({ data: [{ embedding: new Array(1536).fill(0.01) }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      merchant_name: 'Drogasil',
                      description: 'Compra Drogasil',
                      raw_total: '89,90',
                      iso_date: '2026-03-15T12:00:00Z',
                      confidence: 0.93,
                      category_id: CAT_PHARMACY,
                      confidence_score: 0.95,
                      rationale: 'Farmácia',
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );

      const drafts = await extractReceiptDraft(tracked.rawDb, {
        userId: USER_ID,
        bytes: new Uint8Array([0xff, 0xd8, 0xff]),
        mimeType: 'image/jpeg',
        runDb: tracked.runDb,
      });

      expect(drafts).toHaveLength(1);
      expect(drafts[0]?.amount_cents).toBe(8990);
      expect(tracked.getDirectDbReadsOutsideRunDb()).toBe(0);
      expect(fetchInsideTx).toBe(false);
    });
  });

  // --- A.3: Circuit breaker half-open timeout & releaseHalfOpenProbe on abort ---
  describe('A.3: Circuit breaker half_open timeout & release on Copilot client abort', () => {
    it('auto-releases half_open probe after halfOpenTimeoutMs and supports explicit releaseHalfOpenProbe()', () => {
      const cb = new AiCircuitBreaker({
        failureThreshold: 2,
        cooldownMs: 1_000,
        halfOpenTimeoutMs: 5_000,
      } as ConstructorParameters<typeof AiCircuitBreaker>[0]);
      const t0 = 10_000;

      cb.recordFailure('balanced', t0);
      cb.recordFailure('balanced', t0 + 10);

      // Cooldown elapsed -> 1st probe acquired
      expect(cb.canExecute('balanced', t0 + 1_010)).toBe(true);
      expect(cb.canExecute('balanced', t0 + 1_020)).toBe(false);

      // Explicit release (e.g. client abort) unlocks immediately without counting failure
      (cb as unknown as { releaseHalfOpenProbe: (t: 'balanced') => void }).releaseHalfOpenProbe(
        'balanced',
      );
      expect(cb.canExecute('balanced', t0 + 1_030)).toBe(true);
      expect(cb.canExecute('balanced', t0 + 1_040)).toBe(false);

      // If probe hangs beyond halfOpenTimeoutMs, breaker auto-releases for a new probe
      expect(cb.canExecute('balanced', t0 + 6_040)).toBe(true);
    });

    it('releases half_open probe in streamCopilotReply when client aborts during LLM fetch', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.DEEPSEEK_API_KEY = 'sk-deepseek-live';

      // Trip the balanced circuit breaker and advance past cooldown so next call is the half-open probe
      const past = Date.now() - 60_000;
      for (let i = 0; i < 5; i++) {
        aiCircuitBreaker.recordFailure('balanced', past);
      }

      const controller = new AbortController();
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          controller.abort();
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          if (init?.signal?.aborted) {
            throw err;
          }
          throw err;
        }),
      );

      const tracked = createTrackedDb();
      const events: CopilotSseEvent[] = [];

      const result = await streamCopilotReply(
        tracked.rawDb,
        {
          userId: USER_ID,
          conversationId: CONV_ID,
          message: 'Quanto gastei este mês?',
          signal: controller.signal,
          runDb: tracked.runDb,
        },
        (ev) => {
          events.push(ev);
        },
      );

      // A.4: aborted flag set, no tokens/done emitted
      expect((result as { aborted?: boolean }).aborted).toBe(true);
      expect(result.content).toBe('');
      expect(events.some((e) => e.event === 'done')).toBe(false);

      // A.3: half_open probe was released so balanced tier is NOT permanently wedged!
      expect(aiCircuitBreaker.canExecute('balanced')).toBe(true);
    });
  });

  // --- A.4: Copilot abort & rate-limit SSE hygiene ---
  describe('A.4: Copilot aborted flag and rate-limit emits error without done', () => {
    it('returns aborted: true immediately when signal is already aborted before execution', async () => {
      const controller = new AbortController();
      controller.abort();

      const tracked = createTrackedDb();
      const events: CopilotSseEvent[] = [];
      const result = await streamCopilotReply(
        tracked.rawDb,
        {
          userId: USER_ID,
          conversationId: CONV_ID,
          message: 'Qual meu saldo?',
          signal: controller.signal,
          runDb: tracked.runDb,
        },
        (ev) => {
          events.push(ev);
        },
      );

      expect((result as { aborted?: boolean }).aborted).toBe(true);
      expect(result.content).toBe('');
      expect(events).toHaveLength(0);
    });

    it('emits error and NEVER emits done when rateLimited is true', async () => {
      const tracked = createTrackedDb();
      // Exhaust the 30/min copilot bucket for USER_ID
      for (let i = 0; i < 30; i++) {
        aiRateLimiter.consume(USER_ID, 'copilot', 30, 60_000);
      }

      const events: CopilotSseEvent[] = [];
      const result = await streamCopilotReply(
        tracked.rawDb,
        {
          userId: USER_ID,
          conversationId: CONV_ID,
          message: 'Qual meu saldo?',
          emitDone: true,
        },
        (ev) => {
          events.push(ev);
        },
      );

      expect(result.rateLimited).toBe(true);
      expect(events.some((e) => e.event === 'error')).toBe(true);
      expect(events.some((e) => e.event === 'done')).toBe(false);
    });
  });
});
