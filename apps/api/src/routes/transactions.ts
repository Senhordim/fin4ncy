import { createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import {
  accounts,
  and,
  categories,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  or,
  sql,
  transactions,
  transactionTags,
  users,
  withUserContext,
} from '@fin4ncy/db';
import {
  createProblemDetails,
  DEFAULT_AI_CONFIDENCE_THRESHOLD,
  DEFAULT_TIMEZONE,
  formatDateInTimezone,
  generateUuidV7,
  normalizeDescription,
} from '@fin4ncy/shared';
import { decodeTransactionCursor, encodeTransactionCursor } from '../lib/cursor.js';
import { ApiError, conflict, notFound, unprocessable } from '../lib/errors.js';
import {
  assertOwnedAccount,
  assertOwnedCategory,
  assertOwnedTags,
} from '../lib/ownership.js';
import { buildTransferPair, getSignedDelta } from '../lib/transfers.js';
import { requireAuth } from '../middleware/auth.js';
import { requireIdempotencyMiddleware } from '../middleware/idempotency.js';
import { rateLimit } from '../middleware/rate-limit.js';
import {
  buildEmbeddingText,
  categorizeTransaction,
  parseTransactionText,
  recordCategorizationFeedback,
  transcribeAudio,
} from '../modules/ai/index.js';
import { enqueueEmbeddingJob } from '../worker/queues.js';
import { createRouter } from '../types.js';
import {
  CategorizationSourceSchema,
  CurrencySchema,
  CursorPaginationSchema,
  ErrorResponses,
  PositiveCentsSchema,
  TransactionDraftSchema,
  TransactionTypeSchema,
  UuidSchema,
} from './schemas.js';

const transactionRoutes = createRouter();
transactionRoutes.use('*', requireAuth);

const TransactionSchema = z
  .object({
    id: UuidSchema,
    account_id: UuidSchema,
    category_id: UuidSchema.nullable(),
    type: TransactionTypeSchema,
    transfer_direction: z.enum(['in', 'out']).nullable(),
    transfer_group_id: UuidSchema.nullable(),
    counterpart_transaction_id: UuidSchema.nullable(),
    amount_cents: PositiveCentsSchema,
    currency: CurrencySchema,
    occurred_at: z.string(),
    occurred_on: z.string(),
    description: z.string(),
    merchant_name: z.string().nullable(),
    notes: z.string().nullable(),
    categorization_source: CategorizationSourceSchema,
    confidence_score: z.number().nullable(),
    ai_rationale: z.string().nullable(),
    needs_review: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('Transaction');

const SuggestedRuleSchema = z
  .object({
    name: z.string(),
    match_field: z.enum(['description', 'merchant_name']),
    match_operator: z.enum(['contains', 'equals']),
    match_value: z.string(),
    category_id: UuidSchema,
    occurrences: z.number().int(),
  })
  .openapi('SuggestedRule');

function serializeTransaction(tx: typeof transactions.$inferSelect) {
  return {
    id: tx.id,
    account_id: tx.accountId,
    category_id: tx.categoryId,
    type: tx.type,
    transfer_direction: tx.transferDirection,
    transfer_group_id: tx.transferGroupId,
    counterpart_transaction_id: tx.counterpartTransactionId,
    amount_cents: tx.amountCents,
    currency: tx.currency.trim(),
    occurred_at: tx.occurredAt.toISOString(),
    occurred_on: tx.occurredOn,
    description: tx.description,
    merchant_name: tx.merchantName,
    notes: tx.notes,
    categorization_source: tx.categorizationSource,
    confidence_score: tx.confidenceScore !== null ? Number(tx.confidenceScore) : null,
    ai_rationale: tx.aiRationale,
    needs_review: tx.needsReview,
    created_at: tx.createdAt.toISOString(),
    updated_at: tx.updatedAt.toISOString(),
  };
}

// GET /transactions (cursor-paginated)
const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Transactions'],
  summary: 'List transactions with cursor pagination and filters',
  security: [{ bearerAuth: [] }],
  request: {
    query: z.object({
      cursor: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(25),
      account_id: UuidSchema.optional(),
      category_id: UuidSchema.optional(),
      type: TransactionTypeSchema.optional(),
      needs_review: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => (v === undefined ? undefined : v === 'true')),
      q: z.string().max(120).optional(),
      date_from: z.string().optional(),
      date_to: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: 'Paginated transactions',
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(TransactionSchema),
            pagination: CursorPaginationSchema,
          }),
        },
      },
    },
    400: ErrorResponses[400],
  },
});

