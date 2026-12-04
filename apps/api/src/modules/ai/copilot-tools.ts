import {
  DEFAULT_CURRENCY,
  formatCents,
  normalizeDescription,
  type CopilotCitation,
} from '@fin4ncy/shared';
import {
  accounts,
  and,
  budgets,
  categories,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  or,
  transactions,
  type DbExecutor,
} from '@fin4ncy/db';
import { z } from 'zod';

export type CopilotToolName =
  | 'get_spending_by_category'
  | 'compare_months'
  | 'search_transactions'
  | 'get_budget_status'
  | 'get_account_balances'
  | 'get_recurring_commitments'
  | 'forecast_cashflow';

export interface CopilotToolExecutionResult {
  name: CopilotToolName;
  ok: boolean;
  summary: string;
  data: Record<string, unknown>;
  citations: CopilotCitation[];
}

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: CopilotToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * Strict read-only tool definitions exposed to the LLM.
 * SECURITY INVARIANT: `user_id` / `userId` MUST NEVER appear in any tool schema;
 * it is always injected by the backend runtime from the authenticated session.
 */
export const COPILOT_TOOL_DEFINITIONS: readonly OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_spending_by_category',
      description:
        'Retorna o total de gastos ou receitas agrupados por categoria em centavos (BRL) para um período, excluindo transferências internas.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['start_date', 'end_date'],
        properties: {
          start_date: { type: 'string', description: 'Data inicial YYYY-MM-DD' },
          end_date: { type: 'string', description: 'Data final YYYY-MM-DD' },
          account_ids: { type: 'array', items: { type: 'string' } },
          type: { type: 'string', enum: ['expense', 'income'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compare_months',
      description:
        'Compara despesas e receitas entre dois meses (YYYY-MM), retornando variação absoluta em centavos e percentual.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['month_a', 'month_b'],
        properties: {
          month_a: { type: 'string', description: 'Primeiro mês YYYY-MM' },
          month_b: { type: 'string', description: 'Segundo mês YYYY-MM' },
          group_by: { type: 'string', enum: ['category', 'account'] },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_transactions',
      description:
        'Busca transações reais do usuário por texto, categoria, faixa de valor ou período. Retorna IDs UUIDv7 citáveis.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          category_id: { type: 'string' },
          min_amount_cents: { type: 'integer', minimum: 0 },
          max_amount_cents: { type: 'integer', minimum: 0 },
          start_date: { type: 'string', description: 'YYYY-MM-DD' },
          end_date: { type: 'string', description: 'YYYY-MM-DD' },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_budget_status',
      description:
        'Retorna o status dos orçamentos do mês (limite, gasto atual, restante e percentual usado em centavos).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['month'],
        properties: {
          month: { type: 'string', description: 'Mês de referência YYYY-MM' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_account_balances',
      description:
        'Retorna o saldo atual em centavos de cada conta/cartão do usuário e o saldo consolidado.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          include_archived: { type: 'boolean' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_recurring_commitments',
      description:
        'Identifica compromissos recorrentes/assinaturas com base no histórico recente do usuário e estima o total mensal.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          horizon_days: { type: 'integer', minimum: 7, maximum: 90 },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'forecast_cashflow',
      description:
        'Projeta deterministicamente o fluxo de caixa para os próximos meses com base no saldo atual e na média mensal de receitas e despesas.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          months_ahead: { type: 'integer', minimum: 1, maximum: 6 },
        },
      },
    },
  },
];

const spendingArgsSchema = z.object({
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  account_ids: z.array(z.string().uuid()).optional(),
  type: z.enum(['expense', 'income']).default('expense'),
});

const compareMonthsArgsSchema = z.object({
  month_a: z.string().regex(/^\d{4}-\d{2}$/),
  month_b: z.string().regex(/^\d{4}-\d{2}$/),
  group_by: z.enum(['category', 'account']).default('category'),
});

const searchTxArgsSchema = z.object({
  query: z.string().max(120).optional(),
  category_id: z.string().uuid().optional(),
  min_amount_cents: z.number().int().min(0).optional(),
  max_amount_cents: z.number().int().min(0).optional(),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.number().int().min(1).max(50).default(10),
});

const budgetArgsSchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

const balancesArgsSchema = z.object({
  include_archived: z.boolean().default(false),
});

const recurringArgsSchema = z.object({
  horizon_days: z.number().int().min(7).max(90).default(30),
});

const forecastArgsSchema = z.object({
  months_ahead: z.number().int().min(1).max(6).default(3),
});

function monthBounds(ym: string): { start: string; end: string } {
  const [yStr, mStr] = ym.split('-');
  const year = Number.parseInt(yStr ?? '2026', 10);
  const month = Number.parseInt(mStr ?? '1', 10);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    start: `${year}-${pad(month)}-01`,
    end: `${year}-${pad(month)}-${pad(lastDay)}`,
  };
}

