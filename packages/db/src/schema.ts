import { type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
  vector,
} from 'drizzle-orm/pg-core';
import type {
  AccountType,
  AiMessageRole,
  BudgetPeriodType,
  CategorizationSource,
  CategoryKind,
  CopilotCitation,
  EntrySource,
  FeedbackAction,
  ImportJobStatus,
  ImportJobType,
  RuleCreator,
  RuleMatchField,
  RuleMatchOperator,
  TransactionDraft,
  TransactionStatus,
  TransactionType,
  TransferDirection,
} from '@fin4ncy/shared';

// ---------------------------------------------------------------------------
// 1. users
// ---------------------------------------------------------------------------
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    email: varchar('email', { length: 320 }).notNull(),
    fullName: varchar('full_name', { length: 160 }).notNull(),
    passwordHash: text('password_hash'),
    defaultCurrency: char('default_currency', { length: 3 }).notNull().default('BRL'),
    locale: varchar('locale', { length: 16 }).notNull().default('pt-BR'),
    timezone: varchar('timezone', { length: 64 }).notNull().default('America/Sao_Paulo'),
    aiAutoCategorize: boolean('ai_auto_categorize').notNull().default(true),
    aiConfidenceThreshold: numeric('ai_confidence_threshold', { precision: 4, scale: 3 })
      .notNull()
      .default('0.850'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_users_email_active')
      .on(sql`LOWER(${table.email})`)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      'chk_users_ai_confidence_threshold',
      sql`${table.aiConfidenceThreshold} >= 0.000 AND ${table.aiConfidenceThreshold} <= 1.000`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. refresh_tokens (session management, rotation & reuse detection)
// ---------------------------------------------------------------------------
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: char('token_hash', { length: 64 }).notNull(), // SHA-256 hex
    familyId: uuid('family_id').notNull(), // UUIDv7 grouping rotated tokens
    userAgent: varchar('user_agent', { length: 255 }),
    ipAddress: varchar('ip_address', { length: 64 }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedByTokenId: uuid('replaced_by_token_id').references(
      (): AnyPgColumn => refreshTokens.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_refresh_tokens_hash').on(table.tokenHash),
    index('idx_refresh_tokens_user_active')
      .on(table.userId, table.expiresAt)
      .where(sql`${table.revokedAt} IS NULL`),
    index('idx_refresh_tokens_family').on(table.familyId),
  ],
);

// ---------------------------------------------------------------------------
// 3. accounts
// ---------------------------------------------------------------------------
export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 120 }).notNull(),
    type: varchar('type', { length: 24 }).$type<AccountType>().notNull(),
    institutionName: varchar('institution_name', { length: 120 }),
    currency: char('currency', { length: 3 }).notNull().default('BRL'),
    initialBalanceCents: bigint('initial_balance_cents', { mode: 'number' }).notNull().default(0),
    cachedBalanceCents: bigint('cached_balance_cents', { mode: 'number' }).notNull().default(0),
    creditLimitCents: bigint('credit_limit_cents', { mode: 'number' }),
    closingDay: smallint('closing_day'),
    dueDay: smallint('due_day'),
    color: char('color', { length: 7 }).notNull().default('#0F172A'),
    icon: varchar('icon', { length: 48 }).notNull().default('wallet'),
    isArchived: boolean('is_archived').notNull().default(false),
    includeInNetWorth: boolean('include_in_net_worth').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_accounts_user_active')
      .on(table.userId, table.isArchived)
      .where(sql`${table.deletedAt} IS NULL`),
    check(
      'chk_accounts_type',
      sql`${table.type} IN ('checking', 'savings', 'cash', 'credit_card', 'investment')`,
    ),
    check(
      'chk_accounts_credit_limit',
      sql`${table.creditLimitCents} IS NULL OR ${table.creditLimitCents} >= 0`,
    ),
    check(
      'chk_accounts_closing_day',
      sql`${table.closingDay} IS NULL OR ${table.closingDay} BETWEEN 1 AND 31`,
    ),
    check(
      'chk_accounts_due_day',
      sql`${table.dueDay} IS NULL OR ${table.dueDay} BETWEEN 1 AND 31`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. categories (max 2-level hierarchy enforced declaratively via composite FK)
// ---------------------------------------------------------------------------
export const categories = pgTable(
  'categories',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    level: smallint('level').notNull().default(1),
    parentLevel: smallint('parent_level').generatedAlwaysAs(
      (): SQL => sql`CASE WHEN parent_id IS NOT NULL THEN 1 ELSE NULL END`,
    ),
    kind: varchar('kind', { length: 16 }).$type<CategoryKind>().notNull(),
    name: varchar('name', { length: 80 }).notNull(),
    slug: varchar('slug', { length: 96 }).notNull(),
    systemKey: varchar('system_key', { length: 96 }),
    icon: varchar('icon', { length: 48 }).notNull().default('tag'),
    color: char('color', { length: 7 }).notNull().default('#64748B'),
    sortOrder: integer('sort_order').notNull().default(0),
    isSystem: boolean('is_system').notNull().default(false),
    isArchived: boolean('is_archived').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    unique('uq_categories_id_level_user_kind').on(table.id, table.level, table.userId, table.kind),
    foreignKey({
      name: 'fk_categories_parent_must_be_level1',
      columns: [table.parentId, table.parentLevel, table.userId, table.kind],
      foreignColumns: [table.id, table.level, table.userId, table.kind],
    }).onDelete('restrict'),
    uniqueIndex('uq_categories_user_slug_active')
      .on(table.userId, table.kind, table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
    index('idx_categories_user_kind_sort')
      .on(table.userId, table.kind, table.sortOrder)
      .where(sql`${table.deletedAt} IS NULL`),
    check('chk_categories_level', sql`${table.level} IN (1, 2)`),
    check('chk_categories_kind', sql`${table.kind} IN ('expense', 'income')`),
    check(
      'chk_categories_hierarchy',
      sql`(${table.level} = 1 AND ${table.parentId} IS NULL) OR (${table.level} = 2 AND ${table.parentId} IS NOT NULL)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 5. categorization_rules (Layer 1 deterministic engine)
// ---------------------------------------------------------------------------
export const categorizationRules = pgTable(
  'categorization_rules',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    name: varchar('name', { length: 120 }).notNull(),
    matchField: varchar('match_field', { length: 24 })
      .$type<RuleMatchField>()
      .notNull()
      .default('description'),
    matchOperator: varchar('match_operator', { length: 24 })
      .$type<RuleMatchOperator>()
      .notNull()
      .default('contains'),
    matchValue: text('match_value').notNull(),
    transactionType: varchar('transaction_type', { length: 16 }).$type<CategoryKind>(),
    minAmountCents: bigint('min_amount_cents', { mode: 'number' }),
    maxAmountCents: bigint('max_amount_cents', { mode: 'number' }),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    autoTagIds: uuid('auto_tag_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    priority: integer('priority').notNull().default(100),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: varchar('created_by', { length: 16 })
      .$type<RuleCreator>()
      .notNull()
      .default('user'),
    hitCount: integer('hit_count').notNull().default(0),
    lastMatchedAt: timestamp('last_matched_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_rules_user_active_priority')
      .on(table.userId, table.priority)
      .where(sql`${table.deletedAt} IS NULL AND ${table.isActive} = TRUE`),
    check(
      'chk_rules_match_field',
      sql`${table.matchField} IN ('description', 'merchant_name', 'any')`,
    ),
    check(
      'chk_rules_match_operator',
      sql`${table.matchOperator} IN ('equals', 'contains', 'starts_with', 'regex')`,
    ),
    check(
      'chk_rules_transaction_type',
      sql`${table.transactionType} IS NULL OR ${table.transactionType} IN ('expense', 'income')`,
    ),
    check(
      'chk_rules_amount_range',
      sql`${table.minAmountCents} IS NULL OR ${table.maxAmountCents} IS NULL OR ${table.minAmountCents} <= ${table.maxAmountCents}`,
    ),
    check('chk_rules_created_by', sql`${table.createdBy} IN ('user', 'ai_suggested')`),
  ],
);

// ---------------------------------------------------------------------------
// 6. transactions
// ---------------------------------------------------------------------------
export const transactions = pgTable(
  'transactions',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    type: varchar('type', { length: 16 }).$type<TransactionType>().notNull(),
    transferDirection: varchar('transfer_direction', { length: 3 }).$type<TransferDirection>(),
    transferGroupId: uuid('transfer_group_id'),
    counterpartTransactionId: uuid('counterpart_transaction_id').references(
      (): AnyPgColumn => transactions.id,
      { onDelete: 'set null' },
    ),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('BRL'),
    signedAmountCents: bigint('signed_amount_cents', { mode: 'number' }).generatedAlwaysAs(
      (): SQL =>
        sql`CASE WHEN type = 'income' OR (type = 'transfer' AND transfer_direction = 'in') THEN amount_cents ELSE -amount_cents END`,
    ),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    occurredOn: date('occurred_on', { mode: 'string' }).notNull(),
    description: varchar('description', { length: 255 }).notNull(),
    normalizedDescription: varchar('normalized_description', { length: 255 }).notNull(),
    merchantName: varchar('merchant_name', { length: 160 }),
    notes: text('notes'),
    status: varchar('status', { length: 16 })
      .$type<TransactionStatus>()
      .notNull()
      .default('posted'),
    entrySource: varchar('entry_source', { length: 24 })
      .$type<EntrySource>()
      .notNull()
      .default('manual'),
    categorizationSource: varchar('categorization_source', { length: 24 })
      .$type<CategorizationSource>()
      .notNull()
      .default('uncategorized'),
    categorizationRuleId: uuid('categorization_rule_id').references(() => categorizationRules.id, {
      onDelete: 'set null',
    }),
    confidenceScore: numeric('confidence_score', { precision: 4, scale: 3 }),
    aiRationale: varchar('ai_rationale', { length: 280 }),
    needsReview: boolean('needs_review').notNull().default(false),
    isSplit: boolean('is_split').notNull().default(false),
    externalId: varchar('external_id', { length: 128 }),
    idempotencyKey: varchar('idempotency_key', { length: 128 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_tx_user_feed')
      .on(table.userId, table.occurredAt, table.id)
      .where(sql`${table.deletedAt} IS NULL`),
    index('idx_tx_user_account_feed')
      .on(table.userId, table.accountId, table.occurredAt, table.id)
      .where(sql`${table.deletedAt} IS NULL`),
    index('idx_tx_user_needs_review')
      .on(table.userId, table.occurredAt)
      .where(sql`${table.deletedAt} IS NULL AND ${table.needsReview} = TRUE`),
    uniqueIndex('uq_tx_user_external_id')
      .on(table.userId, table.accountId, table.externalId)
      .where(sql`${table.externalId} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    uniqueIndex('uq_tx_user_idempotency')
      .on(table.userId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check('chk_tx_type', sql`${table.type} IN ('expense', 'income', 'transfer')`),
    check('chk_tx_amount_positive', sql`${table.amountCents} > 0`),
    check(
      'chk_tx_transfer_direction',
      sql`(${table.type} = 'transfer' AND ${table.transferDirection} IN ('in', 'out')) OR (${table.type} <> 'transfer' AND ${table.transferDirection} IS NULL)`,
    ),
    check(
      'chk_tx_transfer_group',
      sql`(${table.type} = 'transfer' AND ${table.transferGroupId} IS NOT NULL AND ${table.categoryId} IS NULL) OR (${table.type} <> 'transfer' AND ${table.transferGroupId} IS NULL)`,
    ),
    check(
      'chk_tx_status',
      sql`${table.status} IN ('pending', 'posted', 'reconciled', 'voided')`,
    ),
    check(
      'chk_tx_entry_source',
      sql`${table.entrySource} IN ('manual', 'natural_language', 'voice', 'receipt_ocr', 'import_ofx', 'import_csv', 'recurring')`,
    ),
    check(
      'chk_tx_categorization_source',
      sql`${table.categorizationSource} IN ('user', 'rule', 'ai_semantic', 'ai_llm', 'uncategorized')`,
    ),
    check(
      'chk_tx_confidence_score',
      sql`${table.confidenceScore} IS NULL OR (${table.confidenceScore} >= 0.000 AND ${table.confidenceScore} <= 1.000)`,
    ),
    check('chk_tx_split_no_single_category', sql`NOT ${table.isSplit} OR ${table.categoryId} IS NULL`),
  ],
);

// ---------------------------------------------------------------------------
// 7. tags & transaction_tags
// ---------------------------------------------------------------------------
export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 48 }).notNull(),
    slug: varchar('slug', { length: 56 }).notNull(),
    color: char('color', { length: 7 }).notNull().default('#6366F1'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_tags_user_slug_active')
      .on(table.userId, table.slug)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const transactionTags = pgTable(
  'transaction_tags',
  {
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.transactionId, table.tagId] }),
    index('idx_tx_tags_tag_id').on(table.tagId, table.transactionId),
  ],
);

