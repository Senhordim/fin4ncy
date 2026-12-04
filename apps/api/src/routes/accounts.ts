import { createRoute, z } from '@hono/zod-openapi';
import { accounts, and, asc, eq, isNull, transactions, withUserContext } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { conflict, notFound } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { createRouter } from '../types.js';
import {
  AccountTypeSchema,
  CurrencySchema,
  ErrorResponses,
  HexColorSchema,
  MoneyCentsSchema,
  PositiveCentsSchema,
  UuidSchema,
} from './schemas.js';

const accountRoutes = createRouter();
accountRoutes.use('*', requireAuth);

const AccountSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    type: AccountTypeSchema,
    institution_name: z.string().nullable(),
    currency: CurrencySchema,
    initial_balance_cents: MoneyCentsSchema,
    balance_cents: MoneyCentsSchema,
    credit_limit_cents: MoneyCentsSchema.nullable(),
    closing_day: z.number().int().nullable(),
    due_day: z.number().int().nullable(),
    color: z.string(),
    icon: z.string(),
    is_archived: z.boolean(),
    include_in_net_worth: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Account');

function serializeAccount(a: typeof accounts.$inferSelect) {
  return {
    id: a.id,
    name: a.name,
    type: a.type,
    institution_name: a.institutionName,
    currency: a.currency.trim(),
    initial_balance_cents: a.initialBalanceCents,
    balance_cents: a.cachedBalanceCents,
    credit_limit_cents: a.creditLimitCents,
    closing_day: a.closingDay,
    due_day: a.dueDay,
    color: a.color.trim(),
    icon: a.icon,
    is_archived: a.isArchived,
    include_in_net_worth: a.includeInNetWorth,
    created_at: a.createdAt.toISOString(),
    updated_at: a.updatedAt.toISOString(),
  };
}

// GET /accounts
const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Accounts'],
  summary: 'List user accounts with cached_balance_cents',
  security: [{ bearerAuth: [] }],
  request: {
    query: z.object({
      include_archived: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => v === 'true'),
    }),
  },
  responses: {
    200: {
      description: 'Accounts list',
      content: {
        'application/json': { schema: z.object({ data: z.array(AccountSchema) }) },
      },
    },
    401: ErrorResponses[401],
  },
});

accountRoutes.openapi(listRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { include_archived } = c.req.valid('query');

  const rows = await withUserContext(db, userId, async (tx) => {
    const conditions = [eq(accounts.userId, userId), isNull(accounts.deletedAt)];
    if (!include_archived) {
      conditions.push(eq(accounts.isArchived, false));
    }
    return tx
      .select()
      .from(accounts)
      .where(and(...conditions))
      .orderBy(asc(accounts.createdAt));
  });

  return c.json({ data: rows.map(serializeAccount) }, 200);
});

// POST /accounts
const createAccountRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Accounts'],
  summary: 'Create a new account or credit card',
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(1).max(120),
            type: AccountTypeSchema,
            institution_name: z.string().max(120).optional(),
            currency: CurrencySchema.optional(),
            initial_balance_cents: MoneyCentsSchema.default(0),
            credit_limit_cents: PositiveCentsSchema.optional(),
            closing_day: z.number().int().min(1).max(31).optional(),
            due_day: z.number().int().min(1).max(31).optional(),
            color: HexColorSchema.optional(),
            icon: z.string().max(48).optional(),
            include_in_net_worth: z.boolean().default(true),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Account created',
      content: { 'application/json': { schema: z.object({ data: AccountSchema }) } },
    },
    422: ErrorResponses[422],
  },
});