transactionRoutes.openapi(listRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const query = c.req.valid('query');
  const cursor = query.cursor ? decodeTransactionCursor(query.cursor) : null;

  const rows = await withUserContext(db, userId, async (tx) => {
    const conditions = [eq(transactions.userId, userId), isNull(transactions.deletedAt)];

    if (query.account_id) conditions.push(eq(transactions.accountId, query.account_id));
    if (query.type) conditions.push(eq(transactions.type, query.type));
    if (query.needs_review !== undefined) {
      conditions.push(eq(transactions.needsReview, query.needs_review));
    }
    if (query.date_from) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(query.date_from)) {
        conditions.push(gte(transactions.occurredOn, query.date_from));
      } else {
        conditions.push(gte(transactions.occurredAt, new Date(query.date_from)));
      }
    }
    if (query.date_to) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(query.date_to)) {
        conditions.push(lte(transactions.occurredOn, query.date_to));
      } else {
        conditions.push(lte(transactions.occurredAt, new Date(query.date_to)));
      }
    }
    if (query.q) {
      const pattern = `%${query.q.trim()}%`;
      conditions.push(
        or(ilike(transactions.description, pattern), ilike(transactions.merchantName, pattern))!,
      );
    }

    if (query.category_id) {
      const subcats = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(
          and(
            eq(categories.userId, userId),
            eq(categories.parentId, query.category_id),
            isNull(categories.deletedAt),
          ),
        );
      const ids = [query.category_id, ...subcats.map((s) => s.id)];
      conditions.push(inArray(transactions.categoryId, ids));
    }

    if (cursor) {
      const cursorDate = new Date(cursor.occurredAt);
      conditions.push(
        sql`(${transactions.occurredAt}, ${transactions.id}) < (${cursorDate}, ${cursor.id}::uuid)`,
      );
    }

    return tx
      .select()
      .from(transactions)
      .where(and(...conditions))
      .orderBy(desc(transactions.occurredAt), desc(transactions.id))
      .limit(query.limit + 1);
  });

  const hasMore = rows.length > query.limit;
  const pageItems = hasMore ? rows.slice(0, query.limit) : rows;
  const last = pageItems[pageItems.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeTransactionCursor({ occurredAt: last.occurredAt.toISOString(), id: last.id })
      : null;

  return c.json(
    {
      data: pageItems.map(serializeTransaction),
      pagination: {
        next_cursor: nextCursor,
        prev_cursor: null,
        has_more: hasMore,
        limit: query.limit,
      },
    },
    200,
  );
});

// POST /transactions
const createTransactionRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Transactions'],
  summary: 'Create a transaction or atomic transfer pair with auto-categorization',
  security: [{ bearerAuth: [] }],
  middleware: [requireIdempotencyMiddleware] as const,
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            account_id: UuidSchema,
            transfer_account_id: UuidSchema.optional(),
            type: TransactionTypeSchema,
            amount_cents: PositiveCentsSchema,
            currency: CurrencySchema.optional(),
            description: z.string().min(1).max(255),
            merchant_name: z.string().max(160).nullable().optional(),
            notes: z.string().max(1000).nullable().optional(),
            occurred_at: z.string().datetime(),
            category_id: UuidSchema.nullable().optional(),
            tag_ids: z.array(UuidSchema).optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Transaction created',
      content: {
        'application/json': { schema: z.object({ data: TransactionSchema }) },
      },
    },
    409: ErrorResponses[409],
    422: ErrorResponses[422],
  },
});

