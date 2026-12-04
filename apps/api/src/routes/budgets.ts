import { createRoute, z } from '@hono/zod-openapi';
import {
  and,
  asc,
  budgets,
  categories,
  eq,
  gte,
  isNull,
  lte,
  sql,
  transactions,
  users,
  withUserContext,
  type DbExecutor,
} from '@fin4ncy/db';
import {
  DEFAULT_TIMEZONE,
  formatDateInTimezone,
  generateUuidV7,
  normalizeMonthToPeriodStart,
} from '@fin4ncy/shared';
import { notFound, unprocessable } from '../lib/errors.js';
import { assertOwnedCategory } from '../lib/ownership.js';
import { requireAuth } from '../middleware/auth.js';
import { createRouter } from '../types.js';
import {
  BudgetPeriodTypeSchema,
  CurrencySchema,
  ErrorResponses,
  MoneyCentsSchema,
  PositiveCentsSchema,
  UuidSchema,
} from './schemas.js';

const budgetRoutes = createRouter();
budgetRoutes.use('*', requireAuth);

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const BudgetSchema = z
  .object({
    id: UuidSchema,
    category_id: UuidSchema.nullable(),
    period_type: BudgetPeriodTypeSchema,
    period_start: z.string(),
    currency: CurrencySchema,
    limit_cents: PositiveCentsSchema,
    spent_cents: MoneyCentsSchema,
    remaining_cents: MoneyCentsSchema,
    percentage_used: z.number(),
    alert_threshold_pct: z.number().int(),
  })
  .openapi('Budget');

function getMonthRange(
  monthOrPeriodStart?: string,
  timeZone: string = DEFAULT_TIMEZONE,
): { start: string; end: string } {
  let start: string;
  if (monthOrPeriodStart) {
    try {
      start = normalizeMonthToPeriodStart(monthOrPeriodStart);
    } catch {
      throw unprocessable(
        `Invalid calendar date or month "${monthOrPeriodStart}".`,
        [{ field: 'period_start', message: 'Must be a valid YYYY-MM or YYYY-MM-DD calendar date' }],
      );
    }
  } else {
    start = `${formatDateInTimezone(new Date(), timeZone).slice(0, 7)}-01`;
  }
  const [yearStr, monthStr] = start.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

async function computeSpendingMapForPeriod(
  tx: DbExecutor,
  userId: string,
  start: string,
  end: string,
): Promise<{
  totalSpentCents: number;
  spentByCategory: Map<string, number>;
  childrenByParent: Map<string, string[]>;
}> {
  const [catRows, aggRows] = await Promise.all([
    tx
      .select({ id: categories.id, parentId: categories.parentId })
      .from(categories)
      .where(and(eq(categories.userId, userId), isNull(categories.deletedAt))),
    tx
      .select({
        categoryId: transactions.categoryId,
        spent: sql<number>`COALESCE(SUM(${transactions.amountCents}), 0)::bigint`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.type, 'expense'),
          isNull(transactions.deletedAt),
          gte(transactions.occurredOn, start),
          lte(transactions.occurredOn, end),
        ),
      )
      .groupBy(transactions.categoryId),
  ]);

  const childrenByParent = new Map<string, string[]>();
  for (const c of catRows) {
    if (c.parentId) {
      const list = childrenByParent.get(c.parentId) ?? [];
      list.push(c.id);
      childrenByParent.set(c.parentId, list);
    }
  }

  let totalSpentCents = 0;
  const spentByCategory = new Map<string, number>();
  for (const row of aggRows) {
    const amount = Number(row.spent ?? 0);
    totalSpentCents += amount;
    if (row.categoryId) {
      spentByCategory.set(row.categoryId, (spentByCategory.get(row.categoryId) ?? 0) + amount);
    }
  }

  return { totalSpentCents, spentByCategory, childrenByParent };
}

function serializeBudgetWithProgress(
  b: typeof budgets.$inferSelect,
  spending: {
    totalSpentCents: number;
    spentByCategory: Map<string, number>;
    childrenByParent: Map<string, string[]>;
  },
) {
  let spentCents = spending.totalSpentCents;
  if (b.categoryId) {
    const childIds = spending.childrenByParent.get(b.categoryId) ?? [];
    spentCents = spending.spentByCategory.get(b.categoryId) ?? 0;
    for (const childId of childIds) {
      spentCents += spending.spentByCategory.get(childId) ?? 0;
    }
  }
  const remainingCents = b.limitCents - spentCents;
  const percentageUsed =
    b.limitCents > 0 ? Math.round((spentCents / b.limitCents) * 10000) / 100 : 0;

  return {
    id: b.id,
    category_id: b.categoryId,
    period_type: b.periodType,
    period_start: b.periodStart,
    currency: b.currency.trim(),
    limit_cents: b.limitCents,
    spent_cents: spentCents,
    remaining_cents: remainingCents,
    percentage_used: percentageUsed,
    alert_threshold_pct: b.alertThresholdPct,
  };
}

