import { createRoute, z } from '@hono/zod-openapi';
import {
  accounts,
  and,
  categories,
  eq,
  gte,
  isNull,
  lte,
  ne,
  sql,
  transactions,
  withUserContext,
} from '@fin4ncy/db';
import { requireAuth } from '../middleware/auth.js';
import { createRouter } from '../types.js';
import { CurrencySchema, MoneyCentsSchema, UuidSchema } from './schemas.js';

const analyticsRoutes = createRouter();
analyticsRoutes.use('*', requireAuth);

const DateQuerySchema = z.object({
  date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD'),
  date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD'),
  account_id: UuidSchema.optional(),
});

// GET /analytics/summary
const summaryRoute = createRoute({
  method: 'get',
  path: '/summary',
  tags: ['Analytics'],
  summary: 'Deterministic SQL summary of income, expense, net, and total account balance (excludes transfers)',
  security: [{ bearerAuth: [] }],
  request: { query: DateQuerySchema },
  responses: {
    200: {
      description: 'Period summary',
      content: {
        'application/json': {
          schema: z.object({
            data: z.object({
              currency: CurrencySchema,
              total_income_cents: MoneyCentsSchema,
              total_expense_cents: MoneyCentsSchema,
              net_cents: MoneyCentsSchema,
              total_balance_cents: MoneyCentsSchema,
              pending_review_count: z.number().int(),
            }),
          }),
        },
      },
    },
  },
});

analyticsRoutes.openapi(summaryRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { date_from, date_to, account_id } = c.req.valid('query');

  const data = await withUserContext(db, userId, async (tx) => {
    const txConditions = [
      eq(transactions.userId, userId),
      isNull(transactions.deletedAt),
      ne(transactions.type, 'transfer'),
      gte(transactions.occurredOn, date_from),
      lte(transactions.occurredOn, date_to),
    ];
    if (account_id) txConditions.push(eq(transactions.accountId, account_id));

    const [totals] = await tx
      .select({
        income: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'income' THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
        expense: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'expense' THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
        pendingReview: sql<number>`COUNT(*) FILTER (WHERE ${transactions.needsReview} = TRUE)::int`,
      })
      .from(transactions)
      .where(and(...txConditions));

    const accConditions = [
      eq(accounts.userId, userId),
      isNull(accounts.deletedAt),
      eq(accounts.isArchived, false),
    ];
    if (account_id) accConditions.push(eq(accounts.id, account_id));

    const [bal] = await tx
      .select({
        totalBalance: sql<number>`COALESCE(SUM(${accounts.cachedBalanceCents}), 0)::bigint`,
      })
      .from(accounts)
      .where(and(...accConditions));

    const totalIncome = Number(totals?.income ?? 0);
    const totalExpense = Number(totals?.expense ?? 0);

    return {
      currency: 'BRL',
      total_income_cents: totalIncome,
      total_expense_cents: totalExpense,
      net_cents: totalIncome - totalExpense,
      total_balance_cents: Number(bal?.totalBalance ?? 0),
      pending_review_count: Number(totals?.pendingReview ?? 0),
    };
  });

  return c.json({ data }, 200);
});

// GET /analytics/by-category
const byCategoryRoute = createRoute({
  method: 'get',
  path: '/by-category',
  tags: ['Analytics'],
  summary: 'Deterministic SQL breakdown by category (excludes transfers)',
  security: [{ bearerAuth: [] }],
  request: {
    query: DateQuerySchema.extend({
      type: z.enum(['expense', 'income']).default('expense'),
    }),
  },
  responses: {
    200: {
      description: 'Category breakdown',
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(
              z.object({
                category_id: UuidSchema.nullable(),
                category_name: z.string(),
                total_cents: MoneyCentsSchema,
                percentage: z.number(),
                transaction_count: z.number().int(),
              }),
            ),
          }),
        },
      },
    },
  },
});

analyticsRoutes.openapi(byCategoryRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { date_from, date_to, account_id, type } = c.req.valid('query');

  const data = await withUserContext(db, userId, async (tx) => {
    const conditions = [
      eq(transactions.userId, userId),
      isNull(transactions.deletedAt),
      eq(transactions.type, type),
      gte(transactions.occurredOn, date_from),
      lte(transactions.occurredOn, date_to),
    ];
    if (account_id) conditions.push(eq(transactions.accountId, account_id));

    const rows = await tx
      .select({
        categoryId: transactions.categoryId,
        categoryName: sql<string>`COALESCE(${categories.name}, 'Sem categoria')`,
        totalCents: sql<number>`COALESCE(SUM(${transactions.amountCents}), 0)::bigint`,
        txCount: sql<number>`COUNT(*)::int`,
      })
      .from(transactions)
      .leftJoin(categories, eq(transactions.categoryId, categories.id))
      .where(and(...conditions))
      .groupBy(transactions.categoryId, categories.name)
      .orderBy(sql`SUM(${transactions.amountCents}) DESC`);

    const grandTotal = rows.reduce((acc, r) => acc + Number(r.totalCents), 0);

    return rows.map((r) => {
      const totalCents = Number(r.totalCents);
      return {
        category_id: r.categoryId,
        category_name: r.categoryName,
        total_cents: totalCents,
        percentage: grandTotal > 0 ? Math.round((totalCents / grandTotal) * 10000) / 100 : 0,
        transaction_count: Number(r.txCount),
      };
    });
  });

  return c.json({ data }, 200);
});

export function buildCashflowBucketSql(granularity: 'day' | 'week' | 'month') {
  const truncLit = sql.raw(`'${granularity}'`);
  return sql<string>`to_char(date_trunc(${truncLit}, ${transactions.occurredOn}::timestamp), 'YYYY-MM-DD')`;
}

// GET /analytics/cashflow
const cashflowRoute = createRoute({
  method: 'get',
  path: '/cashflow',
  tags: ['Analytics'],
  summary: 'Deterministic SQL cashflow time-series (excludes transfers)',
  security: [{ bearerAuth: [] }],
  request: {
    query: DateQuerySchema.extend({
      granularity: z.enum(['day', 'week', 'month']).default('month'),
    }),
  },
  responses: {
    200: {
      description: 'Cashflow series',
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(
              z.object({
                bucket: z.string(),
                income_cents: MoneyCentsSchema,
                expense_cents: MoneyCentsSchema,
                net_cents: MoneyCentsSchema,
              }),
            ),
          }),
        },
      },
    },
  },
});

analyticsRoutes.openapi(cashflowRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { date_from, date_to, account_id, granularity } = c.req.valid('query');

  const data = await withUserContext(db, userId, async (tx) => {
    const conditions = [
      eq(transactions.userId, userId),
      isNull(transactions.deletedAt),
      ne(transactions.type, 'transfer'),
      gte(transactions.occurredOn, date_from),
      lte(transactions.occurredOn, date_to),
    ];
    if (account_id) conditions.push(eq(transactions.accountId, account_id));

    const bucketExpr = buildCashflowBucketSql(granularity);

    const rows = await tx
      .select({
        bucket: bucketExpr,
        income: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'income' THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
        expense: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.type} = 'expense' THEN ${transactions.amountCents} ELSE 0 END), 0)::bigint`,
      })
      .from(transactions)
      .where(and(...conditions))
      .groupBy(sql`1`)
      .orderBy(sql`1`);

    return rows.map((r) => {
      const income = Number(r.income);
      const expense = Number(r.expense);
      return {
        bucket: r.bucket,
        income_cents: income,
        expense_cents: expense,
        net_cents: income - expense,
      };
    });
  });

  return c.json({ data }, 200);
});

export { analyticsRoutes };