transactionRoutes.openapi(createTransactionRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');
  const occurredAt = new Date(body.occurred_at);
  const normalizedDesc = normalizeDescription(body.description);
  const idempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? null;

  const created = await withUserContext(db, userId, async (tx) => {
    const sourceAccount = await assertOwnedAccount(tx, userId, body.account_id);
    if (sourceAccount.isArchived) {
      throw unprocessable(
        'Cannot create transactions in an archived account.',
        [{ field: 'account_id', message: 'Account is archived' }],
        'ACCOUNT_ARCHIVED',
      );
    }

    const accountCurrency = sourceAccount.currency.trim();
    if (body.currency && body.currency !== accountCurrency) {
      throw unprocessable(
        `Transaction currency (${body.currency}) must match account currency (${accountCurrency}).`,
        [{ field: 'currency', message: `Expected "${accountCurrency}"` }],
        'CURRENCY_MISMATCH',
      );
    }
    const currency = accountCurrency;

    const [userPrefs] = await tx
      .select({
        timezone: users.timezone,
        aiConfidenceThreshold: users.aiConfidenceThreshold,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    const userTimezone = userPrefs?.timezone || DEFAULT_TIMEZONE;
    const occurredOn = formatDateInTimezone(occurredAt, userTimezone);

    // Handle atomic transfer pair (out + in)
    if (body.type === 'transfer') {
      if (!body.transfer_account_id) {
        throw unprocessable('transfer_account_id is required for transfer transactions.', [
          { field: 'transfer_account_id', message: 'Required when type is transfer' },
        ]);
      }

      const destAccount = await assertOwnedAccount(tx, userId, body.transfer_account_id);
      if (destAccount.isArchived) {
        throw unprocessable(
          'Cannot transfer to an archived account.',
          [{ field: 'transfer_account_id', message: 'Destination account is archived' }],
          'ACCOUNT_ARCHIVED',
        );
      }
      if (destAccount.currency.trim() !== currency) {
        throw unprocessable(
          `Destination account currency (${destAccount.currency.trim()}) must match source account currency (${currency}).`,
          [{ field: 'transfer_account_id', message: `Expected currency "${currency}"` }],
          'CURRENCY_MISMATCH',
        );
      }

      const pair = buildTransferPair({
        sourceAccountId: sourceAccount.id,
        destinationAccountId: destAccount.id,
        amountCents: body.amount_cents,
      });

      const [outTx] = await tx
        .insert(transactions)
        .values({
          id: pair.outTxId,
          userId,
          accountId: sourceAccount.id,
          categoryId: null,
          type: 'transfer',
          transferDirection: 'out',
          transferGroupId: pair.transferGroupId,
          amountCents: body.amount_cents,
          currency,
          occurredAt,
          occurredOn,
          description: body.description.trim(),
          normalizedDescription: normalizedDesc,
          merchantName: body.merchant_name?.trim() ?? null,
          notes: body.notes ?? null,
          categorizationSource: 'uncategorized',
          needsReview: false,
        })
        .returning();

      await tx.insert(transactions).values({
        id: pair.inTxId,
        userId,
        accountId: destAccount.id,
        categoryId: null,
        type: 'transfer',
        transferDirection: 'in',
        transferGroupId: pair.transferGroupId,
        counterpartTransactionId: pair.outTxId,
        amountCents: body.amount_cents,
        currency,
        occurredAt,
        occurredOn,
        description: body.description.trim(),
        normalizedDescription: normalizedDesc,
        merchantName: body.merchant_name?.trim() ?? null,
        notes: body.notes ?? null,
        categorizationSource: 'uncategorized',
        needsReview: false,
      });

      const [linkedOut] = await tx
        .update(transactions)
        .set({ counterpartTransactionId: pair.inTxId })
        .where(eq(transactions.id, pair.outTxId))
        .returning();

      // Deadlock prevention: always update account balances in deterministic sorted account ID order
      const balanceUpdates = [
        { accountId: sourceAccount.id, delta: pair.outSignedDelta },
        { accountId: destAccount.id, delta: pair.inSignedDelta },
      ].sort((a, b) => a.accountId.localeCompare(b.accountId));

      for (const upd of balanceUpdates) {
        await tx
          .update(accounts)
          .set({
            cachedBalanceCents: sql`${accounts.cachedBalanceCents} + ${upd.delta}`,
            updatedAt: new Date(),
          })
          .where(and(eq(accounts.id, upd.accountId), eq(accounts.userId, userId)));
      }

      return linkedOut ?? outTx!;
    }

    // Standard expense / income transaction
    let categoryId: string | null = body.category_id ?? null;
    if (categoryId) {
      await assertOwnedCategory(tx, userId, categoryId, body.type);
    }
    const ownedTagIds =
      body.tag_ids && body.tag_ids.length > 0
        ? await assertOwnedTags(tx, userId, body.tag_ids)
        : [];
    let categorizationSource: 'user' | 'rule' | 'ai_semantic' | 'ai_llm' | 'uncategorized' =
      categoryId ? 'user' : 'uncategorized';
    let confidenceScore: string | null = categoryId ? '1.000' : null;
    let aiRationale: string | null = null;
    let needsReview = false;
    let categorizationRuleId: string | null = null;

    if (!categoryId) {
      const threshold = userPrefs?.aiConfidenceThreshold
        ? Number(userPrefs.aiConfidenceThreshold)
        : DEFAULT_AI_CONFIDENCE_THRESHOLD;

      const aiResult = await categorizeTransaction(tx, {
        userId,
        description: body.description,
        merchantName: body.merchant_name ?? null,
        amountCents: body.amount_cents,
        type: body.type,
        confidenceThreshold: threshold,
      });

      categoryId = aiResult.categoryId;
      categorizationSource = aiResult.categorizationSource;
      confidenceScore = aiResult.confidenceScore.toFixed(3);
      aiRationale = aiResult.rationale ?? null;
      needsReview = aiResult.needsReview;
      categorizationRuleId = aiResult.matchedRuleId ?? null;
    }

    const txId = generateUuidV7();
    const [inserted] = await tx
      .insert(transactions)
      .values({
        id: txId,
        userId,
        accountId: sourceAccount.id,
        categoryId,
        type: body.type,
        amountCents: body.amount_cents,
        currency,
        occurredAt,
        occurredOn,
        description: body.description.trim(),
        normalizedDescription: normalizedDesc,
        merchantName: body.merchant_name?.trim() ?? null,
        notes: body.notes ?? null,
        categorizationSource,
        categorizationRuleId,
        confidenceScore,
        aiRationale,
        needsReview,
        idempotencyKey,
      })
      .returning();

    if (!inserted) throw new Error('Failed to insert transaction');

    if (ownedTagIds.length > 0) {
      await tx
        .insert(transactionTags)
        .values(ownedTagIds.map((tagId) => ({ transactionId: txId, tagId, userId })))
        .onConflictDoNothing();
    }

    const signedDelta = getSignedDelta(body.type, body.amount_cents);
    await tx
      .update(accounts)
      .set({
        cachedBalanceCents: sql`${accounts.cachedBalanceCents} + ${signedDelta}`,
        updatedAt: new Date(),
      })
      .where(and(eq(accounts.id, sourceAccount.id), eq(accounts.userId, userId)));

    return inserted;
  });

  return c.json({ data: serializeTransaction(created) }, 201);
});

const MAX_AUDIO_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/x-m4a',
]);