// ---------------------------------------------------------------------------
// 8. budgets (categoryId nullable = global period budget)
// ---------------------------------------------------------------------------
export const budgets = pgTable(
  'budgets',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'restrict' }),
    periodType: varchar('period_type', { length: 16 })
      .$type<BudgetPeriodType>()
      .notNull()
      .default('monthly'),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    limitCents: bigint('limit_cents', { mode: 'number' }).notNull(),
    currency: char('currency', { length: 3 }).notNull().default('BRL'),
    rolloverEnabled: boolean('rollover_enabled').notNull().default(false),
    alertThresholdPct: smallint('alert_threshold_pct').notNull().default(80),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_budgets_user_category_period_active')
      .on(table.userId, table.categoryId, table.periodType, table.periodStart)
      .where(sql`${table.categoryId} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    uniqueIndex('uq_budgets_user_global_period_active')
      .on(table.userId, table.periodType, table.periodStart)
      .where(sql`${table.categoryId} IS NULL AND ${table.deletedAt} IS NULL`),
    check('chk_budgets_period_type', sql`${table.periodType} IN ('weekly', 'monthly', 'yearly')`),
    check('chk_budgets_limit_positive', sql`${table.limitCents} > 0`),
    check(
      'chk_budgets_alert_threshold_pct',
      sql`${table.alertThresholdPct} BETWEEN 1 AND 100`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 9. ai_feedback_events (semantic memory with pgvector 1536)
// ---------------------------------------------------------------------------
export const aiFeedbackEvents = pgTable(
  'ai_feedback_events',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    normalizedDescription: varchar('normalized_description', { length: 255 }).notNull(),
    merchantName: varchar('merchant_name', { length: 160 }),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    transactionType: varchar('transaction_type', { length: 16 }).$type<CategoryKind>().notNull(),
    previousCategoryId: uuid('previous_category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    correctedCategoryId: uuid('corrected_category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    previousSource: varchar('previous_source', { length: 24 }).$type<CategorizationSource>(),
    previousConfidence: numeric('previous_confidence', { precision: 4, scale: 3 }),
    feedbackAction: varchar('feedback_action', { length: 24 })
      .$type<FeedbackAction>()
      .notNull(),
    embeddingModel: varchar('embedding_model', { length: 64 })
      .notNull()
      .default('text-embedding-3-small'),
    embedding: vector('embedding', { dimensions: 1536 }),
    suggestedRuleId: uuid('suggested_rule_id').references(() => categorizationRules.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_ai_feedback_user_merchant').on(
      table.userId,
      table.merchantName,
      table.createdAt,
    ),
    check('chk_ai_feedback_amount_positive', sql`${table.amountCents} > 0`),
    check(
      'chk_ai_feedback_transaction_type',
      sql`${table.transactionType} IN ('expense', 'income')`,
    ),
    check(
      'chk_ai_feedback_action',
      sql`${table.feedbackAction} IN ('corrected', 'confirmed', 'rule_created')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 10. idempotency_keys (REST API Idempotency-Key response replay & conflict check)
// ---------------------------------------------------------------------------
export type IdempotencyKeyStatus = 'in_progress' | 'completed';

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    key: varchar('key', { length: 128 }).notNull(),
    method: varchar('method', { length: 10 }).notNull(),
    path: varchar('path', { length: 255 }).notNull(),
    requestHash: char('request_hash', { length: 64 }).notNull(), // SHA-256 hex of request body
    status: text('status').$type<IdempotencyKeyStatus>().notNull().default('completed'),
    statusCode: smallint('status_code'),
    responseBody: jsonb('response_body'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_idempotency_keys_user_key_method_path').on(
      table.userId,
      table.key,
      table.method,
      table.path,
    ),
    index('idx_idempotency_keys_expires_at').on(table.expiresAt),
    check('chk_idempotency_keys_status', sql`${table.status} IN ('in_progress', 'completed')`),
  ],
);

