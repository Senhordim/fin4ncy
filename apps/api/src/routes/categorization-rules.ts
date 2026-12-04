import { createRoute, z } from '@hono/zod-openapi';
import {
  and,
  asc,
  categorizationRules,
  desc,
  eq,
  isNull,
  transactions,
  withUserContext,
} from '@fin4ncy/db';
import { generateUuidV7, type RuleMatchField, type RuleMatchOperator } from '@fin4ncy/shared';
import { notFound, unprocessable } from '../lib/errors.js';
import {
  assertOwnedAccount,
  assertOwnedCategory,
  assertOwnedTags,
} from '../lib/ownership.js';
import { requireAuth } from '../middleware/auth.js';
import { createRouter } from '../types.js';
import {
  CategoryKindSchema,
  ErrorResponses,
  PositiveCentsSchema,
  RuleMatchFieldSchema,
  RuleMatchOperatorSchema,
  UuidSchema,
} from './schemas.js';

const ruleRoutes = createRouter();
ruleRoutes.use('*', requireAuth);

const RuleSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    category_id: UuidSchema,
    match_field: RuleMatchFieldSchema,
    match_operator: RuleMatchOperatorSchema,
    match_value: z.string(),
    transaction_type: CategoryKindSchema.nullable(),
    min_amount_cents: PositiveCentsSchema.nullable(),
    max_amount_cents: PositiveCentsSchema.nullable(),
    account_id: UuidSchema.nullable(),
    auto_tag_ids: z.array(UuidSchema),
    priority: z.number().int(),
    is_active: z.boolean(),
    hit_count: z.number().int(),
  })
  .openapi('CategorizationRule');

function serializeRule(r: typeof categorizationRules.$inferSelect) {
  return {
    id: r.id,
    name: r.name,
    category_id: r.categoryId,
    match_field: r.matchField,
    match_operator: r.matchOperator,
    match_value: r.matchValue,
    transaction_type: r.transactionType,
    min_amount_cents: r.minAmountCents,
    max_amount_cents: r.maxAmountCents,
    account_id: r.accountId,
    auto_tag_ids: r.autoTagIds,
    priority: r.priority,
    is_active: r.isActive,
    hit_count: r.hitCount,
  };
}

function validateRegexIfNeeded(operator: RuleMatchOperator, value: string): void {
  if (operator !== 'regex') return;
  if (value.length > 120) {
    throw unprocessable('Regex pattern too long (max 120 chars).', [
      { field: 'match_value', message: 'Regex pattern exceeds 120 characters' },
    ]);
  }
  try {
    // eslint-disable-next-line no-new
    new RegExp(value, 'i');
  } catch {
    throw unprocessable('Invalid regular expression in match_value.', [
      { field: 'match_value', message: 'Invalid regular expression' },
    ]);
  }
}

function evaluateRuleMatch(
  rule: { matchField: RuleMatchField; matchOperator: RuleMatchOperator; matchValue: string },
  tx: { description: string; merchantName: string | null },
): boolean {
  const candidates: string[] = [];
  if (rule.matchField === 'description' || rule.matchField === 'any') {
    candidates.push(tx.description);
  }
  if ((rule.matchField === 'merchant_name' || rule.matchField === 'any') && tx.merchantName) {
    candidates.push(tx.merchantName);
  }
  const needle = rule.matchValue.toLowerCase();

  for (const raw of candidates) {
    const hay = raw.toLowerCase();
    if (rule.matchOperator === 'equals' && hay === needle) return true;
    if (rule.matchOperator === 'contains' && hay.includes(needle)) return true;
    if (rule.matchOperator === 'starts_with' && hay.startsWith(needle)) return true;
    if (rule.matchOperator === 'regex') {
      try {
        if (new RegExp(rule.matchValue, 'i').test(raw)) return true;
      } catch {
        return false;
      }
    }
  }
  return false;
}

const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['CategorizationRules'],
  summary: 'List deterministic categorization rules ordered by priority',
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: 'Rules list',
      content: { 'application/json': { schema: z.object({ data: z.array(RuleSchema) }) } },
    },
  },
});

ruleRoutes.openapi(listRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');

  const rows = await withUserContext(db, userId, async (tx) => {
    return tx
      .select()
      .from(categorizationRules)
      .where(and(eq(categorizationRules.userId, userId), isNull(categorizationRules.deletedAt)))
      .orderBy(asc(categorizationRules.priority), asc(categorizationRules.createdAt));
  });

  return c.json({ data: rows.map(serializeRule) }, 200);
});

const createRuleRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['CategorizationRules'],
  summary: 'Create a deterministic categorization rule',
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(1).max(120),
            category_id: UuidSchema,
            match_field: RuleMatchFieldSchema.default('description'),
            match_operator: RuleMatchOperatorSchema.default('contains'),
            match_value: z.string().min(1).max(160),
            transaction_type: CategoryKindSchema.nullable().optional(),
            min_amount_cents: PositiveCentsSchema.nullable().optional(),
            max_amount_cents: PositiveCentsSchema.nullable().optional(),
            account_id: UuidSchema.nullable().optional(),
            auto_tag_ids: z.array(UuidSchema).default([]),
            priority: z.number().int().min(1).default(100),
            is_active: z.boolean().default(true),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Rule created',
      content: { 'application/json': { schema: z.object({ data: RuleSchema }) } },
    },
    422: ErrorResponses[422],
  },
});