const aiEndpointRateLimit = rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'ai' });
const parseBodyLimit = bodyLimit({
  maxSize: 11 * 1024 * 1024, // 10 MB audio + multipart overhead
  onError: (c) =>
    c.json(
      createProblemDetails({
        type: 'https://api.fin4ncy.app/errors/audio-too-large',
        title: 'Payload Too Large',
        status: 413,
        detail: 'Audio upload exceeds the maximum allowed size of 10 MB.',
        instance: c.req.path,
        code: 'AUDIO_TOO_LARGE',
        trace_id: c.get('traceId'),
      }),
      413,
      { 'Content-Type': 'application/problem+json' },
    ),
});

// POST /transactions/parse (natural language text or audio -> TransactionDraft)
const parseTransactionRoute = createRoute({
  method: 'post',
  path: '/parse',
  tags: ['Transactions', 'AI'],
  summary: 'Parse natural language text or audio into a structured TransactionDraft',
  security: [{ bearerAuth: [] }],
  middleware: [aiEndpointRateLimit, parseBodyLimit] as const,
  responses: {
    200: {
      description: 'Parsed transaction draft',
      content: {
        'application/json': {
          schema: z.object({ data: TransactionDraftSchema }),
        },
      },
    },
    413: {
      description: 'Audio file too large',
      content: {
        'application/problem+json': {
          schema: ErrorResponses[422].content['application/problem+json'].schema,
        },
      },
    },
    422: ErrorResponses[422],
  },
});