async function loadCategoryNameMap(db: DbExecutor, userId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(and(eq(categories.userId, userId), isNull(categories.deletedAt)));

  const map = new Map<string, string>();
  for (const row of rows) {
    map.set(row.id, row.name);
  }
  return map;
}

export async function toolGetSpendingByCategory(
  db: DbExecutor,
  userId: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  const args = spendingArgsSchema.parse(rawArgs);
  const catNames = await loadCategoryNameMap(db, userId);

  const conditions = [
    eq(transactions.userId, userId),
    eq(transactions.type, args.type),
    isNull(transactions.deletedAt),
    gte(transactions.occurredOn, args.start_date),
    lte(transactions.occurredOn, args.end_date),
  ];

  if (args.account_ids && args.account_ids.length > 0) {
    conditions.push(inArray(transactions.accountId, args.account_ids));
  }

  const rows = await db
    .select({
      id: transactions.id,
      categoryId: transactions.categoryId,
      amountCents: transactions.amountCents,
      description: transactions.description,
      occurredAt: transactions.occurredAt,
    })
    .from(transactions)
    .where(and(...conditions))
    .orderBy(desc(transactions.amountCents));

  const totals = new Map<string, { categoryId: string | null; name: string; totalCents: number; count: number }>();
  let grandTotalCents = 0;

  for (const row of rows) {
    grandTotalCents += row.amountCents;
    const key = row.categoryId ?? 'uncategorized';
    const name = row.categoryId ? (catNames.get(row.categoryId) ?? 'Sem categoria') : 'A Categorizar';
    const curr = totals.get(key);
    if (curr) {
      curr.totalCents += row.amountCents;
      curr.count += 1;
    } else {
      totals.set(key, {
        categoryId: row.categoryId,
        name,
        totalCents: row.amountCents,
        count: 1,
      });
    }
  }

  const breakdown = [...totals.values()]
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((item) => ({
      ...item,
      percentage: grandTotalCents > 0 ? Number(((item.totalCents / grandTotalCents) * 100).toFixed(1)) : 0,
    }));

  const citations: CopilotCitation[] = rows.slice(0, 5).map((r) => ({
    transaction_id: r.id,
    description: r.description,
    amount_cents: r.amountCents,
    occurred_at: r.occurredAt instanceof Date ? r.occurredAt.toISOString() : String(r.occurredAt),
    ...(r.categoryId && catNames.get(r.categoryId)
      ? { category_name: catNames.get(r.categoryId) }
      : {}),
  }));

  return {
    name: 'get_spending_by_category',
    ok: true,
    summary: `Total de ${formatCents(grandTotalCents, DEFAULT_CURRENCY)} em ${rows.length} transação(ões) entre ${args.start_date} e ${args.end_date}.`,
    data: {
      currency: DEFAULT_CURRENCY,
      start_date: args.start_date,
      end_date: args.end_date,
      type: args.type,
      total_cents: grandTotalCents,
      transaction_count: rows.length,
      categories: breakdown,
    },
    citations,
  };
}

