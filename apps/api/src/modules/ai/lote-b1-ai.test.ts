import { describe, expect, it } from 'vitest';
import { budgets, categories, transactions, type DbExecutor } from '@fin4ncy/db';
import { executeCopilotTool } from './index.js';

const USER_ID = '0195f1a2-0000-7000-8000-000000000001';
const CAT_FOOD = '0195f1a2-0000-7000-8000-000000000201';
const CAT_TRAVEL = '0195f1a2-0000-7000-8000-000000000202';
const CAT_COFFEE = '0195f1a2-0000-7000-8000-000000000203';

function createBudgetMockDb(data: {
  categories: Array<Record<string, unknown>>;
  budgets: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
}): DbExecutor {
  return {
    select: () => ({
      from: (table: unknown) => {
        let rows: Array<Record<string, unknown>> = [];
        if (table === categories) rows = data.categories;
        else if (table === budgets) rows = data.budgets;
        else if (table === transactions) rows = data.transactions;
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
  } as unknown as DbExecutor;
}

describe('Lote B1 — Item 26: toolGetBudgetStatus respects periodType (monthly, weekly, yearly)', () => {
  it('evaluates monthly, weekly (periodStart..+6d), and yearly (YYYY-01-01..YYYY-12-31) budgets accurately', async () => {
    const db = createBudgetMockDb({
      categories: [
        { id: CAT_FOOD, name: 'Alimentação' },
        { id: CAT_TRAVEL, name: 'Viagens' },
        { id: CAT_COFFEE, name: 'Café' },
      ],
      budgets: [
        // Monthly budget for March 2026
        {
          id: '0195f1a2-0000-7000-8000-000000000301',
          userId: USER_ID,
          categoryId: CAT_FOOD,
          periodType: 'monthly',
          periodStart: '2026-03-01',
          limitCents: 100_000,
          alertThresholdPct: 80,
        },
        // Yearly budget starting Jan 1, 2026 -> MUST appear when querying 2026-03 and sum whole year!
        {
          id: '0195f1a2-0000-7000-8000-000000000302',
          userId: USER_ID,
          categoryId: CAT_TRAVEL,
          periodType: 'yearly',
          periodStart: '2026-01-01',
          limitCents: 500_000,
          alertThresholdPct: 80,
        },
        // Weekly budget for 2026-03-09..2026-03-15 -> MUST only sum expenses in that 7-day window!
        {
          id: '0195f1a2-0000-7000-8000-000000000303',
          userId: USER_ID,
          categoryId: CAT_COFFEE,
          periodType: 'weekly',
          periodStart: '2026-03-09',
          limitCents: 10_000,
          alertThresholdPct: 80,
        },
        // Monthly budget for February 2026 -> MUST NOT appear for 2026-03
        {
          id: '0195f1a2-0000-7000-8000-000000000304',
          userId: USER_ID,
          categoryId: CAT_FOOD,
          periodType: 'monthly',
          periodStart: '2026-02-01',
          limitCents: 80_000,
          alertThresholdPct: 80,
        },
      ],
      transactions: [
        // Food in March: 30_000 (and 20_000 in Jan which should NOT count for March monthly budget)
        { categoryId: CAT_FOOD, amountCents: 30_000, occurredOn: '2026-03-10' },
        { categoryId: CAT_FOOD, amountCents: 20_000, occurredOn: '2026-01-15' },
        // Travel across Jan, Mar, Nov 2026: 100_000 + 50_000 + 75_000 = 225_000 (and 2025 excluded)
        { categoryId: CAT_TRAVEL, amountCents: 100_000, occurredOn: '2026-01-20' },
        { categoryId: CAT_TRAVEL, amountCents: 50_000, occurredOn: '2026-03-12' },
        { categoryId: CAT_TRAVEL, amountCents: 75_000, occurredOn: '2026-11-05' },
        { categoryId: CAT_TRAVEL, amountCents: 99_000, occurredOn: '2025-12-20' },
        // Coffee: 2_500 on 2026-03-09 (in week), 3_000 on 2026-03-15 (in week), 4_000 on 2026-03-16 (outside week!)
        { categoryId: CAT_COFFEE, amountCents: 2_500, occurredOn: '2026-03-09' },
        { categoryId: CAT_COFFEE, amountCents: 3_000, occurredOn: '2026-03-15' },
        { categoryId: CAT_COFFEE, amountCents: 4_000, occurredOn: '2026-03-16' },
      ],
    });

    const result = await executeCopilotTool(db, USER_ID, 'get_budget_status', { month: '2026-03' });
    expect(result.ok).toBe(true);

    const data = result.data as {
      budgets: Array<{
        budget_id: string;
        period_type?: string;
        spent_cents: number;
      }>;
    };

    expect(data.budgets).toHaveLength(3);

    const monthly = data.budgets.find((b) => b.budget_id === '0195f1a2-0000-7000-8000-000000000301');
    const yearly = data.budgets.find((b) => b.budget_id === '0195f1a2-0000-7000-8000-000000000302');
    const weekly = data.budgets.find((b) => b.budget_id === '0195f1a2-0000-7000-8000-000000000303');

    expect(monthly).toBeDefined();
    expect(monthly?.period_type).toBe('monthly');
    expect(monthly?.spent_cents).toBe(30_000);

    expect(yearly).toBeDefined();
    expect(yearly?.period_type).toBe('yearly');
    expect(yearly?.spent_cents).toBe(225_000);

    expect(weekly).toBeDefined();
    expect(weekly?.period_type).toBe('weekly');
    expect(weekly?.spent_cents).toBe(5_500);
  });
});
