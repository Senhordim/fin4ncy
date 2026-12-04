import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts, budgets, categories, transactions, type DbExecutor } from '@fin4ncy/db';
import type { CopilotSseEvent } from '@fin4ncy/shared';
import {
  AiCircuitBreaker,
  aiCircuitBreaker,
  buildEmbeddingText,
  categorizeWithLlm,
  executeCopilotTool,
  extractReceiptDraft,
  generateEmbedding,
  searchSemanticMemory,
  streamCopilotReply,
  transcribeAudio,
} from './index.js';

const USER_ID = '0195f1a2-0000-7000-8000-000000000001';
const CONV_ID = '0195f1a2-0000-7000-8000-0000000000cc';
const CAT_FOOD = '0195f1a2-0000-7000-8000-000000000201';
const TX_1 = '0195f1a2-0000-7000-8000-000000000501';
const TX_2 = '0195f1a2-0000-7000-8000-000000000502';

function createSimpleMockDb(overrides?: {
  budgets?: Array<Record<string, unknown>>;
  transactions?: Array<Record<string, unknown>>;
  categories?: Array<Record<string, unknown>>;
  accounts?: Array<Record<string, unknown>>;
  onExecute?: (query: unknown) => unknown;
}): DbExecutor {
  return {
    select: () => ({
      from: (table: unknown) => {
        let rows: Array<Record<string, unknown>> = [];
        if (table === budgets) rows = overrides?.budgets ?? [];
        else if (table === transactions) rows = overrides?.transactions ?? [];
        else if (table === categories) rows = overrides?.categories ?? [];
        else if (table === accounts) rows = overrides?.accounts ?? [];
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
    update: () => ({ set: () => ({ where: () => Promise.resolve([]) }) }),
    insert: () => ({ values: () => Promise.resolve([]) }),
    execute: (q: unknown) => Promise.resolve(overrides?.onExecute ? overrides.onExecute(q) : []),
  } as unknown as DbExecutor;
}

describe('Lote 4 — IA (modules/ai + worker)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    aiCircuitBreaker.reset();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    aiCircuitBreaker.reset();
  });

  // --- Item 20: No fabricated drafts on provider failure ---
  describe('Item 20: No fabricated drafts on provider failure outside AI_MOCK_MODE=true', () => {
    it('extractReceiptDraft throws instead of fabricating "Supermercado Central R$124,90" when AI_MOCK_MODE=false and provider fails', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.DEEPSEEK_API_KEY = 'sk-test-live';
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Provider down')));

      const db = createSimpleMockDb();
      await expect(
        extractReceiptDraft(db, {
          userId: USER_ID,
          bytes: new Uint8Array([0xff, 0xd8, 0xff]),
          mimeType: 'image/jpeg',
        }),
      ).rejects.toThrow();
    });

    it('transcribeAudio throws instead of returning "Paguei 45,90 no iFood hoje" when AI_MOCK_MODE=false and provider fails', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.OPENAI_API_KEY = 'sk-openai-live';
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('Upstream error', { status: 503 })),
      );

      await expect(
        transcribeAudio({
          bytes: new Uint8Array([1, 2, 3, 4]),
          mimeType: 'audio/webm',
        }),
      ).rejects.toThrow();
    });

    it('transcribeAudio throws when AI_MOCK_MODE=false and OPENAI_API_KEY is missing', async () => {
      process.env.AI_MOCK_MODE = 'false';
      delete process.env.OPENAI_API_KEY;

      await expect(
        transcribeAudio({
          bytes: new Uint8Array([1, 2, 3, 4]),
          mimeType: 'audio/webm',
        }),
      ).rejects.toThrow();
    });
  });

  // --- Item 21: Embeddings consistency, error throwing, and embedding_model filter ---
  describe('Item 21: Embeddings text consistency, live error propagation, and embedding_model filter', () => {
    it('buildEmbeddingText produces identical text for { description, merchantName } and full input', () => {
      const writeText = buildEmbeddingText({
        description: 'IFD*RESTAURANTE JAPONES',
        merchantName: 'iFood',
      } as Parameters<typeof buildEmbeddingText>[0]);

      const searchText = buildEmbeddingText({
        description: 'IFD*RESTAURANTE JAPONES',
        merchantName: 'iFood',
        amountCents: 7890,
        type: 'expense',
      });

      expect(writeText).toBe(searchText);
    });

    it('generateEmbedding throws outside AI_MOCK_MODE=true when OPENAI_API_KEY is missing or provider fails', async () => {
      process.env.AI_MOCK_MODE = 'false';
      delete process.env.OPENAI_API_KEY;

      await expect(generateEmbedding('merchant:ifood | desc:jantar')).rejects.toThrow();

      process.env.OPENAI_API_KEY = 'sk-openai-live';
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('rate limit', { status: 429 })),
      );

      await expect(generateEmbedding('merchant:ifood | desc:jantar')).rejects.toThrow();
    });

    it('searchSemanticMemory filters SQL query by embedding_model', async () => {
      let capturedSql = '';
      const db = createSimpleMockDb({
        onExecute: (query) => {
          capturedSql = JSON.stringify(query);
          return [];
        },
      });

      await searchSemanticMemory(db, {
        userId: USER_ID,
        description: 'iFood jantar',
        merchantName: 'iFood',
        amountCents: 5000,
        type: 'expense',
      });

      expect(capturedSql).toContain('embedding_model');
    });
  });

  // --- Item 22: .uuid() on copilot tool schemas & runDb callback ---
  describe('Item 22: UUID validation in copilot tools & short-tx runDb callback', () => {
    it('rejects non-UUID category_id in search_transactions and non-UUID account_ids in get_spending_by_category', async () => {
      const db = createSimpleMockDb();

      const badSearch = await executeCopilotTool(db, USER_ID, 'search_transactions', {
        category_id: 'not-a-uuid',
      });
      expect(badSearch.ok).toBe(false);

      const badSpending = await executeCopilotTool(db, USER_ID, 'get_spending_by_category', {
        start_date: '2026-03-01',
        end_date: '2026-03-31',
        account_ids: ['invalid-id'],
      });
      expect(badSpending.ok).toBe(false);
    });

    it('streamCopilotReply executes tools through runDb callback when provided', async () => {
      const db = createSimpleMockDb();
      let runDbCalls = 0;

      await streamCopilotReply(
        db,
        {
          userId: USER_ID,
          conversationId: CONV_ID,
          message: 'Qual meu saldo?',
          runDb: async (fn) => {
            runDbCalls += 1;
            return fn(db);
          },
        } as Parameters<typeof streamCopilotReply>[1],
        () => undefined,
      );

      expect(runDbCalls).toBeGreaterThanOrEqual(1);
    });
  });

  // --- Item 24: Citations validation, PII redaction in tool_result, prompt delimiter ---
  describe('Item 24: Copilot citations validation, PII redaction in tool_result, and prompt delimiter', () => {
    it('redacts PII in tool_result, wraps user message in <user_message>, and only emits citations actually referenced in LLM response', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.DEEPSEEK_API_KEY = 'sk-deepseek-live';

      const capturedBodies: Array<{ messages: Array<{ role: string; content: string | null }>; max_tokens?: number }> = [];
      let callIndex = 0;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as {
            messages: Array<{ role: string; content: string | null }>;
            max_tokens?: number;
          };
          capturedBodies.push(body);
          callIndex += 1;

          if (callIndex === 1) {
            return new Response(
              JSON.stringify({
                choices: [
                  {
                    message: {
                      content: null,
                      tool_calls: [
                        {
                          id: 'call_1',
                          type: 'function',
                          function: {
                            name: 'search_transactions',
                            arguments: JSON.stringify({ query: 'PIX', limit: 10 }),
                          },
                        },
                      ],
                    },
                  },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }

          // LLM only cites TX_1 (and tries to hallucinate a fake UUID), does NOT cite TX_2
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: `Encontrei sua transação [tx:${TX_1}] e uma falsa [tx:0195f1a2-0000-7000-8000-000000000999].`,
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }),
      );

      const db = createSimpleMockDb({
        transactions: [
          {
            id: TX_1,
            userId: USER_ID,
            description: 'PIX para Joao CPF 123.456.789-01 email joao@test.com',
            merchantName: 'Joao',
            amountCents: 15000,
            type: 'expense',
            occurredAt: new Date('2026-03-10T12:00:00Z'),
            categoryId: null,
          },
          {
            id: TX_2,
            userId: USER_ID,
            description: 'PIX Mercado',
            merchantName: 'Mercado',
            amountCents: 9000,
            type: 'expense',
            occurredAt: new Date('2026-03-11T12:00:00Z'),
            categoryId: null,
          },
        ],
      });

      const events: CopilotSseEvent[] = [];
      const result = await streamCopilotReply(
        db,
        {
          userId: USER_ID,
          conversationId: CONV_ID,
          message: 'Busque meus PIX',
        },
        (ev) => {
          events.push(ev);
        },
      );

      // Prompt delimiter check
      const firstUserMsg = capturedBodies[0]?.messages.find((m) => m.role === 'user');
      expect(firstUserMsg?.content).toContain('<user_message>');
      expect(firstUserMsg?.content).toContain('</user_message>');
      expect(capturedBodies[0]?.max_tokens).toBeGreaterThan(0);

      // PII redacted in tool_result sent to LLM
      const toolMsg = capturedBodies[1]?.messages.find((m) => m.role === 'tool');
      expect(toolMsg?.content).toBeTruthy();
      expect(toolMsg?.content).not.toContain('123.456.789-01');
      expect(toolMsg?.content).not.toContain('joao@test.com');
      expect(toolMsg?.content).toContain('[CPF]');
      expect(toolMsg?.content).toContain('[EMAIL]');
      // Transaction UUID preserved in tool_result so LLM can cite it
      expect(toolMsg?.content).toContain(TX_1);

      // Citations validation: ONLY TX_1 (not TX_2 and not the hallucinated UUID)
      expect(result.citations.map((c) => c.transaction_id)).toEqual([TX_1]);
    });
  });

  // --- Item 25: SSE signal, assistantMessageId, emitDone, rateLimited ---
  describe('Item 25: Copilot SSE options (emitDone, assistantMessageId, signal)', () => {
    it('does not emit done when emitDone: false, and uses assistantMessageId when emitDone: true', async () => {
      const db = createSimpleMockDb();
      const customId = '0195f1a2-0000-7000-8000-000000000888';

      const eventsNoDone: CopilotSseEvent[] = [];
      await streamCopilotReply(
        db,
        {
          userId: USER_ID,
          conversationId: CONV_ID,
          message: 'Qual meu saldo?',
          assistantMessageId: customId,
          emitDone: false,
        } as Parameters<typeof streamCopilotReply>[1],
        (ev) => {
          eventsNoDone.push(ev);
        },
      );
      expect(eventsNoDone.some((e) => e.event === 'done')).toBe(false);

      const eventsWithDone: CopilotSseEvent[] = [];
      await streamCopilotReply(
        db,
        {
          userId: USER_ID,
          conversationId: CONV_ID,
          message: 'Qual meu saldo?',
          assistantMessageId: customId,
          emitDone: true,
        } as Parameters<typeof streamCopilotReply>[1],
        (ev) => {
          eventsWithDone.push(ev);
        },
      );
      const doneEv = eventsWithDone.find((e) => e.event === 'done');
      expect(doneEv).toBeDefined();
      expect((doneEv?.data as { message_id?: string })?.message_id).toBe(customId);
    });
  });

  // --- Item 26: get_budget_status filters by period ---
  describe('Item 26: get_budget_status filters budgets and expenses by requested month', () => {
    it('only includes budgets belonging to the requested month and ignores other months', async () => {
      const db = createSimpleMockDb({
        categories: [{ id: CAT_FOOD, name: 'Alimentação' }],
        budgets: [
          {
            id: '0195f1a2-0000-7000-8000-000000000301',
            userId: USER_ID,
            categoryId: CAT_FOOD,
            periodType: 'monthly',
            periodStart: '2026-03-01',
            limitCents: 100000,
            alertThresholdPct: 80,
          },
          {
            id: '0195f1a2-0000-7000-8000-000000000302',
            userId: USER_ID,
            categoryId: CAT_FOOD,
            periodType: 'monthly',
            periodStart: '2026-02-01',
            limitCents: 50000,
            alertThresholdPct: 80,
          },
        ],
        transactions: [
          {
            categoryId: CAT_FOOD,
            amountCents: 25000,
            occurredOn: '2026-03-10',
          },
          {
            categoryId: CAT_FOOD,
            amountCents: 99900,
            occurredOn: '2026-02-15',
          },
        ],
      });

      const res = await executeCopilotTool(db, USER_ID, 'get_budget_status', { month: '2026-03' });
      expect(res.ok).toBe(true);
      const data = res.data as {
        total_spent_cents: number;
        budgets: Array<{ budget_id: string; spent_cents: number }>;
      };
      expect(data.budgets).toHaveLength(1);
      expect(data.budgets[0]?.budget_id).toBe('0195f1a2-0000-7000-8000-000000000301');
      expect(data.budgets[0]?.spent_cents).toBe(25000);
      expect(data.total_spent_cents).toBe(25000);
    });
  });

  // --- Item 27: Circuit breaker half-open single probe & max_tokens ---
  describe('Item 27: Circuit breaker half-open lock & max_tokens in LLM calls', () => {
    it('allows only ONE concurrent probe in half_open state until it resolves', () => {
      const cb = new AiCircuitBreaker({ failureThreshold: 2, cooldownMs: 1000 });
      const t0 = 10_000;

      cb.recordFailure('fast', t0);
      cb.recordFailure('fast', t0 + 10);
      expect(cb.canExecute('fast', t0 + 500)).toBe(false);

      // Cooldown elapsed -> half-open: FIRST probe allowed
      expect(cb.canExecute('fast', t0 + 1010)).toBe(true);
      // Concurrent SECOND request while probe is in-flight -> REJECTED!
      expect(cb.canExecute('fast', t0 + 1015)).toBe(false);
      expect(cb.isOpen('fast', t0 + 1015)).toBe(true);

      // Probe fails -> re-opens for another cooldown
      cb.recordFailure('fast', t0 + 1020);
      expect(cb.canExecute('fast', t0 + 1500)).toBe(false);

      // After cooldown, probe succeeds -> circuit closes
      expect(cb.canExecute('fast', t0 + 2020)).toBe(true);
      cb.recordSuccess('fast');
      expect(cb.canExecute('fast', t0 + 2025)).toBe(true);
      expect(cb.canExecute('fast', t0 + 2026)).toBe(true);
    });

    it('categorizeWithLlm sends max_tokens and integrates with aiCircuitBreaker', async () => {
      process.env.AI_MOCK_MODE = 'false';
      process.env.DEEPSEEK_API_KEY = 'sk-deepseek-live';

      let capturedMaxTokens: number | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
          capturedMaxTokens = parsed.max_tokens;
          return new Response('server error', { status: 500 });
        }),
      );

      for (let i = 0; i < 5; i++) {
        await categorizeWithLlm({
          description: 'Pedido iFood',
          merchantName: 'iFood',
          amountCents: 5000,
          type: 'expense',
          categories: [
            {
              id: CAT_FOOD,
              name: 'Delivery',
              slug: 'delivery',
              systemKey: 'food_delivery',
              level: 2,
              kind: 'expense',
            },
          ],
        });
      }

      expect(capturedMaxTokens).toBeGreaterThan(0);
      expect(aiCircuitBreaker.isOpen('fast')).toBe(true);
    });
  });

  // --- Item 29 & 22 (Worker): BullMQ retry failed only on final attempt & OCR outside db.transaction ---
  describe('Items 22 & 29: Worker receipt-ocr runs OCR outside db.transaction and marks failed only on final attempt', () => {
    it('keeps import_job in processing on intermediate retry and marks failed only on final attempt', async () => {
      const { createReceiptOcrProcessor } = await import('../../worker/index.js');

      const statusUpdates: string[] = [];
      let inTransaction = false;
      let ocrRanInsideTx = false;

      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockImplementation((vals: { status?: string }) => {
            if (vals.status) statusUpdates.push(vals.status);
            return { where: vi.fn().mockResolvedValue([]) };
          }),
        }),
      };

      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => {
          inTransaction = true;
          try {
            return await fn(fakeTx);
          } finally {
            inTransaction = false;
          }
        }),
      };

      const processor = createReceiptOcrProcessor({
        db: fakeDb as unknown as Parameters<typeof createReceiptOcrProcessor>[0]['db'],
        readReceipt: async () => new Uint8Array([0xff, 0xd8]),
        extractDraft: async () => {
          ocrRanInsideTx = inTransaction;
          throw new Error('Transient Vision timeout');
        },
      });

      // Attempt 1 of 3 (attemptsMade = 0, opts.attempts = 3) -> should NOT mark failed
      await expect(
        processor({
          data: {
            userId: USER_ID,
            importJobId: '0195f1a2-0000-7000-8000-000000000777',
            fileKey: 'receipts/a.jpg',
            fileMime: 'image/jpeg',
          },
          attemptsMade: 0,
          opts: { attempts: 3 },
        } as never),
      ).rejects.toThrow('Transient Vision timeout');

      expect(ocrRanInsideTx).toBe(false);
      expect(statusUpdates).toEqual(['processing']);

      // Final attempt 3 of 3 (attemptsMade = 2, opts.attempts = 3) -> MUST mark failed
      await expect(
        processor({
          data: {
            userId: USER_ID,
            importJobId: '0195f1a2-0000-7000-8000-000000000777',
            fileKey: 'receipts/a.jpg',
            fileMime: 'image/jpeg',
          },
          attemptsMade: 2,
          opts: { attempts: 3 },
        } as never),
      ).rejects.toThrow('Transient Vision timeout');

      expect(statusUpdates).toEqual(['processing', 'processing', 'failed']);
    });
  });
});