// ---------------------------------------------------------------------------
// 11. import_jobs (Phase 2 — async receipts OCR & CSV/OFX/PDF imports)
// ---------------------------------------------------------------------------
export const importJobs = pgTable(
  'import_jobs',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    jobType: varchar('job_type', { length: 16 }).$type<ImportJobType>().notNull(),
    status: varchar('status', { length: 24 })
      .$type<ImportJobStatus>()
      .notNull()
      .default('pending'),
    fileKey: text('file_key'),
    fileMime: varchar('file_mime', { length: 128 }),
    originalFilename: varchar('original_filename', { length: 255 }),
    extractedDrafts: jsonb('extracted_drafts')
      .$type<TransactionDraft[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_import_jobs_user_status_created').on(table.userId, table.status, table.createdAt),
    check('chk_import_jobs_job_type', sql`${table.jobType} IN ('receipt', 'csv', 'ofx', 'pdf')`),
    check(
      'chk_import_jobs_status',
      sql`${table.status} IN ('pending', 'processing', 'ready_for_review', 'confirmed', 'failed')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 12. ai_conversations & ai_messages (Phase 2 — Financial Copilot)
// ---------------------------------------------------------------------------
export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 160 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_ai_conversations_user_updated')
      .on(table.userId, table.updatedAt)
      .where(sql`${table.deletedAt} IS NULL`),
  ],
);

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: uuid('id').primaryKey(), // UUIDv7
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => aiConversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: varchar('role', { length: 16 }).$type<AiMessageRole>().notNull(),
    content: text('content').notNull(),
    toolCalls: jsonb('tool_calls').$type<Record<string, unknown>[] | null>(),
    citations: jsonb('citations')
      .$type<CopilotCitation[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    model: varchar('model', { length: 64 }),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_ai_messages_user_conv_created').on(
      table.userId,
      table.conversationId,
      table.createdAt,
    ),
    check('chk_ai_messages_role', sql`${table.role} IN ('user', 'assistant', 'tool')`),
  ],
);

// ---------------------------------------------------------------------------
// Exported Schema Map & Inferred Entity Types
// ---------------------------------------------------------------------------
export const schema = {
  users,
  refreshTokens,
  accounts,
  categories,
  categorizationRules,
  transactions,
  tags,
  transactionTags,
  budgets,
  aiFeedbackEvents,
  idempotencyKeys,
  importJobs,
  aiConversations,
  aiMessages,
};

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export type RefreshToken = typeof refreshTokens.$inferSelect;
export type NewRefreshToken = typeof refreshTokens.$inferInsert;

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;

export type Category = typeof categories.$inferSelect;
export type NewCategory = typeof categories.$inferInsert;

export type CategorizationRule = typeof categorizationRules.$inferSelect;
export type NewCategorizationRule = typeof categorizationRules.$inferInsert;

export type Transaction = typeof transactions.$inferSelect;
export type NewTransaction = typeof transactions.$inferInsert;

export type Tag = typeof tags.$inferSelect;
export type NewTag = typeof tags.$inferInsert;

export type TransactionTag = typeof transactionTags.$inferSelect;
export type NewTransactionTag = typeof transactionTags.$inferInsert;

export type Budget = typeof budgets.$inferSelect;
export type NewBudget = typeof budgets.$inferInsert;

export type AiFeedbackEvent = typeof aiFeedbackEvents.$inferSelect;
export type NewAiFeedbackEvent = typeof aiFeedbackEvents.$inferInsert;

export type IdempotencyKey = typeof idempotencyKeys.$inferSelect;
export type NewIdempotencyKey = typeof idempotencyKeys.$inferInsert;

export type ImportJob = typeof importJobs.$inferSelect;
export type NewImportJob = typeof importJobs.$inferInsert;

export type AiConversation = typeof aiConversations.$inferSelect;
export type NewAiConversation = typeof aiConversations.$inferInsert;

export type AiMessage = typeof aiMessages.$inferSelect;
export type NewAiMessage = typeof aiMessages.$inferInsert;