transactionRoutes.openapi(parseTransactionRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const contentType = c.req.header('content-type') ?? '';

  let text = '';
  let accountId: string | null = null;

  if (contentType.includes('multipart/form-data')) {
    const formBody = await c.req.parseBody();
    const audioField = formBody.audio;
    const textField = formBody.text;
    const accountField = formBody.account_id;

    if (typeof accountField === 'string' && accountField.trim()) {
      const parsedUuid = UuidSchema.safeParse(accountField.trim());
      if (!parsedUuid.success) {
        throw unprocessable('Invalid account_id UUID.', [
          { field: 'account_id', message: 'Must be a valid UUID' },
        ]);
      }
      accountId = parsedUuid.data;
    }

    if (audioField && typeof audioField !== 'string' && 'arrayBuffer' in audioField) {
      const file = audioField as File;
      const normalizedMime = (file.type || '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
      if (!ALLOWED_AUDIO_MIME_TYPES.has(normalizedMime)) {
        throw unprocessable(
          `Unsupported audio MIME type "${normalizedMime || 'unknown'}".`,
          [{ field: 'audio', message: 'Supported types: webm, ogg, mp4, mpeg, wav, x-m4a' }],
          'INVALID_AUDIO_TYPE',
        );
      }

      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.byteLength === 0) {
        throw unprocessable('Audio file cannot be empty.', [
          { field: 'audio', message: 'Audio file is empty' },
        ]);
      }
      if (bytes.byteLength > MAX_AUDIO_SIZE_BYTES) {
        throw new ApiError({
          status: 413,
          code: 'AUDIO_TOO_LARGE',
          title: 'Payload Too Large',
          detail: 'Audio upload exceeds the maximum allowed size of 10 MB.',
        });
      }

      // Item 22: External STT call runs OUTSIDE db.transaction
      const transcription = await transcribeAudio({
        bytes,
        mimeType: normalizedMime,
        filename: file.name,
      });
      text = transcription.text;
    } else if (typeof textField === 'string' && textField.trim()) {
      text = textField.trim();
    } else {
      throw unprocessable('Either audio file or text must be provided.', [
        { field: 'audio', message: 'Provide an audio file or text field' },
      ]);
    }
  } else {
    const raw = await c.req.json().catch(() => null);
    const parsed = z
      .object({
        text: z.string().min(1).max(500),
        account_id: UuidSchema.optional(),
      })
      .safeParse(raw);
    if (!parsed.success) {
      throw unprocessable(
        'Invalid parse payload.',
        parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message })),
      );
    }
    text = parsed.data.text.trim();
    accountId = parsed.data.account_id ?? null;
  }

  // Item 22 + A.1: External LLM parse runs OUTSIDE db.transaction, DB reads use short RLS transactions via runDb
  const draft = await parseTransactionText(db, {
    userId,
    text,
    defaultAccountId: accountId,
    runDb: (fn) => withUserContext(db, userId, fn),
  });

  return c.json({ data: draft }, 200);
});

// POST /transactions/quick (natural language -> auto-create if confident, else needs_confirmation)
const quickTransactionRoute = createRoute({
  method: 'post',
  path: '/quick',
  tags: ['Transactions', 'AI'],
  summary: 'Quick-add transaction from natural language text (creates if confident, otherwise returns draft)',
  security: [{ bearerAuth: [] }],
  middleware: [aiEndpointRateLimit, requireIdempotencyMiddleware] as const,
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            text: z.string().min(1).max(500),
            account_id: UuidSchema.optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Draft requires user confirmation',
      content: {
        'application/json': {
          schema: z.object({
            status: z.literal('needs_confirmation'),
            draft: TransactionDraftSchema,
          }),
        },
      },
    },
    201: {
      description: 'Transaction created automatically',
      content: {
        'application/json': {
          schema: z.object({
            status: z.literal('created'),
            transaction: TransactionSchema,
            draft: TransactionDraftSchema,
          }),
        },
      },
    },
    422: ErrorResponses[422],
  },
});