export async function toolCompareMonths(
  db: DbExecutor,
  userId: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  const args = compareMonthsArgsSchema.parse(rawArgs);
  const boundsA = monthBounds(args.month_a);
  const boundsB = monthBounds(args.month_b);

  const [rowsA, rowsB] = await Promise.all([
    db
      .select({
        type: transactions.type,
        amountCents: transactions.amountCents,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          isNull(transactions.deletedAt),
          gte(transactions.occurredOn, boundsA.start),
          lte(transactions.occurredOn, boundsA.end),
        ),
      ),
    db
      .select({
        type: transactions.type,
        amountCents: transactions.amountCents,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          isNull(transactions.deletedAt),
          gte(transactions.occurredOn, boundsB.start),
          lte(transactions.occurredOn, boundsB.end),
        ),
      ),
  ]);

  const sumByType = (rows: Array<{ type: string; amountCents: number }>) => {
    let expense = 0;
    let income = 0;
    for (const r of rows) {
      if (r.type === 'expense') expense += r.amountCents;
      if (r.type === 'income') income += r.amountCents;
    }
    return { expense, income };
  };

  const a = sumByType(rowsA);
  const b = sumByType(rowsB);
  const deltaExpenseCents = b.expense - a.expense;
  const deltaExpensePct =
    a.expense > 0 ? Number(((deltaExpenseCents / a.expense) * 100).toFixed(1)) : null;

  return {
    name: 'compare_months',
    ok: true,
    summary: `Despesas em ${args.month_a}: ${formatCents(a.expense, DEFAULT_CURRENCY)} vs ${args.month_b}: ${formatCents(b.expense, DEFAULT_CURRENCY)} (variação de ${formatCents(deltaExpenseCents, DEFAULT_CURRENCY)}).`,
    data: {
      currency: DEFAULT_CURRENCY,
      month_a: { month: args.month_a, expense_cents: a.expense, income_cents: a.income },
      month_b: { month: args.month_b, expense_cents: b.expense, income_cents: b.income },
      delta_expense_cents: deltaExpenseCents,
      delta_expense_pct: deltaExpensePct,
    },
    citations: [],
  };
}

export async function toolSearchTransactions(
  db: DbExecutor,
  userId: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  const args = searchTxArgsSchema.parse(rawArgs);
  const catNames = await loadCategoryNameMap(db, userId);

  const conditions = [eq(transactions.userId, userId), isNull(transactions.deletedAt)];

  if (args.query?.trim()) {
    const pattern = `%${args.query.trim()}%`;
    conditions.push(
      or(ilike(transactions.description, pattern), ilike(transactions.merchantName, pattern))!,
    );
  }
  if (args.category_id) {
    conditions.push(eq(transactions.categoryId, args.category_id));
  }
  if (args.min_amount_cents !== undefined) {
    conditions.push(gte(transactions.amountCents, args.min_amount_cents));
  }
  if (args.max_amount_cents !== undefined) {
    conditions.push(lte(transactions.amountCents, args.max_amount_cents));
  }
  if (args.start_date) {
    conditions.push(gte(transactions.occurredOn, args.start_date));
  }
  if (args.end_date) {
    conditions.push(lte(transactions.occurredOn, args.end_date));
  }

  const rows = await db
    .select({
      id: transactions.id,
      description: transactions.description,
      merchantName: transactions.merchantName,
      amountCents: transactions.amountCents,
      type: transactions.type,
      occurredAt: transactions.occurredAt,
      categoryId: transactions.categoryId,
    })
    .from(transactions)
    .where(and(...conditions))
    .orderBy(desc(transactions.occurredAt))
    .limit(args.limit);

  const citations: CopilotCitation[] = rows.map((r) => ({
    transaction_id: r.id,
    description: r.description,
    amount_cents: r.amountCents,
    occurred_at: r.occurredAt instanceof Date ? r.occurredAt.toISOString() : String(r.occurredAt),
    ...(r.categoryId && catNames.get(r.categoryId)
      ? { category_name: catNames.get(r.categoryId) }
      : {}),
  }));

  const totalCents = rows.reduce((acc, r) => acc + r.amountCents, 0);

  return {
    name: 'search_transactions',
    ok: true,
    summary: `Encontrada(s) ${rows.length} transação(ões) somando ${formatCents(totalCents, DEFAULT_CURRENCY)}.`,
    data: {
      currency: DEFAULT_CURRENCY,
      count: rows.length,
      total_cents: totalCents,
      transactions: rows.map((r) => ({
        id: r.id,
        description: r.description,
        merchant_name: r.merchantName,
        amount_cents: r.amountCents,
        type: r.type,
        occurred_at: r.occurredAt instanceof Date ? r.occurredAt.toISOString() : String(r.occurredAt),
        category_name: r.categoryId ? (catNames.get(r.categoryId) ?? null) : null,
      })),
    },
    citations,
  };
}

