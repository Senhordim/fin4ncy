import { z } from '@hono/zod-openapi';
import {
  ACCOUNT_TYPES,
  AI_MESSAGE_ROLES,
  BUDGET_PERIOD_TYPES,
  CATEGORIZATION_SOURCES,
  CATEGORY_KINDS,
  DEFAULT_CURRENCY,
  IMPORT_JOB_STATUSES,
  IMPORT_JOB_TYPES,
  RULE_MATCH_FIELDS,
  RULE_MATCH_OPERATORS,
  TRANSACTION_TYPES,
} from '@fin4ncy/shared';

export const UuidSchema = z.string().uuid().openapi({ example: '0195a2b0-4f1a-7c30-9a12-000000000101' });

export const CurrencySchema = z
  .string()
  .regex(/^[A-Z]{3}$/, 'Must be a 3-letter ISO 4217 currency code')
  .default(DEFAULT_CURRENCY)
  .openapi({ example: 'BRL' });

export const PositiveCentsSchema = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER)
  .openapi({ example: 8990 });

export const MoneyCentsSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER)
  .openapi({ example: 125050 });

export const HexColorSchema = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Must be a 6-digit hex color')
  .openapi({ example: '#0F172A' });

export const AccountTypeSchema = z.enum(ACCOUNT_TYPES);
export const CategoryKindSchema = z.enum(CATEGORY_KINDS);
export const TransactionTypeSchema = z.enum(TRANSACTION_TYPES);
export const CategorizationSourceSchema = z.enum(CATEGORIZATION_SOURCES);
export const RuleMatchFieldSchema = z.enum(RULE_MATCH_FIELDS);
export const RuleMatchOperatorSchema = z.enum(RULE_MATCH_OPERATORS);
export const BudgetPeriodTypeSchema = z.enum(BUDGET_PERIOD_TYPES);
export const ImportJobTypeSchema = z.enum(IMPORT_JOB_TYPES);
export const ImportJobStatusSchema = z.enum(IMPORT_JOB_STATUSES);
export const AiMessageRoleSchema = z.enum(AI_MESSAGE_ROLES);

export const TransactionDraftSchema = z
  .object({
    description: z.string(),
    merchant_name: z.string().nullable().optional(),
    amount_cents: z.number().int().min(0),
    currency: CurrencySchema,
    type: TransactionTypeSchema,
    occurred_at: z.string(),
    account_id: UuidSchema.nullable().optional(),
    category_id: UuidSchema.nullable().optional(),
    confidence_score: z.number().nullable().optional(),
    categorization_source: CategorizationSourceSchema.optional(),
    overall_confidence: z.number().min(0).max(1),
    uncertain_fields: z.array(z.string()),
    rationale: z.string().optional(),
    raw_input: z.string().optional(),
  })
  .openapi('TransactionDraft');

export const CopilotCitationSchema = z
  .object({
    transaction_id: UuidSchema,
    description: z.string(),
    amount_cents: z.number().int(),
    occurred_at: z.string(),
    category_name: z.string().optional(),
  })
  .openapi('CopilotCitation');

export const ProblemDetailsSchema = z
  .object({
    type: z.string(),
    title: z.string(),
    status: z.number().int(),
    detail: z.string(),
    instance: z.string().optional(),
    code: z.string(),
    trace_id: z.string().optional(),
    errors: z
      .array(
        z.object({
          field: z.string(),
          message: z.string(),
        }),
      )
      .optional(),
  })
  .openapi('ProblemDetails');

export const CursorPaginationSchema = z
  .object({
    next_cursor: z.string().nullable(),
    prev_cursor: z.string().nullable(),
    has_more: z.boolean(),
    limit: z.number().int(),
  })
  .openapi('CursorPagination');

export const ErrorResponses = {
  400: {
    description: 'Bad Request',
    content: { 'application/problem+json': { schema: ProblemDetailsSchema } },
  },
  401: {
    description: 'Unauthorized',
    content: { 'application/problem+json': { schema: ProblemDetailsSchema } },
  },
  404: {
    description: 'Not Found',
    content: { 'application/problem+json': { schema: ProblemDetailsSchema } },
  },
  409: {
    description: 'Conflict',
    content: { 'application/problem+json': { schema: ProblemDetailsSchema } },
  },
  422: {
    description: 'Validation Failed',
    content: { 'application/problem+json': { schema: ProblemDetailsSchema } },
  },
} as const;