transactionRoutes.openapi(quickTransactionRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');
  const quickIdempotencyKey = c.req.header('Idempotency-Key')?.trim() ?? null;

  // Short transaction 1: read user preferences & resolve default account
  const { threshold, userTimezone, resolvedAccountId } = await withUserContext(
    db,
    userId,
    async (tx) => {
      const [userRow] = await tx
        .select({
          aiConfidenceThreshold: users.aiConfidenceThreshold,
          timezone: users.timezone,
        })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      const userThreshold = userRow?.aiConfidenceThreshold
        ? Number(userRow.aiConfidenceThreshold)
        : DEFAULT_AI_CONFIDENCE_THRESHOLD;
      const tz = userRow?.timezone || DEFAULT_TIMEZONE;

      let accId: string | null = body.account_id ?? null;
      if (accId) {
        const acc = await assertOwnedAccount(tx, userId, accId);
        if (acc.isArchived) {
          throw unprocessable(
            'Cannot create transactions in an archived account.',
            [{ field: 'account_id', message: 'Account is archived' }],
            'ACCOUNT_ARCHIVED',
          );
        }
      } else {
        const [firstAcc] = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(
            and(
              eq(accounts.userId, userId),
              eq(accounts.isArchived, false),
              isNull(accounts.deletedAt),
            ),
          )
          .limit(1);
        accId = firstAcc?.id ?? null;
      }

      return { threshold: userThreshold, userTimezone: tz, resolvedAccountId: accId };
    },
  );

  // Item 22 + A.1: Run external LLM parse OUTSIDE db.transaction, DB reads use short RLS transactions via runDb
  const draft = await parseTransactionText(db, {
    userId,
    text: body.text.trim(),
    defaultAccountId: resolvedAccountId,
    runDb: (fn) => withUserContext(db, userId, fn),
  });

  const targetAccountId = draft.account_id ?? resolvedAccountId;

  if (
    draft.overall_confidence >= threshold &&
    draft.amount_cents > 0 &&
    targetAccountId &&
    draft.type !== 'transfer'
  ) {
    const draftType = draft.type;
    // Short transaction 2: persist transaction & update account balance atomically
    const inserted = await withUserContext(db, userId, async (tx) => {
      const targetAcc = await assertOwnedAccount(tx, userId, targetAccountId);
      if (targetAcc.isArchived) {
        throw unprocessable(
          'Cannot create transactions in an archived account.',
          [{ field: 'account_id', message: 'Account is archived' }],
          'ACCOUNT_ARCHIVED',
        );
      }

      const occurredAt = new Date(draft.occurred_at);
      const occurredOn = formatDateInTimezone(occurredAt, userTimezone);
      const txId = generateUuidV7();

      if (draft.category_id) {
        await assertOwnedCategory(tx, userId, draft.category_id, draftType);
      }

      const [row] = await tx
        .insert(transactions)
        .values({
          id: txId,
          userId,
          accountId: targetAccountId,
          categoryId: draft.category_id ?? null,
          type: draftType,
          amountCents: draft.amount_cents,
          currency: targetAcc.currency.trim(),
          occurredAt,
          occurredOn,
          description: draft.description,
          normalizedDescription: normalizeDescription(draft.description),
          merchantName: draft.merchant_name ?? null,
          entrySource: 'natural_language',
          categorizationSource: draft.categorization_source ?? 'ai_llm',
          confidenceScore:
            draft.confidence_score !== undefined && draft.confidence_score !== null
              ? draft.confidence_score.toFixed(3)
              : draft.overall_confidence.toFixed(3),
          aiRationale: draft.rationale ?? null,
          needsReview: false,
          idempotencyKey: quickIdempotencyKey,
        })
        .returning();

      if (!row) throw new Error('Failed to create quick transaction');

      const signedDelta = getSignedDelta(draft.type, draft.amount_cents);
      await tx
        .update(accounts)
        .set({
          cachedBalanceCents: sql`${accounts.cachedBalanceCents} + ${signedDelta}`,
          updatedAt: new Date(),
        })
        .where(and(eq(accounts.id, targetAccountId), eq(accounts.userId, userId)));

      return row;
    });

    return c.json(
      {
        status: 'created' as const,
        transaction: serializeTransaction(inserted),
        draft,
      },
      201,
    );
  }

  return c.json(
    {
      status: 'needs_confirmation' as const,
      draft,
    },
    200,
  );
});

