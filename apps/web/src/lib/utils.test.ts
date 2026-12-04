import { describe, expect, it } from 'vitest';
import { formatDayHeading, groupTransactionsByDay, parseDigitsToCents, toDateKey } from './utils';

describe('frontend utils', () => {
  it('parses numeric mask digits into exact integer cents', () => {
    expect(parseDigitsToCents('')).toBe(0);
    expect(parseDigitsToCents('8990')).toBe(8990);
    expect(parseDigitsToCents('R$ 1.234,56')).toBe(123456);
    expect(parseDigitsToCents('abc')).toBe(0);
  });

  it('formats day headings for Hoje, Ontem and older dates', () => {
    const now = new Date('2026-12-03T15:00:00Z');
    expect(formatDayHeading(toDateKey('2026-12-03T12:00:00Z'), now)).toBe('Hoje');
    expect(formatDayHeading(toDateKey('2026-12-02T12:00:00Z'), now)).toBe('Ontem');
  });

  it('groups transactions descending by day', () => {
    const now = new Date('2026-12-03T15:00:00Z');
    const groups = groupTransactionsByDay(
      [
        { id: '1', occurred_at: '2026-12-01T12:00:00Z' },
        { id: '2', occurred_at: '2026-12-03T11:00:00Z' },
        { id: '3', occurred_at: '2026-12-03T09:00:00Z' }
      ],
      now
    );

    expect(groups).toHaveLength(2);
    expect(groups[0]?.label).toBe('Hoje');
    expect(groups[0]?.items).toHaveLength(2);
    expect(groups[1]?.items).toHaveLength(1);
  });
});
