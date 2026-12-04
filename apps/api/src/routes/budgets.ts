import { createRoute, z } from '@hono/zod-openapi';
import {
  and,
  asc,
  budgets,
  categories,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  sql,
  transactions,
  withUserContext,
} from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { notFound } from '../lib/errors.js';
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

function getMonthRange(monthParam?: string): { start: string; end: string } {
  const now = new Date();
  const [yearStr, monthStr] = monthParam
    ? monthParam.split('-')
    : [String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0')];
  const year = Number(yearStr);
  const month = Number(monthStr);
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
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
        .regex(/^\d{4}-\d{2}$/, 'Expected YYYY-MM')
        .optional(),
    }),
  },
  responses: {
    200: {
      description: 'Budgets with progress',
      content: { 'application/json': { schema: z.object({ data: z.array(BudgetSchema) }) } },
    },
  },
});

budgetRoutes.openapi(listRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { month } = c.req.valid('query');
  const { start, end } = getMonthRange(month);

  const items = await withUserContext(db, userId, async (tx) => {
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

    const results = [];
    for (const b of budgetRows) {
      const spendConditions = [
        eq(transactions.userId, userId),
        eq(transactions.type, 'expense'),
        isNull(transactions.deletedAt),
        gte(transactions.occurredOn, start),
        lte(transactions.occurredOn, end),
      ];

      if (b.categoryId) {
        const subcats = await tx
          .select({ id: categories.id })
          .from(categories)
          .where(
            and(
              eq(categories.userId, userId),
              eq(categories.parentId, b.categoryId),
              isNull(categories.deletedAt),
            ),
          );
        const catIds = [b.categoryId, ...subcats.map((s) => s.id)];
        spendConditions.push(inArray(transactions.categoryId, catIds));
      }

      const [agg] = await tx
        .select({
          spent: sql<number>`COALESCE(SUM(${transactions.amountCents}), 0)::bigint`,
        })
        .from(transactions)
        .where(and(...spendConditions));

      const spentCents = Number(agg?.spent ?? 0);
      const remainingCents = b.limitCents - spentCents;
      const percentageUsed =
        b.limitCents > 0 ? Math.round((spentCents / b.limitCents) * 10000) / 100 : 0;

      results.push({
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
      });
    }

    return results;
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
              .regex(/^\d{4}-\d{2}-\d{2}$/)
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
  const periodStart = body.period_start ?? getMonthRange().start;

  const created = await withUserContext(db, userId, async (tx) => {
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
        periodStart,
        limitCents: body.limit_cents,
        currency: body.currency ?? 'BRL',
        alertThresholdPct: body.alert_threshold_pct,
      })
      .returning();
    return row;
  });

  if (!created) throw new Error('Failed to create budget');

  return c.json(
    {
      data: {
        id: created.id,
        category_id: created.categoryId,
        period_type: created.periodType,
        period_start: created.periodStart,
        currency: created.currency.trim(),
        limit_cents: created.limitCents,
        spent_cents: 0,
        remaining_cents: created.limitCents,
        percentage_used: 0,
        alert_threshold_pct: created.alertThresholdPct,
      },
    },
    201,
  );
});

// PATCH /budgets/:id
const updateBudgetRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Budgets'],
  summary: 'Update budget limit or alert threshold',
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
    return row;
  });

  if (!updated) throw notFound('Budget not found.');

  return c.json(
    {
      data: {
        id: updated.id,
        category_id: updated.categoryId,
        period_type: updated.periodType,
        period_start: updated.periodStart,
        currency: updated.currency.trim(),
        limit_cents: updated.limitCents,
        spent_cents: 0,
        remaining_cents: updated.limitCents,
        percentage_used: 0,
        alert_threshold_pct: updated.alertThresholdPct,
      },
    },
    200,
  );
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