// GET /transactions/:id
const getRoute = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['Transactions'],
  summary: 'Get transaction by ID',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    200: {
      description: 'Transaction details',
      content: { 'application/json': { schema: z.object({ data: TransactionSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

transactionRoutes.openapi(getRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const row = await withUserContext(db, userId, async (tx) => {
    const [found] = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .limit(1);
    return found;
  });

  if (!row) throw notFound('Transaction not found.');
  return c.json({ data: serializeTransaction(row) }, 200);
});

// PATCH /transactions/:id
const updateRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Transactions'],
  summary: 'Update transaction fields and reconcile account balance if amount changed',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            amount_cents: PositiveCentsSchema.optional(),
            description: z.string().min(1).max(255).optional(),
            merchant_name: z.string().max(160).nullable().optional(),
            notes: z.string().max(1000).nullable().optional(),
            occurred_at: z.string().datetime().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Transaction updated',
      content: { 'application/json': { schema: z.object({ data: TransactionSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

transactionRoutes.openapi(updateRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const body = c.req.valid('json');

  const updated = await withUserContext(db, userId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .for('update')
      .limit(1);

    if (!existing) return null;

    let counterpart: typeof transactions.$inferSelect | null = null;
    if (existing.type === 'transfer') {
      if (!existing.counterpartTransactionId) {
        throw conflict(
          'Transfer counterpart transaction is missing or deleted.',
          'TRANSFER_PAIR_BROKEN',
        );
      }
      const [foundCounterpart] = await tx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.id, existing.counterpartTransactionId),
            eq(transactions.userId, userId),
            isNull(transactions.deletedAt),
          ),
        )
        .for('update')
        .limit(1);
      if (!foundCounterpart) {
        throw conflict(
          'Transfer counterpart transaction is missing or deleted.',
          'TRANSFER_PAIR_BROKEN',
        );
      }
      counterpart = foundCounterpart;
    }

    let occurredAt: Date | undefined;
    let occurredOn: string | undefined;
    if (body.occurred_at) {
      occurredAt = new Date(body.occurred_at);
      const [userRow] = await tx
        .select({ timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      occurredOn = formatDateInTimezone(occurredAt, userRow?.timezone || DEFAULT_TIMEZONE);
    }

    const patchFields = {
      ...(body.amount_cents !== undefined ? { amountCents: body.amount_cents } : {}),
      ...(body.description !== undefined
        ? {
            description: body.description.trim(),
            normalizedDescription: normalizeDescription(body.description),
          }
        : {}),
      ...(body.merchant_name !== undefined ? { merchantName: body.merchant_name } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      ...(occurredAt && occurredOn ? { occurredAt, occurredOn } : {}),
      updatedAt: new Date(),
    };

    const [row] = await tx
      .update(transactions)
      .set(patchFields)
      .where(and(eq(transactions.id, id), eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .returning();

    if (!row) return null;

    const accountDiffs: Array<{ accountId: string; diff: number }> = [];
    if (body.amount_cents !== undefined && body.amount_cents !== existing.amountCents) {
      const oldDelta = getSignedDelta(existing.type, existing.amountCents, existing.transferDirection);
      const newDelta = getSignedDelta(existing.type, body.amount_cents, existing.transferDirection);
      accountDiffs.push({ accountId: existing.accountId, diff: newDelta - oldDelta });
    }

    if (counterpart) {
      const [updatedCounterpart] = await tx
        .update(transactions)
        .set(patchFields)
        .where(
          and(
            eq(transactions.id, counterpart.id),
            eq(transactions.userId, userId),
            isNull(transactions.deletedAt),
          ),
        )
        .returning();

      if (updatedCounterpart && body.amount_cents !== undefined && body.amount_cents !== counterpart.amountCents) {
        const oldCpDelta = getSignedDelta(
          counterpart.type,
          counterpart.amountCents,
          counterpart.transferDirection,
        );
        const newCpDelta = getSignedDelta(
          counterpart.type,
          body.amount_cents,
          counterpart.transferDirection,
        );
        accountDiffs.push({ accountId: counterpart.accountId, diff: newCpDelta - oldCpDelta });
      }
    }

    // Deadlock prevention: update account balances in deterministic sorted account ID order
    accountDiffs.sort((a, b) => a.accountId.localeCompare(b.accountId));
    for (const item of accountDiffs) {
      await tx
        .update(accounts)
        .set({
          cachedBalanceCents: sql`${accounts.cachedBalanceCents} + ${item.diff}`,
          updatedAt: new Date(),
        })
        .where(and(eq(accounts.id, item.accountId), eq(accounts.userId, userId)));
    }

    return row;
  });

  if (!updated) throw notFound('Transaction not found.');
  return c.json({ data: serializeTransaction(updated) }, 200);
});

// DELETE /transactions/:id (soft-delete reconciling balance)
const deleteRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Transactions'],
  summary: 'Soft-delete a transaction (and counterpart if transfer) reconciling account balance',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    204: { description: 'Transaction soft-deleted' },
    404: ErrorResponses[404],
  },
});

transactionRoutes.openapi(deleteRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const deleted = await withUserContext(db, userId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .for('update')
      .limit(1);

    if (!existing) return false;

    const toDelete = [existing];
    if (existing.type === 'transfer' && existing.counterpartTransactionId) {
      const [counterpart] = await tx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.id, existing.counterpartTransactionId),
            eq(transactions.userId, userId),
            isNull(transactions.deletedAt),
          ),
        )
        .for('update')
        .limit(1);
      if (counterpart) toDelete.push(counterpart);
    }

    const now = new Date();
    let deletedCount = 0;
    const balanceReversals: Array<{ accountId: string; signedDelta: number }> = [];

    // Deadlock prevention: sort transaction legs deterministically before updating
    toDelete.sort((a, b) => a.id.localeCompare(b.id));
    for (const item of toDelete) {
      const updatedRows = await tx
        .update(transactions)
        .set({ deletedAt: now, updatedAt: now })
        .where(
          and(
            eq(transactions.id, item.id),
            eq(transactions.userId, userId),
            isNull(transactions.deletedAt),
          ),
        )
        .returning({ id: transactions.id });

      if (updatedRows.length > 0) {
        deletedCount += 1;
        balanceReversals.push({
          accountId: item.accountId,
          signedDelta: getSignedDelta(item.type, item.amountCents, item.transferDirection),
        });
      }
    }

    // Deadlock prevention: update account balances in deterministic sorted account ID order
    balanceReversals.sort((a, b) => a.accountId.localeCompare(b.accountId));
    for (const rev of balanceReversals) {
      await tx
        .update(accounts)
        .set({
          cachedBalanceCents: sql`${accounts.cachedBalanceCents} - ${rev.signedDelta}`,
          updatedAt: now,
        })
        .where(and(eq(accounts.id, rev.accountId), eq(accounts.userId, userId)));
    }

    return deletedCount > 0;
  });

  if (!deleted) throw notFound('Transaction not found.');
  return c.body(null, 204);
});

