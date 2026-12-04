import type { TransactionType, TransferDirection } from './enums.js';

/**
 * Monetary helpers strictly operating on integer cents (never floats for storage/math).
 */

export const DEFAULT_CURRENCY = 'BRL' as const;
export const DEFAULT_LOCALE = 'pt-BR' as const;

export type CurrencyCode = string; // ISO 4217 3-letter uppercase code (e.g., 'BRL', 'USD', 'EUR')

const CURRENCY_REGEX = /^[A-Z]{3}$/;

export function isValidCurrency(code: string): boolean {
  return CURRENCY_REGEX.test(code);
}

export function assertCurrency(code: string): CurrencyCode {
  const normalized = code.trim().toUpperCase();
  if (!isValidCurrency(normalized)) {
    throw new RangeError(`Invalid ISO 4217 currency code: "${code}"`);
  }
  return normalized;
}

export function assertAmountCents(
  value: number | bigint,
  options: { allowZero?: boolean; allowNegative?: boolean } = {},
): number {
  const num = typeof value === 'bigint' ? Number(value) : value;
  if (!Number.isSafeInteger(num)) {
    throw new RangeError(`amount_cents must be a safe integer, received: ${String(value)}`);
  }
  if (!options.allowNegative && num < 0) {
    throw new RangeError(`amount_cents cannot be negative, received: ${num}`);
  }
  if (!options.allowZero && num === 0) {
    throw new RangeError('amount_cents must be greater than zero');
  }
  return num;
}

export function sumCents(values: ReadonlyArray<number>): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`Invalid integer cents value: ${value}`);
    }
    total += value;
    if (!Number.isSafeInteger(total)) {
      throw new RangeError('Monetary sum exceeded safe integer bounds');
    }
  }
  return total;
}

/**
 * Computes signed cashflow impact on an account balance from a positive amount_cents.
 */
export function computeSignedAmountCents(
  amountCents: number,
  type: TransactionType,
  transferDirection?: TransferDirection | null,
): number {
  const positive = assertAmountCents(amountCents);
  if (type === 'income') return positive;
  if (type === 'expense') return -positive;
  if (type === 'transfer') {
    if (transferDirection === 'in') return positive;
    if (transferDirection === 'out') return -positive;
    throw new RangeError('transfer transactions require transferDirection ("in" | "out")');
  }
  throw new RangeError(`Unsupported transaction type: ${String(type)}`);
}

/**
 * Formats integer cents for display using Intl.NumberFormat (UI/presentation only).
 */