function addDaysIso(isoDate: string, days: number): string {
  const [yStr, mStr, dStr] = isoDate.split('-');
  const dt = new Date(
    Date.UTC(Number.parseInt(yStr ?? '2026', 10), Number.parseInt(mStr ?? '1', 10) - 1, Number.parseInt(dStr ?? '1', 10) + days),
  );
  return dt.toISOString().slice(0, 10);
}

function budgetPeriodBounds(
  periodType: string | null | undefined,
  periodStart: string,
): { start: string; end: string } {
  if (periodType === 'yearly') {
    const year = periodStart.slice(0, 4);
    return { start: `${year}-01-01`, end: `${year}-12-31` };
  }
  if (periodType === 'weekly') {
    return { start: periodStart, end: addDaysIso(periodStart, 6) };
  }
  return monthBounds(periodStart.slice(0, 7));
}

export async function toolGetBudgetStatus(
  db: DbExecutor,
  userId: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  const args = budgetArgsSchema.parse(rawArgs);
  const bounds = monthBounds(args.month);
  const catNames = await loadCategoryNameMap(db, userId);

  const rawUserBudgets = await db
    .select({
      id: budgets.id,
      categoryId: budgets.categoryId,
      periodType: budgets.periodType,
      periodStart: budgets.periodStart,
      limitCents: budgets.limitCents,
      alertThresholdPct: budgets.alertThresholdPct,
    })
    .from(budgets)
    .where(
      and(
        eq(budgets.userId, userId),
        isNull(budgets.deletedAt),
        lte(budgets.periodStart, bounds.end),
      ),
    );

  // Filter budgets whose effective period [bStart, bEnd] overlaps the requested month
  const activeBudgets = rawUserBudgets
    .map((b) => {
      const periodType = b.periodType ?? 'monthly';
      const period = b.periodStart ? budgetPeriodBounds(periodType, b.periodStart) : bounds;
      return { ...b, periodType, periodStartBound: period.start, periodEndBound: period.end };
    })
    .filter((b) => b.periodStartBound <= bounds.end && b.periodEndBound >= bounds.start);

  // Compute the union date window across the requested month and all active budgets
  let queryStart = bounds.start;
  let queryEnd = bounds.end;
  for (const b of activeBudgets) {
    if (b.periodStartBound < queryStart) queryStart = b.periodStartBound;
    if (b.periodEndBound > queryEnd) queryEnd = b.periodEndBound;
  }

  const rawExpenses = await db
    .select({
      categoryId: transactions.categoryId,
      amountCents: transactions.amountCents,
      occurredOn: transactions.occurredOn,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.type, 'expense'),
        isNull(transactions.deletedAt),
        gte(transactions.occurredOn, queryStart),
        lte(transactions.occurredOn, queryEnd),
      ),
    );

  const expensesInWindow = rawExpenses.filter((tx) => {
    if (!tx.occurredOn) return true;
    return tx.occurredOn >= queryStart && tx.occurredOn <= queryEnd;
  });

  let totalSpentCents = 0;
  for (const tx of expensesInWindow) {
    if (!tx.occurredOn || (tx.occurredOn >= bounds.start && tx.occurredOn <= bounds.end)) {
      totalSpentCents += tx.amountCents;
    }
  }

  const statuses = activeBudgets.map((b) => {
    let spentCents = 0;
    for (const tx of expensesInWindow) {
      if (tx.occurredOn && (tx.occurredOn < b.periodStartBound || tx.occurredOn > b.periodEndBound)) {
        continue;
      }
      if (b.categoryId && tx.categoryId !== b.categoryId) {
        continue;
      }
      spentCents += tx.amountCents;
    }

    const remainingCents = b.limitCents - spentCents;
    const percentageUsed =
      b.limitCents > 0 ? Number(((spentCents / b.limitCents) * 100).toFixed(1)) : 0;
    return {
      budget_id: b.id,
      category_id: b.categoryId,
      category_name: b.categoryId ? (catNames.get(b.categoryId) ?? 'Categoria') : 'Orçamento Global',
      period_type: b.periodType,
      period_start: b.periodStartBound,
      period_end: b.periodEndBound,
      limit_cents: b.limitCents,
      spent_cents: spentCents,
      remaining_cents: remainingCents,
      percentage_used: percentageUsed,
      alert_triggered: percentageUsed >= b.alertThresholdPct,
    };
  });

  return {
    name: 'get_budget_status',
    ok: true,
    summary: `${statuses.length} orçamento(s) avaliado(s) em ${args.month}; gasto total no mês: ${formatCents(totalSpentCents, DEFAULT_CURRENCY)}.`,
    data: {
      month: args.month,
      currency: DEFAULT_CURRENCY,
      total_spent_cents: totalSpentCents,
      budgets: statuses,
    },
    citations: [],
  };
}

