/**
 * Canonical domain enums shared across DB, REST API, AI pipeline, and Svelte 5 UI.
 */

export const CATEGORIZATION_SOURCES = [
  'user',
  'rule',
  'ai_semantic',
  'ai_llm',
  'uncategorized',
] as const;
export type CategorizationSource = (typeof CATEGORIZATION_SOURCES)[number];

export const TRANSACTION_TYPES = ['expense', 'income', 'transfer'] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

export const TRANSFER_DIRECTIONS = ['in', 'out'] as const;
export type TransferDirection = (typeof TRANSFER_DIRECTIONS)[number];

export const TRANSACTION_STATUSES = ['pending', 'posted', 'reconciled', 'voided'] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

export const ACCOUNT_TYPES = [
  'checking',
  'savings',
  'cash',
  'credit_card',
  'investment',
] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const CATEGORY_KINDS = ['expense', 'income'] as const;
export type CategoryKind = (typeof CATEGORY_KINDS)[number];

export const RULE_MATCH_FIELDS = ['description', 'merchant_name', 'any'] as const;
export type RuleMatchField = (typeof RULE_MATCH_FIELDS)[number];

export const RULE_MATCH_OPERATORS = ['equals', 'contains', 'starts_with', 'regex'] as const;
export type RuleMatchOperator = (typeof RULE_MATCH_OPERATORS)[number];

export const RULE_CREATORS = ['user', 'ai_suggested'] as const;
export type RuleCreator = (typeof RULE_CREATORS)[number];

export const ENTRY_SOURCES = [
  'manual',
  'natural_language',
  'voice',
  'receipt_ocr',
  'import_ofx',
  'import_csv',
  'recurring',
] as const;
export type EntrySource = (typeof ENTRY_SOURCES)[number];

export const BUDGET_PERIOD_TYPES = ['weekly', 'monthly', 'yearly'] as const;
export type BudgetPeriodType = (typeof BUDGET_PERIOD_TYPES)[number];

export const FEEDBACK_ACTIONS = ['corrected', 'confirmed', 'rule_created'] as const;
export type FeedbackAction = (typeof FEEDBACK_ACTIONS)[number];

export const IMPORT_JOB_TYPES = ['receipt', 'csv', 'ofx', 'pdf'] as const;
export type ImportJobType = (typeof IMPORT_JOB_TYPES)[number];

export const IMPORT_JOB_STATUSES = [
  'pending',
  'processing',
  'ready_for_review',
  'confirmed',
  'failed',
] as const;
export type ImportJobStatus = (typeof IMPORT_JOB_STATUSES)[number];

export const AI_MESSAGE_ROLES = ['user', 'assistant', 'tool'] as const;
export type AiMessageRole = (typeof AI_MESSAGE_ROLES)[number];

export const COPILOT_SSE_EVENT_TYPES = [
  'tool_call',
  'tool_result',
  'token',
  'citations',
  'done',
  'error',
] as const;
export type CopilotSseEventType = (typeof COPILOT_SSE_EVENT_TYPES)[number];

export const DEFAULT_AI_CONFIDENCE_THRESHOLD = 0.85 as const;
