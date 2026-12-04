import { describe, expect, it } from 'vitest';
import {
  assertAmountCents,
  computeSignedAmountCents,
  createProblemDetails,
  DEFAULT_CURRENCY,
  extractUuidV7TimestampMs,
  formatCents,
  generateUuidV7,
  isValidUuidV7,
  normalizeDescription,
  parseDecimalToCents,
  slugify,
  sumCents,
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
});