export async function toolGetAccountBalances(
  db: DbExecutor,
  userId: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  const args = balancesArgsSchema.parse(rawArgs ?? {});

  const conditions = [eq(accounts.userId, userId), isNull(accounts.deletedAt)];
  if (!args.include_archived) {
    conditions.push(eq(accounts.isArchived, false));
  }

  const rows = await db
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      currency: accounts.currency,
      cachedBalanceCents: accounts.cachedBalanceCents,
      includeInNetWorth: accounts.includeInNetWorth,
    })
    .from(accounts)
    .where(and(...conditions));

  const netWorthCents = rows.reduce(
    (acc, a) => (a.includeInNetWorth ? acc + a.cachedBalanceCents : acc),
    0,
  );

  return {
    name: 'get_account_balances',
    ok: true,
    summary: `Saldo consolidado de ${formatCents(netWorthCents, DEFAULT_CURRENCY)} em ${rows.length} conta(s).`,
    data: {
      currency: DEFAULT_CURRENCY,
      net_worth_cents: netWorthCents,
      accounts: rows.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        currency: a.currency,
        balance_cents: a.cachedBalanceCents,
      })),
    },
    citations: [],
  };
}

export async function toolGetRecurringCommitments(
  db: DbExecutor,
  userId: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  const args = recurringArgsSchema.parse(rawArgs ?? {});
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const recentExpenses = await db
    .select({
      id: transactions.id,
      description: transactions.description,
      merchantName: transactions.merchantName,
      amountCents: transactions.amountCents,
      occurredAt: transactions.occurredAt,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.type, 'expense'),
        isNull(transactions.deletedAt),
        gte(transactions.occurredOn, since),
      ),
    )
    .orderBy(desc(transactions.occurredAt));

  const grouped = new Map<
    string,
    { label: string; amounts: number[]; lastTx: (typeof recentExpenses)[number] }
  >();

  for (const tx of recentExpenses) {
    const key = normalizeDescription(tx.merchantName ?? tx.description);
    if (!key) continue;
    const entry = grouped.get(key);
    if (entry) {
      entry.amounts.push(tx.amountCents);
    } else {
      grouped.set(key, {
        label: tx.merchantName ?? tx.description,
        amounts: [tx.amountCents],
        lastTx: tx,
      });
    }
  }

  const commitments: Array<{
    name: string;
    estimated_amount_cents: number;
    occurrences_90d: number;
    last_transaction_id: string;
  }> = [];
  const citations: CopilotCitation[] = [];

  for (const group of grouped.values()) {
    if (group.amounts.length < 2) continue;
    const avg = Math.round(
      group.amounts.reduce((a, b) => a + b, 0) / group.amounts.length,
    );
    const maxDeviation = Math.max(...group.amounts.map((v) => Math.abs(v - avg)));
    if (avg > 0 && maxDeviation / avg <= 0.15) {
      commitments.push({
        name: group.label,
        estimated_amount_cents: avg,
        occurrences_90d: group.amounts.length,
        last_transaction_id: group.lastTx.id,
      });
      citations.push({
        transaction_id: group.lastTx.id,
        description: group.lastTx.description,
        amount_cents: group.lastTx.amountCents,
        occurred_at:
          group.lastTx.occurredAt instanceof Date
            ? group.lastTx.occurredAt.toISOString()
            : String(group.lastTx.occurredAt),
      });
    }
  }

  const totalMonthlyCents = commitments.reduce((acc, c) => acc + c.estimated_amount_cents, 0);

  return {
    name: 'get_recurring_commitments',
    ok: true,
    summary: `Identificados ${commitments.length} compromisso(s) recorrente(s) (~${formatCents(totalMonthlyCents, DEFAULT_CURRENCY)}/mês) para os próximos ${args.horizon_days} dias.`,
    data: {
      horizon_days: args.horizon_days,
      currency: DEFAULT_CURRENCY,
      estimated_monthly_total_cents: totalMonthlyCents,
      commitments,
    },
    citations: citations.slice(0, 5),
  };
}