ruleRoutes.openapi(createRuleRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');

  validateRegexIfNeeded(body.match_operator, body.match_value);

  const created = await withUserContext(db, userId, async (tx) => {
    await assertOwnedCategory(tx, userId, body.category_id, body.transaction_type ?? undefined);
    if (body.account_id) {
      await assertOwnedAccount(tx, userId, body.account_id);
    }
    const ownedTagIds =
      body.auto_tag_ids.length > 0 ? await assertOwnedTags(tx, userId, body.auto_tag_ids) : [];

    const [row] = await tx
      .insert(categorizationRules)
      .values({
        id: generateUuidV7(),
        userId,
        name: body.name.trim(),
        categoryId: body.category_id,
        matchField: body.match_field,
        matchOperator: body.match_operator,
        matchValue: body.match_value.trim(),
        transactionType: body.transaction_type ?? null,
        minAmountCents: body.min_amount_cents ?? null,
        maxAmountCents: body.max_amount_cents ?? null,
        accountId: body.account_id ?? null,
        autoTagIds: ownedTagIds,
        priority: body.priority,
        isActive: body.is_active,
        createdBy: 'user',
      })
      .returning();
    return row;
  });

  if (!created) throw new Error('Failed to create rule');
  return c.json({ data: serializeRule(created) }, 201);
});

const testRuleRoute = createRoute({
  method: 'post',
  path: '/test',
  tags: ['CategorizationRules'],
  summary: 'Dry-run a rule against recent user transactions',
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            match_field: RuleMatchFieldSchema.default('description'),
            match_operator: RuleMatchOperatorSchema.default('contains'),
            match_value: z.string().min(1).max(160),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Dry-run match preview',
      content: {
        'application/json': {
          schema: z.object({
            data: z.object({
              matched_count: z.number().int(),
              sample_transaction_ids: z.array(UuidSchema),
            }),
          }),
        },
      },
    },
    422: ErrorResponses[422],
  },
});

ruleRoutes.openapi(testRuleRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');

  validateRegexIfNeeded(body.match_operator, body.match_value);

  const recent = await withUserContext(db, userId, async (tx) => {
    return tx
      .select({
        id: transactions.id,
        description: transactions.description,
        merchantName: transactions.merchantName,
      })
      .from(transactions)
      .where(and(eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .orderBy(desc(transactions.occurredAt))
      .limit(200);
  });

  const matched = recent.filter((tx) =>
    evaluateRuleMatch(
      {
        matchField: body.match_field,
        matchOperator: body.match_operator,
        matchValue: body.match_value,
      },
      tx,
    ),
  );

  return c.json(
    {
      data: {
        matched_count: matched.length,
        sample_transaction_ids: matched.slice(0, 10).map((m) => m.id),
      },
    },
    200,
  );
});

const updateRuleRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['CategorizationRules'],
  summary: 'Update a categorization rule',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(1).max(120).optional(),
            category_id: UuidSchema.optional(),
            match_field: RuleMatchFieldSchema.optional(),
            match_operator: RuleMatchOperatorSchema.optional(),
            match_value: z.string().min(1).max(160).optional(),
            priority: z.number().int().min(1).optional(),
            is_active: z.boolean().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Rule updated',
      content: { 'application/json': { schema: z.object({ data: RuleSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

ruleRoutes.openapi(updateRuleRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const body = c.req.valid('json');

  if (body.match_operator === 'regex' && body.match_value) {
    validateRegexIfNeeded(body.match_operator, body.match_value);
  }

  const updated = await withUserContext(db, userId, async (tx) => {
    const [existing] = await tx
      .select({
        id: categorizationRules.id,
        transactionType: categorizationRules.transactionType,
      })
      .from(categorizationRules)
      .where(
        and(
          eq(categorizationRules.id, id),
          eq(categorizationRules.userId, userId),
          isNull(categorizationRules.deletedAt),
        ),
      )
      .limit(1);

    if (!existing) return null;

    if (body.category_id) {
      await assertOwnedCategory(
        tx,
        userId,
        body.category_id,
        existing.transactionType ?? undefined,
      );
    }

    const [row] = await tx
      .update(categorizationRules)
      .set({
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.category_id !== undefined ? { categoryId: body.category_id } : {}),
        ...(body.match_field !== undefined ? { matchField: body.match_field } : {}),
        ...(body.match_operator !== undefined ? { matchOperator: body.match_operator } : {}),
        ...(body.match_value !== undefined ? { matchValue: body.match_value.trim() } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
        ...(body.is_active !== undefined ? { isActive: body.is_active } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(categorizationRules.id, id),
          eq(categorizationRules.userId, userId),
          isNull(categorizationRules.deletedAt),
        ),
      )
      .returning();
    return row;
  });

  if (!updated) throw notFound('Categorization rule not found.');
  return c.json({ data: serializeRule(updated) }, 200);
});

const deleteRuleRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['CategorizationRules'],
  summary: 'Soft-delete a categorization rule',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    204: { description: 'Rule deleted' },
    404: ErrorResponses[404],
  },
});

ruleRoutes.openapi(deleteRuleRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const deleted = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .update(categorizationRules)
      .set({ deletedAt: new Date(), isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(categorizationRules.id, id),
          eq(categorizationRules.userId, userId),
          isNull(categorizationRules.deletedAt),
        ),
      )
      .returning({ id: categorizationRules.id });
    return row;
  });

  if (!deleted) throw notFound('Categorization rule not found.');
  return c.body(null, 204);
});

export { ruleRoutes };
