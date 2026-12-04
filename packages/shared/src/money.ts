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
 * Parses Brazilian/international decimal string inputs (e.g. "89,90", "R$ 1.234,56", "89.90")
 * into exact integer cents using string manipulation (no float multiplication bugs).
 */
export function parseDecimalToCents(input: string): number {
  const cleaned = input.replace(/[^\d.,-]/g, '').trim();
  if (!cleaned) {
    throw new RangeError(`Cannot parse monetary value: "${input}"`);
  }

  const isNegative = cleaned.startsWith('-');
  const unsigned = isNegative ? cleaned.slice(1) : cleaned;

  const lastComma = unsigned.lastIndexOf(',');
  const lastDot = unsigned.lastIndexOf('.');
  const sepIndex = Math.max(lastComma, lastDot);

  let integerPart: string;
  let fractionalPart: string;

  if (sepIndex === -1) {
    integerPart = unsigned.replace(/[.,]/g, '');
    fractionalPart = '00';
  } else {
    const afterSep = unsigned.slice(sepIndex + 1);
    // Treat as thousands separator if exactly 3 digits follow and only one separator kind appears with leading digits
    if (afterSep.length === 3 && unsigned.indexOf(unsigned[sepIndex]!) !== -1 && lastComma === -1) {
      integerPart = unsigned.replace(/[.,]/g, '');
      fractionalPart = '00';
    } else if (afterSep.length === 3 && lastDot === -1 && unsigned.slice(0, sepIndex).includes(',')) {
      integerPart = unsigned.replace(/[.,]/g, '');
      fractionalPart = '00';
    } else {
      integerPart = unsigned.slice(0, sepIndex).replace(/[.,]/g, '');
      fractionalPart = afterSep.replace(/[.,]/g, '').padEnd(2, '0').slice(0, 2);
    }
  }

  if (!/^\d+$/.test(integerPart || '0') || !/^\d{2}$/.test(fractionalPart)) {
    throw new RangeError(`Cannot parse monetary value: "${input}"`);
  }

  const cents = Number.parseInt(integerPart || '0', 10) * 100 + Number.parseInt(fractionalPart, 10);
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`Monetary value out of range: "${input}"`);
  }
  return isNegative ? -cents : cents;
}
