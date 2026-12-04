import { isValidUuid } from '@fin4ncy/shared';
import { badRequest } from './errors.js';

export interface TransactionCursor {
  occurredAt: string; // ISO 8601 UTC timestamp
  id: string; // UUIDv7
}

export function encodeTransactionCursor(cursor: TransactionCursor): string {
  return Buffer.from(
    JSON.stringify({ occurred_at: cursor.occurredAt, id: cursor.id }),
    'utf8',
  ).toString('base64url');
}

export function decodeTransactionCursor(raw: string): TransactionCursor {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as { occurred_at?: unknown; id?: unknown };
    if (
      typeof parsed.occurred_at !== 'string' ||
      Number.isNaN(Date.parse(parsed.occurred_at)) ||
      typeof parsed.id !== 'string' ||
      !isValidUuid(parsed.id)
    ) {
      throw new Error('Invalid cursor structure');
    }
    return {
      occurredAt: parsed.occurred_at,
      id: parsed.id,
    };
  } catch {
    throw badRequest('Invalid pagination cursor', 'INVALID_CURSOR');
  }
}