export function formatCents(
  cents: number,
  currency: CurrencyCode = DEFAULT_CURRENCY,
  locale: string = DEFAULT_LOCALE,
): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Invalid integer cents value: ${cents}`);
  }
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: assertCurrency(currency),
  }).format(cents / 100);
}

/**
 * Parses Brazilian/international decimal string inputs (e.g. "89,90", "R$ 1.234,56", "$1,234.56", "89.90")
 * into exact integer cents with half-up rounding (never truncating) and strict validation.
 *
 * Separator rules:
 * - Both `.` and `,` present: the last separator is the decimal mark; the other must form valid 3-digit thousands groups.
 * - Multiple occurrences of the same separator (e.g. "1.234.567" or "1,234,567"): treated as thousands groups (must be 3-digit groups).
 * - Single `.` with no `,` matching pt-BR thousands (`^[1-9]\d{0,2}\.\d{3}$`, e.g. "1.234", "R$ 1.234", "12.345"): treated as thousands separator.
 * - Otherwise single separator (e.g. "12,5", "1,99", "10,006", "10.50", "0.005"): treated as decimal separator and rounded half-up to 2 decimal places.
 */
export function parseDecimalToCents(input: string): number {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new RangeError(`Cannot parse monetary value: "${input}"`);
  }

  // Strip optional leading/trailing currency symbols/codes and whitespace, rejecting arbitrary letters
  const stripped = trimmed
    .replace(/^(?:R\$|US\$|\$|€|£|BRL|USD|EUR)\s*/i, '')
    .replace(/\s*(?:R\$|US\$|\$|€|£|BRL|USD|EUR)$/i, '')
    .replace(/\s+/g, '');

  if (!/^[+-]?(?:\d+[.,]?)+$/.test(stripped) || !/\d/.test(stripped)) {
    throw new RangeError(`Cannot parse monetary value: "${input}"`);
  }

  const isNegative = stripped.startsWith('-');
  const unsigned = stripped.startsWith('-') || stripped.startsWith('+') ? stripped.slice(1) : stripped;

  if (!unsigned || unsigned.startsWith('.') || unsigned.startsWith(',') || /[.,]{2}/.test(unsigned)) {
    throw new RangeError(`Cannot parse monetary value: "${input}"`);
  }

  const dotCount = (unsigned.match(/\./g) ?? []).length;
  const commaCount = (unsigned.match(/,/g) ?? []).length;

  let integerPart: string;
  let fractionalPart = '';

  const isValidThousandsGroups = (part: string, sep: '.' | ','): boolean => {
    const groups = part.split(sep);
    if (groups.length < 2) return /^\d+$/.test(part);
    const [first, ...rest] = groups;
    if (!first || !/^\d{1,3}$/.test(first)) return false;
    return rest.every((g) => /^\d{3}$/.test(g));
  };

  if (dotCount === 0 && commaCount === 0) {
    integerPart = unsigned;
  } else if (dotCount > 0 && commaCount > 0) {
    const lastDot = unsigned.lastIndexOf('.');
    const lastComma = unsigned.lastIndexOf(',');
    const decSep: '.' | ',' = lastComma > lastDot ? ',' : '.';
    const thouSep: '.' | ',' = decSep === ',' ? '.' : ',';
    const decIdx = Math.max(lastDot, lastComma);

    const before = unsigned.slice(0, decIdx);
    const after = unsigned.slice(decIdx + 1);
    if (before.includes(decSep) || after.includes(thouSep) || !/^\d+$/.test(after)) {
      throw new RangeError(`Cannot parse monetary value: "${input}"`);
    }
    if (!isValidThousandsGroups(before, thouSep)) {
      throw new RangeError(`Cannot parse monetary value: "${input}"`);
    }
    integerPart = before.split(thouSep).join('');
    fractionalPart = after;
  } else {
    const sep: '.' | ',' = dotCount > 0 ? '.' : ',';
    const count = dotCount > 0 ? dotCount : commaCount;

    if (count > 1) {
      if (!isValidThousandsGroups(unsigned, sep)) {
        throw new RangeError(`Cannot parse monetary value: "${input}"`);
      }
      integerPart = unsigned.split(sep).join('');
    } else if (sep === '.' && /^[1-9]\d{0,2}\.\d{3}$/.test(unsigned)) {
      // pt-BR thousands format without comma (e.g. "1.234", "R$ 1.234", "12.345")
      integerPart = unsigned.split('.').join('');
    } else {
      const idx = unsigned.indexOf(sep);
      const before = unsigned.slice(0, idx);
      const after = unsigned.slice(idx + 1);
      if (!/^\d+$/.test(before) || !/^\d+$/.test(after)) {
        throw new RangeError(`Cannot parse monetary value: "${input}"`);
      }
      integerPart = before;
      fractionalPart = after;
    }
  }

  let fracCents = 0;
  if (fractionalPart.length === 1) {
    fracCents = Number.parseInt(fractionalPart, 10) * 10;
  } else if (fractionalPart.length === 2) {
    fracCents = Number.parseInt(fractionalPart, 10);
  } else if (fractionalPart.length >= 3) {
    const base = Number.parseInt(fractionalPart.slice(0, 2), 10);
    const roundDigit = Number.parseInt(fractionalPart[2]!, 10);
    fracCents = base + (roundDigit >= 5 ? 1 : 0);
  }

  const cents = Number.parseInt(integerPart, 10) * 100 + fracCents;
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Monetary value out of range: "${input}"`);
  }
  return isNegative ? (cents === 0 ? 0 : -cents) : cents;
}
