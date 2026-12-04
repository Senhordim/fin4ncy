import { z } from '@hono/zod-openapi';
import {
  ACCOUNT_TYPES,
  BUDGET_PERIOD_TYPES,
  CATEGORIZATION_SOURCES,
  CATEGORY_KINDS,
  DEFAULT_CURRENCY,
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