// PATCH /transactions/:id/category (recategorize + AI feedback loop + embedding job)
const recategorizeRoute = createRoute({
  method: 'patch',
  path: '/{id}/category',
  tags: ['Transactions', 'AI'],
  summary: 'Recategorize transaction, record AI feedback, enqueue embedding job, and return suggested_rule',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            category_id: UuidSchema,
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Transaction recategorized',
      content: {
        'application/json': {
          schema: z.object({
            transaction: TransactionSchema,
            suggested_rule: SuggestedRuleSchema.nullable(),
          }),
        },
      },
    },
    404: ErrorResponses[404],
    422: ErrorResponses[422],
  },
});

transactionRoutes.openapi(recategorizeRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const { category_id } = c.req.valid('json');

  const result = await withUserContext(db, userId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, id), eq(transactions.userId, userId), isNull(transactions.deletedAt)))
      .limit(1);

    if (!existing) return null;

    if (existing.type === 'transfer') {
      throw unprocessable('Transfer transactions cannot be categorized.', [
        { field: 'category_id', message: 'Transfers cannot have a category' },
      ]);
    }

    await assertOwnedCategory(tx, userId, category_id, existing.type);

    const [updatedTx] = await tx
      .update(transactions)
      .set({
        categoryId: category_id,
        categorizationSource: 'user',
        confidenceScore: '1.000',
        needsReview: false,
        updatedAt: new Date(),
      })
      .where(eq(transactions.id, id))
      .returning();

    const feedback = await recordCategorizationFeedback(tx, {
      userId,
      transactionId: existing.id,
      description: existing.description,
      merchantName: existing.merchantName,
      previousCategoryId: existing.categoryId,
      correctedCategoryId: category_id,
      action: existing.categoryId === category_id ? 'confirmed' : 'recategorized',
    });

    return {
      transaction: updatedTx!,
      feedbackId: feedback.feedbackId,
      suggestedRule: feedback.suggestedRule,
      embeddingText: buildEmbeddingText({
        description: existing.description,
        merchantName: existing.merchantName,
        amountCents: existing.amountCents,
        type: existing.type,
      }),
    };
  });

  if (!result) throw notFound('Transaction not found.');

  await enqueueEmbeddingJob({
    userId,
    feedbackEventId: result.feedbackId,
    text: result.embeddingText,
  });

  return c.json(
    {
      transaction: serializeTransaction(result.transaction),
      suggested_rule: result.suggestedRule
        ? {
            name: result.suggestedRule.name,
            match_field: result.suggestedRule.matchField,
            match_operator: result.suggestedRule.matchOperator,
            match_value: result.suggestedRule.matchValue,
            category_id: result.suggestedRule.categoryId,
            occurrences: result.suggestedRule.occurrences,
          }
        : null,
    },
    200,
  );
});

export { transactionRoutes };
