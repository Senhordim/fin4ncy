import { createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import {
  accounts,
  and,
  eq,
  importJobs,
  isNull,
  sql,
  transactions,
  users,
  withUserContext,
} from '@fin4ncy/db';
import {
  createProblemDetails,
  DEFAULT_TIMEZONE,
  formatDateInTimezone,
  generateUuidV7,
  normalizeDescription,
  type TransactionDraft,
} from '@fin4ncy/shared';
import { getEnv } from '../config/env.js';
import {
  ReceiptValidationError,
  uploadReceiptObject,
} from '../infra/storage/tigris.js';
import { ApiError, conflict, notFound, unprocessable } from '../lib/errors.js';
import { assertOwnedAccount, assertOwnedCategory } from '../lib/ownership.js';
import { getSignedDelta } from '../lib/transfers.js';
import { requireAuth } from '../middleware/auth.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { extractReceiptDraft } from '../modules/ai/index.js';
import { enqueueReceiptOcrJob } from '../worker/queues.js';
import { createRouter } from '../types.js';
import {
  CategorizationSourceSchema,
  CurrencySchema,
  ErrorResponses,
  ImportJobStatusSchema,
  ImportJobTypeSchema,
  PositiveCentsSchema,
  TransactionDraftSchema,
  TransactionTypeSchema,
  UuidSchema,
} from './schemas.js';

const importRoutes = createRouter();
importRoutes.use('*', requireAuth);

const ImportJobSchema = z
  .object({
    id: UuidSchema,
    job_type: ImportJobTypeSchema,
    status: ImportJobStatusSchema,
    file_key: z.string().nullable(),
    file_mime: z.string().nullable(),
    original_filename: z.string().nullable(),
    extracted_drafts: z.array(TransactionDraftSchema),
    error_message: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
    confirmed_at: z.string().nullable(),
  })
  .openapi('ImportJob');

const CreatedTxSummarySchema = z.object({
  id: UuidSchema,
  account_id: UuidSchema,
  category_id: UuidSchema.nullable(),
  type: TransactionTypeSchema,
  amount_cents: PositiveCentsSchema,
  currency: CurrencySchema,
  description: z.string(),
  occurred_at: z.string(),
  categorization_source: CategorizationSourceSchema,
});

function serializeImportJob(job: typeof importJobs.$inferSelect) {
  return {
    id: job.id,
    job_type: job.jobType,
    status: job.status,
    file_key: job.fileKey,
    file_mime: job.fileMime,
    original_filename: job.originalFilename,
    extracted_drafts: job.extractedDrafts ?? [],
    error_message: job.errorMessage,
    created_at: job.createdAt.toISOString(),
    updated_at: job.updatedAt.toISOString(),
    confirmed_at: job.confirmedAt ? job.confirmedAt.toISOString() : null,
  };
}

const aiUploadRateLimit = rateLimit({ windowMs: 60_000, max: 20, keyPrefix: 'ai' });
const receiptBodyLimit = bodyLimit({
  maxSize: 11 * 1024 * 1024, // 10 MB file + multipart overhead
  onError: (c) =>
    c.json(
      createProblemDetails({
        type: 'https://api.fin4ncy.app/errors/payload-too-large',
        title: 'Payload Too Large',
        status: 413,
        detail: 'Receipt upload exceeds the maximum allowed size of 10 MB.',
        instance: c.req.path,
        code: 'RECEIPT_TOO_LARGE',
        trace_id: c.get('traceId'),
      }),
      413,
      { 'Content-Type': 'application/problem+json' },
    ),
});

// POST /imports/receipts
const uploadReceiptRoute = createRoute({
  method: 'post',
  path: '/receipts',
  tags: ['Imports', 'AI'],
  summary: 'Upload receipt image for async OCR extraction (202 Accepted)',
  security: [{ bearerAuth: [] }],
  middleware: [aiUploadRateLimit, receiptBodyLimit] as const,
  request: {
    body: {
      required: true,
      content: {
        'multipart/form-data': {
          schema: z.object({
            file: z.any(),
            qr_code: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    202: {
      description: 'Receipt import job accepted',
      content: { 'application/json': { schema: z.object({ data: ImportJobSchema }) } },
    },
    413: {
      description: 'Receipt file too large',
      content: { 'application/problem+json': { schema: ErrorResponses[422].content['application/problem+json'].schema } },
    },
    422: ErrorResponses[422],
  },
});

importRoutes.openapi(uploadReceiptRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');

  const body = await c.req.parseBody().catch(() => null);
  if (!body) {
    throw unprocessable('Expected multipart/form-data payload.', [
      { field: 'file', message: 'Multipart form data required' },
    ]);
  }

  const fileField = body.file;
  const qrCodeField = body.qr_code;
  const qrCodeText = typeof qrCodeField === 'string' && qrCodeField.trim() ? qrCodeField.trim() : null;

  if (!fileField || typeof fileField === 'string' || !('arrayBuffer' in fileField)) {
    throw unprocessable('Missing receipt file in form field "file".', [
      { field: 'file', message: 'Receipt image file is required' },
    ]);
  }

  const file = fileField as File;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const importJobId = generateUuidV7();

  let uploaded: Awaited<ReturnType<typeof uploadReceiptObject>>;
  try {
    uploaded = await uploadReceiptObject({
      userId,
      importJobId,
      mimeType: file.type || '',
      bytes,
    });
  } catch (err) {
    if (err instanceof ReceiptValidationError) {
      throw new ApiError({
        status: err.status,
        code: err.code,
        title: err.status === 413 ? 'Payload Too Large' : 'Invalid Receipt File',
        detail: err.message,
      });
    }
    throw err;
  }

  const env = getEnv();
  const shouldProcessInline = env.AI_MOCK_MODE || !env.REDIS_URL;

  // Short transaction 1: insert pending import_job
  let job = await withUserContext(db, userId, async (tx) => {
    const [inserted] = await tx
      .insert(importJobs)
      .values({
        id: importJobId,
        userId,
        jobType: 'receipt',
        status: 'pending',
        fileKey: uploaded.key,
        fileMime: file.type || 'image/jpeg',
        originalFilename: file.name?.slice(0, 255) || 'receipt',
        extractedDrafts: [],
      })
      .returning();

    if (!inserted) throw new Error('Failed to create import job');
    return inserted;
  });

  if (shouldProcessInline) {
    // Item 22 + A.1 + Item 20: Run external OCR extraction OUTSIDE db.transaction; mark failed on error
    let drafts: TransactionDraft[];
    try {
      drafts = await extractReceiptDraft(db, {
        userId,
        bytes,
        mimeType: file.type || 'image/jpeg',
        qrCodeText,
        runDb: (fn) => withUserContext(db, userId, fn),
      });
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message.slice(0, 500) : 'Receipt OCR extraction failed';
      await withUserContext(db, userId, async (tx) => {
        await tx
          .update(importJobs)
          .set({
            status: 'failed',
            errorMessage,
            updatedAt: new Date(),
          })
          .where(and(eq(importJobs.id, importJobId), eq(importJobs.userId, userId)));
      });
      throw new ApiError({
        status: 502,
        code: 'RECEIPT_OCR_FAILED',
        title: 'Receipt OCR Failed',
        detail: errorMessage,
      });
    }

    // Short transaction 2: persist extracted drafts
    job = await withUserContext(db, userId, async (tx) => {
      const [updated] = await tx
        .update(importJobs)
        .set({
          status: 'ready_for_review',
          extractedDrafts: drafts,
          updatedAt: new Date(),
        })
        .where(eq(importJobs.id, importJobId))
        .returning();

      return updated ?? job;
    });
  } else {
    await enqueueReceiptOcrJob({
      userId,
      importJobId: job.id,
      fileKey: uploaded.key,
      fileMime: job.fileMime ?? 'image/jpeg',
      qrCodeText,
    });
  }

  return c.json({ data: serializeImportJob(job) }, 202);
});

// GET /imports/:id
const getImportRoute = createRoute({
  method: 'get',
  path: '/{id}',
  tags: ['Imports'],
  summary: 'Get import job status and extracted transaction drafts',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    200: {
      description: 'Import job details',
      content: { 'application/json': { schema: z.object({ data: ImportJobSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

importRoutes.openapi(getImportRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const job = await withUserContext(db, userId, async (tx) => {
    const [found] = await tx
      .select()
      .from(importJobs)
      .where(and(eq(importJobs.id, id), eq(importJobs.userId, userId)))
      .limit(1);
    return found;
  });

  if (!job) throw notFound('Import job not found.');
  return c.json({ data: serializeImportJob(job) }, 200);
});

// POST /imports/:id/confirm
const confirmImportRoute = createRoute({
  method: 'post',
  path: '/{id}/confirm',
  tags: ['Imports'],
  summary: 'Confirm reviewed import drafts and commit transactions atomically',
  security: [{ bearerAuth: [] }],
  middleware: [idempotencyMiddleware] as const,
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: false,
      content: {
        'application/json': {
          schema: z.object({
            drafts: z.array(TransactionDraftSchema).optional(),
            account_id: UuidSchema.optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Import job confirmed and transactions created',
      content: {
        'application/json': {
          schema: z.object({
            import_job: ImportJobSchema,
            transactions: z.array(CreatedTxSummarySchema),
          }),
        },
      },
    },
    404: ErrorResponses[404],
    409: ErrorResponses[409],
    422: ErrorResponses[422],
  },
});

importRoutes.openapi(confirmImportRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const body = (await c.req.json().catch(() => ({}))) as {
    drafts?: TransactionDraft[];
    account_id?: string;
  };

  const result = await withUserContext(db, userId, async (tx) => {
    const [job] = await tx
      .select()
      .from(importJobs)
      .where(and(eq(importJobs.id, id), eq(importJobs.userId, userId)))
      .for('update')
      .limit(1);

    if (!job) return null;
    if (job.status === 'confirmed') {
      throw conflict('Import job has already been confirmed.', 'IMPORT_ALREADY_CONFIRMED');
    }
    if (job.status !== 'ready_for_review') {
      throw conflict(
        `Import job is not ready for review (current status: ${job.status}).`,
        'IMPORT_NOT_READY',
      );
    }

    const draftsToCommit = body.drafts ?? job.extractedDrafts ?? [];
    if (draftsToCommit.length === 0) {
      throw unprocessable('No transaction drafts available to confirm.', [
        { field: 'drafts', message: 'At least one draft is required' },
      ]);
    }

    const [userRow] = await tx
      .select({ timezone: users.timezone })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const userTimezone = userRow?.timezone || DEFAULT_TIMEZONE;

    let fallbackAccountId: string | null = body.account_id ?? null;
    if (fallbackAccountId) {
      const acc = await assertOwnedAccount(tx, userId, fallbackAccountId);
      if (acc.isArchived) {
        throw unprocessable(
          'Cannot import transactions into an archived account.',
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
      fallbackAccountId = firstAcc?.id ?? null;
    }

    const createdTxs = [];
    for (const draft of draftsToCommit) {
      const accountId = draft.account_id ?? fallbackAccountId;
      if (!accountId) {
        throw unprocessable('An account_id is required to commit imported transactions.', [
          { field: 'account_id', message: 'No active account found' },
        ]);
      }
      const targetAccount = await assertOwnedAccount(tx, userId, accountId);
      if (targetAccount.isArchived) {
        throw unprocessable(
          'Cannot import transactions into an archived account.',
          [{ field: 'account_id', message: 'Account is archived' }],
          'ACCOUNT_ARCHIVED',
        );
      }

      const accountCurrency = targetAccount.currency.trim();
      if (draft.currency && draft.currency.trim() !== accountCurrency) {
        throw unprocessable(
          `Draft currency (${draft.currency}) must match account currency (${accountCurrency}).`,
          [{ field: 'drafts', message: `Expected currency "${accountCurrency}"` }],
          'CURRENCY_MISMATCH',
        );
      }

      if (!Number.isSafeInteger(draft.amount_cents) || draft.amount_cents <= 0) {
        throw unprocessable('Each draft must have a positive integer amount_cents.', [
          { field: 'drafts', message: 'amount_cents must be > 0' },
        ]);
      }

      const occurredAt = new Date(draft.occurred_at);
      const occurredOn = formatDateInTimezone(occurredAt, userTimezone);
      const txType = draft.type === 'transfer' ? 'expense' : draft.type;

      if (draft.category_id) {
        await assertOwnedCategory(tx, userId, draft.category_id, txType);
      }

      const [inserted] = await tx
        .insert(transactions)
        .values({
          id: generateUuidV7(),
          userId,
          accountId,
          categoryId: draft.category_id ?? null,
          type: txType,
          amountCents: draft.amount_cents,
          currency: accountCurrency,
          occurredAt,
          occurredOn,
          description: draft.description,
          normalizedDescription: normalizeDescription(draft.description),
          merchantName: draft.merchant_name ?? null,
          entrySource: 'receipt_ocr',
          categorizationSource: draft.categorization_source ?? (draft.category_id ? 'ai_llm' : 'uncategorized'),
          confidenceScore:
            draft.confidence_score !== undefined && draft.confidence_score !== null
              ? draft.confidence_score.toFixed(3)
              : null,
          aiRationale: draft.rationale ?? null,
          needsReview: false,
        })
        .returning();

      if (inserted) {
        createdTxs.push(inserted);
        const signedDelta = getSignedDelta(txType, draft.amount_cents);
        await tx
          .update(accounts)
          .set({
            cachedBalanceCents: sql`${accounts.cachedBalanceCents} + ${signedDelta}`,
            updatedAt: new Date(),
          })
          .where(and(eq(accounts.id, accountId), eq(accounts.userId, userId)));
      }
    }

    const now = new Date();
    const [confirmedJob] = await tx
      .update(importJobs)
      .set({
        status: 'confirmed',
        confirmedAt: now,
        updatedAt: now,
      })
      .where(eq(importJobs.id, id))
      .returning();

    return {
      importJob: confirmedJob ?? job,
      createdTxs,
    };
  });

  if (!result) throw notFound('Import job not found.');

  return c.json(
    {
      import_job: serializeImportJob(result.importJob),
      transactions: result.createdTxs.map((t) => ({
        id: t.id,
        account_id: t.accountId,
        category_id: t.categoryId,
        type: t.type,
        amount_cents: t.amountCents,
        currency: t.currency.trim(),
        description: t.description,
        occurred_at: t.occurredAt.toISOString(),
        categorization_source: t.categorizationSource,
      })),
    },
    200,
  );
});

export { importRoutes };