accountRoutes.openapi(createAccountRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');

  const created = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .insert(accounts)
      .values({
        id: generateUuidV7(),
        userId,
        name: body.name.trim(),
        type: body.type,
        institutionName: body.institution_name?.trim() ?? null,
        currency: body.currency ?? 'BRL',
        initialBalanceCents: body.initial_balance_cents,
        cachedBalanceCents: body.initial_balance_cents,
        creditLimitCents: body.credit_limit_cents ?? null,
        closingDay: body.closing_day ?? null,
        dueDay: body.due_day ?? null,
        color: body.color ?? '#0F172A',
        icon: body.icon ?? 'wallet',
        includeInNetWorth: body.include_in_net_worth,
      })
      .returning();
    return row;
  });

  if (!created) throw new Error('Failed to create account');
  return c.json({ data: serializeAccount(created) }, 201);
});

// GET /accounts/:id
const getRoute = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['Accounts'],
  summary: 'Get account by ID',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    200: {
      description: 'Account details',
      content: { 'application/json': { schema: z.object({ data: AccountSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

accountRoutes.openapi(getRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const row = await withUserContext(db, userId, async (tx) => {
    const [found] = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.id, id), eq(accounts.userId, userId), isNull(accounts.deletedAt)))
      .limit(1);
    return found;
  });

  if (!row) throw notFound('Account not found.');
  return c.json({ data: serializeAccount(row) }, 200);
});

// PATCH /accounts/:id
const updateRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Accounts'],
  summary: 'Update account metadata or archive state',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(1).max(120).optional(),
            institution_name: z.string().max(120).nullable().optional(),
            credit_limit_cents: PositiveCentsSchema.nullable().optional(),
            closing_day: z.number().int().min(1).max(31).nullable().optional(),
            due_day: z.number().int().min(1).max(31).nullable().optional(),
            color: HexColorSchema.optional(),
            icon: z.string().max(48).optional(),
            is_archived: z.boolean().optional(),
            include_in_net_worth: z.boolean().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Account updated',
      content: { 'application/json': { schema: z.object({ data: AccountSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

accountRoutes.openapi(updateRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const body = c.req.valid('json');

  const updated = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .update(accounts)
      .set({
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.institution_name !== undefined ? { institutionName: body.institution_name } : {}),
        ...(body.credit_limit_cents !== undefined ? { creditLimitCents: body.credit_limit_cents } : {}),
        ...(body.closing_day !== undefined ? { closingDay: body.closing_day } : {}),
        ...(body.due_day !== undefined ? { dueDay: body.due_day } : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
        ...(body.icon !== undefined ? { icon: body.icon } : {}),
        ...(body.is_archived !== undefined ? { isArchived: body.is_archived } : {}),
        ...(body.include_in_net_worth !== undefined ? { includeInNetWorth: body.include_in_net_worth } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(accounts.id, id), eq(accounts.userId, userId), isNull(accounts.deletedAt)))
      .returning();
    return row;
  });

  if (!updated) throw notFound('Account not found.');
  return c.json({ data: serializeAccount(updated) }, 200);
});

// DELETE /accounts/:id (soft-delete)
const deleteRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Accounts'],
  summary: 'Soft-delete an account',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    204: { description: 'Account soft-deleted' },
    404: ErrorResponses[404],
    409: ErrorResponses[409],
  },
});

accountRoutes.openapi(deleteRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const deleted = await withUserContext(db, userId, async (tx) => {
    const activeTx = await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.accountId, id),
          eq(transactions.userId, userId),
          isNull(transactions.deletedAt),
        ),
      )
      .limit(1);

    if (activeTx.length > 0) {
      throw conflict(
        'Cannot delete account with active transactions. Archive it instead.',
        'ACCOUNT_HAS_TRANSACTIONS',
      );
    }

    const [row] = await tx
      .update(accounts)
      .set({ deletedAt: new Date(), isArchived: true, updatedAt: new Date() })
      .where(and(eq(accounts.id, id), eq(accounts.userId, userId), isNull(accounts.deletedAt)))
      .returning({ id: accounts.id });
    return row;
  });

  if (!deleted) throw notFound('Account not found.');
  return c.body(null, 204);
});

export { accountRoutes };