export async function toolForecastCashflow(
  db: DbExecutor,
  userId: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  const args = forecastArgsSchema.parse(rawArgs ?? {});
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const [userAccounts, recentTx] = await Promise.all([
    db
      .select({
        cachedBalanceCents: accounts.cachedBalanceCents,
        includeInNetWorth: accounts.includeInNetWorth,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          eq(accounts.isArchived, false),
          isNull(accounts.deletedAt),
        ),
      ),
    db
      .select({
        type: transactions.type,
        amountCents: transactions.amountCents,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          isNull(transactions.deletedAt),
          gte(transactions.occurredOn, since),
        ),
      ),
  ]);

  const currentBalanceCents = userAccounts.reduce(
    (acc, a) => (a.includeInNetWorth ? acc + a.cachedBalanceCents : acc),
    0,
  );

  let totalIncome90d = 0;
  let totalExpense90d = 0;
  for (const tx of recentTx) {
    if (tx.type === 'income') totalIncome90d += tx.amountCents;
    if (tx.type === 'expense') totalExpense90d += tx.amountCents;
  }

  const avgMonthlyIncomeCents = Math.round(totalIncome90d / 3);
  const avgMonthlyExpenseCents = Math.round(totalExpense90d / 3);
  const monthlyNetCents = avgMonthlyIncomeCents - avgMonthlyExpenseCents;

  const now = new Date();
  const projections = [];
  let runningBalance = currentBalanceCents;

  for (let i = 1; i <= args.months_ahead; i++) {
    runningBalance += monthlyNetCents;
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    projections.push({
      month,
      projected_income_cents: avgMonthlyIncomeCents,
      projected_expense_cents: avgMonthlyExpenseCents,
      projected_net_cents: monthlyNetCents,
      projected_ending_balance_cents: runningBalance,
    });
  }

  return {
    name: 'forecast_cashflow',
    ok: true,
    summary: `Saldo atual ${formatCents(currentBalanceCents, DEFAULT_CURRENCY)}; projeção líquida mensal de ${formatCents(monthlyNetCents, DEFAULT_CURRENCY)} pelos próximos ${args.months_ahead} mês(es).`,
    data: {
      currency: DEFAULT_CURRENCY,
      current_balance_cents: currentBalanceCents,
      avg_monthly_income_cents: avgMonthlyIncomeCents,
      avg_monthly_expense_cents: avgMonthlyExpenseCents,
      projections,
    },
    citations: [],
  };
}

/**
 * Central dispatcher for all 7 read-only Copilot tools.
 * Always executes with the runtime-authenticated `userId`.
 */
export async function executeCopilotTool(
  db: DbExecutor,
  userId: string,
  name: string,
  rawArgs: unknown,
): Promise<CopilotToolExecutionResult> {
  try {
    switch (name as CopilotToolName) {
      case 'get_spending_by_category':
        return await toolGetSpendingByCategory(db, userId, rawArgs);
      case 'compare_months':
        return await toolCompareMonths(db, userId, rawArgs);
      case 'search_transactions':
        return await toolSearchTransactions(db, userId, rawArgs);
      case 'get_budget_status':
        return await toolGetBudgetStatus(db, userId, rawArgs);
      case 'get_account_balances':
        return await toolGetAccountBalances(db, userId, rawArgs);
      case 'get_recurring_commitments':
        return await toolGetRecurringCommitments(db, userId, rawArgs);
      case 'forecast_cashflow':
        return await toolForecastCashflow(db, userId, rawArgs);
      default:
        return {
          name: 'search_transactions',
          ok: false,
          summary: `Tool desconhecida: ${name}`,
          data: { error: `Unknown tool: ${name}` },
          citations: [],
        };
    }
  } catch (err) {
    return {
      name: (name as CopilotToolName) || 'search_transactions',
      ok: false,
      summary: `Erro ao executar ${name}: ${err instanceof Error ? err.message : 'erro inesperado'}`,
      data: { error: err instanceof Error ? err.message : 'unknown error' },
      citations: [],
    };
  }
}
