import { describe, expect, it } from 'vitest';
import {
  AI_MESSAGE_ROLES,
  assertAmountCents,
  computeSignedAmountCents,
  COPILOT_SSE_EVENT_TYPES,
  createProblemDetails,
  DEFAULT_CURRENCY,
  extractUuidV7TimestampMs,
  formatCents,
  generateUuidV7,
  IMPORT_JOB_STATUSES,
  IMPORT_JOB_TYPES,
  isValidUuidV7,
  normalizeDescription,
  parseDecimalToCents,
  slugify,
  sumCents,
  type CopilotSseEvent,
  type TransactionDraft,
} from './index.js';

describe('UUIDv7', () => {
  it('generates valid, strictly monotonic UUIDv7 identifiers', () => {
    const ids = Array.from({ length: 50 }, () => generateUuidV7());
    for (const id of ids) {
      expect(isValidUuidV7(id)).toBe(true);
    }
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
    expect(new Set(ids).size).toBe(50);
  });

  it('embeds the timestamp in milliseconds', () => {
    const fixedTs = 1764799200123;
    const id = generateUuidV7(fixedTs);
    expect(extractUuidV7TimestampMs(id)).toBeGreaterThanOrEqual(fixedTs);
  });
});

describe('Monetary helpers', () => {
  it('validates positive integer cents and rejects floats', () => {
    expect(assertAmountCents(8990)).toBe(8990);
    expect(() => assertAmountCents(89.9)).toThrow(RangeError);
    expect(() => assertAmountCents(0)).toThrow(RangeError);
    expect(() => assertAmountCents(-100)).toThrow(RangeError);
    expect(assertAmountCents(0, { allowZero: true })).toBe(0);
  });

  it('computes signed cashflow impact accurately', () => {
    expect(computeSignedAmountCents(5000, 'income')).toBe(5000);
    expect(computeSignedAmountCents(5000, 'expense')).toBe(-5000);
    expect(computeSignedAmountCents(5000, 'transfer', 'in')).toBe(5000);
    expect(computeSignedAmountCents(5000, 'transfer', 'out')).toBe(-5000);
    expect(() => computeSignedAmountCents(5000, 'transfer')).toThrow(RangeError);
  });

  it('parses decimal currency strings without floating-point drift', () => {
    expect(parseDecimalToCents('89,90')).toBe(8990);
    expect(parseDecimalToCents('R$ 1.234,56')).toBe(123456);
    expect(parseDecimalToCents('19.99')).toBe(1999);
    expect(parseDecimalToCents('100')).toBe(10000);
    expect(sumCents([100, 250, -50])).toBe(300);
  });

  it('formats BRL cents for display', () => {
    const formatted = formatCents(8990, DEFAULT_CURRENCY, 'pt-BR');
    expect(formatted).toContain('89,90');
  });
});

describe('Text & RFC 7807 helpers', () => {
  it('normalizes descriptions and generates clean slugs', () => {
    expect(normalizeDescription('PAG*Café & Pão 123!')).toBe('pag cafe pao 123');
    expect(slugify('Alimentação & Bebidas')).toBe('alimentacao-bebidas');
  });

  it('builds RFC 7807 ProblemDetails objects', () => {
    const problem = createProblemDetails({
      type: 'https://fin4ncy.app/errors/validation',
      title: 'Validation Error',
      status: 422,
      detail: 'Invalid payload',
      code: 'VALIDATION_ERROR',
      errors: [{ field: 'amount_cents', message: 'must be positive integer' }],
    });
    expect(problem.status).toBe(422);
    expect(problem.code).toBe('VALIDATION_ERROR');
    expect(problem.errors).toHaveLength(1);
  });

  it('exposes Phase 2 multimodal and copilot enums and types', () => {
    expect(IMPORT_JOB_TYPES).toEqual(['receipt', 'csv', 'ofx', 'pdf']);
    expect(IMPORT_JOB_STATUSES).toEqual([
      'pending',
      'processing',
      'ready_for_review',
      'confirmed',
      'failed',
    ]);
    expect(AI_MESSAGE_ROLES).toEqual(['user', 'assistant', 'tool']);
    expect(COPILOT_SSE_EVENT_TYPES).toEqual([
      'tool_call',
      'tool_result',
      'token',
      'citations',
      'done',
      'error',
    ]);

    const draft: TransactionDraft = {
      description: 'Farmácia São Paulo',
      merchant_name: 'Drogaria São Paulo',
      amount_cents: 8990,
      currency: 'BRL',
      type: 'expense',
      occurred_at: '2026-12-03T18:30:00.000Z',
      overall_confidence: 0.92,
      uncertain_fields: [],
      categorization_source: 'ai_llm',
      confidence_score: 0.92,
    };
    const sse: CopilotSseEvent = {
      event: 'citations',
      data: {
        citations: [
          {
            transaction_id: generateUuidV7(),
            description: draft.description,
            amount_cents: draft.amount_cents,
            occurred_at: draft.occurred_at,
            category_name: 'Farmácia',
          },
        ],
      },
    };

    expect(draft.amount_cents).toBe(8990);
    expect(sse.event).toBe('citations');
  });
});