// GET /budgets
const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Budgets'],
  summary: 'List budgets (category and global) with deterministic SQL spending progress',
  security: [{ bearerAuth: [] }],
  request: {
    query: z.object({
      month: z
        .string()
        .regex(MONTH_RE, 'Expected YYYY-MM with month 01-12')
        .optional(),
    }),
  },
  responses: {
    200: {
      description: 'Budgets with progress',
      content: { 'application/json': { schema: z.object({ data: z.array(BudgetSchema) }) } },
    },
    422: ErrorResponses[422],
  },
});

budgetRoutes.openapi(listRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { month } = c.req.valid('query');

  const items = await withUserContext(db, userId, async (tx) => {
    let timeZone: string = DEFAULT_TIMEZONE;
    if (!month) {
      const [userRow] = await tx
        .select({ timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      timeZone = userRow?.timezone || DEFAULT_TIMEZONE;
    }
    const { start, end } = getMonthRange(month, timeZone);

    const budgetRows = await tx
      .select()
      .from(budgets)
      .where(
        and(
          eq(budgets.userId, userId),
          eq(budgets.periodStart, start),
          isNull(budgets.deletedAt),
        ),
      )
      .orderBy(asc(budgets.createdAt));

    if (budgetRows.length === 0) return [];

    // Single aggregated query instead of N+1 per budget
    const spending = await computeSpendingMapForPeriod(tx, userId, start, end);
    return budgetRows.map((b) => serializeBudgetWithProgress(b, spending));
  });

  return c.json({ data: items }, 200);
});

// POST /budgets
const createBudgetRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Budgets'],
  summary: 'Create a monthly budget (for a category or global when category_id is null)',
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            category_id: UuidSchema.nullable().optional(),
            period_type: BudgetPeriodTypeSchema.default('monthly'),
            period_start: z
              .string()
              .regex(/^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/)
              .optional(),
            limit_cents: PositiveCentsSchema,
            currency: CurrencySchema.optional(),
            alert_threshold_pct: z.number().int().min(1).max(100).default(80),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Budget created',
      content: { 'application/json': { schema: z.object({ data: BudgetSchema }) } },
    },
    409: ErrorResponses[409],
  },
});

budgetRoutes.openapi(createBudgetRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');
  // Validate explicit period_start before hitting DB so invalid dates (e.g. 2026-02-30) return 422
  if (body.period_start) {
    getMonthRange(body.period_start);
  }

  const result = await withUserContext(db, userId, async (tx) => {
    let timeZone: string = DEFAULT_TIMEZONE;
    if (!body.period_start) {
      const [userRow] = await tx
        .select({ timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      timeZone = userRow?.timezone || DEFAULT_TIMEZONE;
    }
    const { start, end } = getMonthRange(body.period_start, timeZone);

    if (body.category_id) {
      await assertOwnedCategory(tx, userId, body.category_id, 'expense');
    }
    const [row] = await tx
      .insert(budgets)
      .values({
        id: generateUuidV7(),
        userId,
        categoryId: body.category_id ?? null,
        periodType: body.period_type,
        periodStart: start,
        limitCents: body.limit_cents,
        currency: body.currency ?? 'BRL',
        alertThresholdPct: body.alert_threshold_pct,
      })
      .returning();

    if (!row) throw new Error('Failed to create budget');
    const spending = await computeSpendingMapForPeriod(tx, userId, start, end);
    return serializeBudgetWithProgress(row, spending);
  });

  return c.json({ data: result }, 201);
});

// PATCH /budgets/:id
const updateBudgetRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Budgets'],
  summary: 'Update budget limit or alert threshold and return updated spending progress',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            limit_cents: PositiveCentsSchema.optional(),
            alert_threshold_pct: z.number().int().min(1).max(100).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Budget updated',
      content: { 'application/json': { schema: z.object({ data: BudgetSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

budgetRoutes.openapi(updateBudgetRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const body = c.req.valid('json');

  const updated = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .update(budgets)
      .set({
        ...(body.limit_cents !== undefined ? { limitCents: body.limit_cents } : {}),
        ...(body.alert_threshold_pct !== undefined
          ? { alertThresholdPct: body.alert_threshold_pct }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(budgets.id, id), eq(budgets.userId, userId), isNull(budgets.deletedAt)))
      .returning();

    if (!row) return null;
    const { start, end } = getMonthRange(row.periodStart);
    const spending = await computeSpendingMapForPeriod(tx, userId, start, end);
    return serializeBudgetWithProgress(row, spending);
  });

  if (!updated) throw notFound('Budget not found.');
  return c.json({ data: updated }, 200);
});

// DELETE /budgets/:id
const deleteBudgetRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Budgets'],
  summary: 'Soft-delete a budget',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    204: { description: 'Budget deleted' },
    404: ErrorResponses[404],
  },
});

budgetRoutes.openapi(deleteBudgetRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const deleted = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .update(budgets)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(budgets.id, id), eq(budgets.userId, userId), isNull(budgets.deletedAt)))
      .returning({ id: budgets.id });
    return row;
  });

  if (!deleted) throw notFound('Budget not found.');
  return c.body(null, 204);
});

export { budgetRoutes };
