import {
  DEFAULT_AI_CONFIDENCE_THRESHOLD,
  generateUuidV7,
  normalizeDescription,
  type CategoryKind,
  type TransactionType,
} from '@fin4ncy/shared';
import {
  aiFeedbackEvents,
  and,
  asc,
  categories,
  categorizationRules,
  eq,
  gte,
  isNull,
  sql,
  transactions,
  type DbExecutor,
} from '@fin4ncy/db';
import { categorizeWithLlm, type UserCategoryOption } from './llm-categorizer.js';
import { matchDeterministicRule } from './rules-engine.js';
import { searchSemanticMemory } from './semantic-memory.js';

export const MIN_LLM_ACCEPT_CONFIDENCE = 0.6;
export const SUGGESTED_RULE_MIN_OCCURRENCES = 2;
export const SUGGESTED_RULE_LOOKBACK_DAYS = 90;

export interface CategorizeInput {
  userId: string;
  description: string;
  merchantName?: string | null;
  amountCents: number;
  type: TransactionType;
  confidenceThreshold?: number;
  accountId?: string | null;
  runDb?: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
}

export interface CategorizationResult {
  categoryId: string | null;
  confidenceScore: number;
  categorizationSource: 'rule' | 'ai_semantic' | 'ai_llm' | 'uncategorized';
  needsReview: boolean;
  rationale?: string;
  matchedRuleId?: string | null;
}

export interface FeedbackInput {
  userId: string;
  transactionId: string;
  description: string;
  merchantName?: string | null;
  previousCategoryId: string | null;
  correctedCategoryId: string;
  action?: 'recategorized' | 'confirmed';
}

export interface SuggestedRule {
  name: string;
  matchField: 'description' | 'merchant_name';
  matchOperator: 'contains' | 'equals';
  matchValue: string;
  categoryId: string;
  occurrences: number;
}

export interface FeedbackResult {
  feedbackId: string;
  suggestedRule: SuggestedRule | null;
}

/**
 * Executes the 3-layer hybrid categorization pipeline:
 *  - Layer 1: Deterministic user rules (`categorization_rules`)
 *  - Layer 2: Per-user semantic memory (`ai_feedback_events` + `pgvector`)
 *  - Layer 3: LLM with strict JSON Schema Structured Outputs (or mock/heuristic fallback)
 */
export async function categorizeTransaction(
  db: DbExecutor,
  input: CategorizeInput,
): Promise<CategorizationResult> {
  if (input.type === 'transfer') {
    return {
      categoryId: null,
      confidenceScore: 1,
      categorizationSource: 'uncategorized',
      needsReview: false,
      rationale: 'Transferências entre contas não recebem categoria.',
      matchedRuleId: null,
    };
  }

  const threshold = input.confidenceThreshold ?? DEFAULT_AI_CONFIDENCE_THRESHOLD;
  const kind: CategoryKind = input.type;
  const execDb = <T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> =>
    input.runDb ? input.runDb(fn) : fn(db);

  // Layer 1: Deterministic rules (short RLS transaction)
  const userRules = await execDb((tx) =>
    tx
      .select()
      .from(categorizationRules)
      .where(
        and(
          eq(categorizationRules.userId, input.userId),
          eq(categorizationRules.isActive, true),
          isNull(categorizationRules.deletedAt),
        ),
      )
      .orderBy(asc(categorizationRules.priority)),
  );

  const matchedRule = matchDeterministicRule(userRules, {
    description: input.description,
    merchantName: input.merchantName,
    amountCents: input.amountCents,
    type: input.type,
    accountId: input.accountId,
  });

  if (matchedRule) {
    // Best-effort rule hit counter update (never blocks categorization)
    try {
      await execDb((tx) =>
        tx
          .update(categorizationRules)
          .set({
            hitCount: sql`${categorizationRules.hitCount} + 1`,
            lastMatchedAt: new Date(),
          })
          .where(eq(categorizationRules.id, matchedRule.id)),
      );
    } catch {
      // Ignore counter update failure in read-only or mocked contexts
    }

    return {
      categoryId: matchedRule.categoryId,
      confidenceScore: 1,
      categorizationSource: 'rule',
      needsReview: false,
      rationale: `Regra "${matchedRule.name}" aplicada automaticamente.`,
      matchedRuleId: matchedRule.id,
    };
  }

  // Layer 2: Semantic memory (embedding outside tx, pgvector lookup inside short RLS tx)
  const semantic = await searchSemanticMemory(db, {
    userId: input.userId,
    description: input.description,
    merchantName: input.merchantName,
    amountCents: input.amountCents,
    type: kind,
    runDb: input.runDb,
  });

  if (semantic.hit) {
    return {
      categoryId: semantic.hit.categoryId,
      confidenceScore: semantic.hit.confidenceScore,
      categorizationSource: 'ai_semantic',
      needsReview: semantic.hit.confidenceScore < threshold,
      rationale: semantic.hit.rationale,
      matchedRuleId: null,
    };
  }

  // Layer 3: Read active user categories in short RLS tx, then call LLM outside tx
  const userCategories: UserCategoryOption[] = await execDb((tx) =>
    tx
      .select({
        id: categories.id,
        name: categories.name,
        slug: categories.slug,
        systemKey: categories.systemKey,
        parentId: categories.parentId,
        level: categories.level,
        kind: categories.kind,
      })
      .from(categories)
      .where(
        and(
          eq(categories.userId, input.userId),
          eq(categories.kind, kind),
          eq(categories.isArchived, false),
          isNull(categories.deletedAt),
        ),
      ),
  );

  const llmResult = await categorizeWithLlm({
    description: input.description,
    merchantName: input.merchantName,
    amountCents: input.amountCents,
    type: kind,
    categories: userCategories,
    fewShotExamples: semantic.fewShotExamples,
  });

  if (!llmResult.categoryId || llmResult.confidenceScore < MIN_LLM_ACCEPT_CONFIDENCE) {
    return {
      categoryId: null,
      confidenceScore: llmResult.confidenceScore,
      categorizationSource: 'uncategorized',
      needsReview: true,
      rationale: llmResult.rationale,
      matchedRuleId: null,
    };
  }

  return {
    categoryId: llmResult.categoryId,
    confidenceScore: llmResult.confidenceScore,
    categorizationSource: 'ai_llm',
    needsReview: llmResult.confidenceScore < threshold,
    rationale: llmResult.rationale,
    matchedRuleId: null,
  };
}

/**
 * Pure helper to determine whether a repeated correction pattern qualifies
 * for a 1-tap deterministic rule suggestion.
 */
export function buildSuggestedRuleFromPattern(params: {
  description: string;
  merchantName?: string | null;
  categoryId: string;
  occurrences: number;
  existingActiveRules: ReadonlyArray<{
    categoryId: string;
    matchField: string;
    matchValue: string;
    isActive: boolean;
    deletedAt?: Date | null;
  }>;
}): SuggestedRule | null {
  if (params.occurrences < SUGGESTED_RULE_MIN_OCCURRENCES) {
    return null;
  }

  const trimmedMerchant = params.merchantName?.trim() ?? '';
  const hasMerchant = trimmedMerchant.length >= 2;
  const matchField: 'description' | 'merchant_name' = hasMerchant
    ? 'merchant_name'
    : 'description';
  const matchValue = hasMerchant ? trimmedMerchant : params.description.trim();
  const normalizedPattern = normalizeDescription(matchValue);

  if (normalizedPattern.length < 2) {
    return null;
  }

  const alreadyCovered = params.existingActiveRules.some((rule) => {
    if (!rule.isActive || rule.deletedAt) return false;
    if (rule.categoryId !== params.categoryId) return false;
    const ruleNorm = normalizeDescription(rule.matchValue);
    if (!ruleNorm) return false;
    return (
      (rule.matchField === matchField || rule.matchField === 'any') &&
      (ruleNorm === normalizedPattern || normalizedPattern.includes(ruleNorm))
    );
  });

  if (alreadyCovered) {
    return null;
  }

  const matchOperator: 'contains' | 'equals' = hasMerchant ? 'equals' : 'contains';

  return {
    name: `Regra automática: ${matchValue.slice(0, 60)}`,
    matchField,
    matchOperator,
    matchValue,
    categoryId: params.categoryId,
    occurrences: params.occurrences,
  };
}

/**
 * Records an immutable categorization feedback event in `ai_feedback_events`
 * and checks whether >= 2 recent corrections for the same normalized merchant/description
 * + category warrant suggesting a deterministic Layer 1 rule.
 */
export async function recordCategorizationFeedback(
  db: DbExecutor,
  input: FeedbackInput,
): Promise<FeedbackResult> {
  const feedbackId = generateUuidV7();
  const normalizedDesc = normalizeDescription(input.description) || input.description.toLowerCase();
  const trimmedMerchant = input.merchantName?.trim() || null;

  // Fetch transaction metadata for audit integrity (safe fallback if not found)
  let amountCents = 1;
  let transactionType: CategoryKind = 'expense';
  let previousSource: 'user' | 'rule' | 'ai_semantic' | 'ai_llm' | 'uncategorized' | null = null;
  let previousConfidence: string | null = null;

  try {
    const [txRow] = await db
      .select({
        amountCents: transactions.amountCents,
        type: transactions.type,
        categorizationSource: transactions.categorizationSource,
        confidenceScore: transactions.confidenceScore,
      })
      .from(transactions)
      .where(and(eq(transactions.id, input.transactionId), eq(transactions.userId, input.userId)))
      .limit(1);

    if (txRow) {
      amountCents = txRow.amountCents > 0 ? txRow.amountCents : 1;
      transactionType = txRow.type === 'income' ? 'income' : 'expense';
      previousSource = txRow.categorizationSource;
      previousConfidence = txRow.confidenceScore;
    }
  } catch {
    // Allow isolated/mocked DB execution
  }

  const feedbackAction = input.action === 'confirmed' ? 'confirmed' : 'corrected';

  await db.insert(aiFeedbackEvents).values({
    id: feedbackId,
    userId: input.userId,
    transactionId: input.transactionId,
    normalizedDescription: normalizedDesc.slice(0, 255),
    merchantName: trimmedMerchant ? trimmedMerchant.slice(0, 160) : null,
    amountCents,
    transactionType,
    previousCategoryId: input.previousCategoryId,
    correctedCategoryId: input.correctedCategoryId,
    previousSource,
    previousConfidence,
    feedbackAction,
  });

  if (feedbackAction === 'confirmed') {
    return { feedbackId, suggestedRule: null };
  }

  const lookbackDate = new Date(
    Date.now() - SUGGESTED_RULE_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  );

  const recentEvents = await db
    .select({
      id: aiFeedbackEvents.id,
      normalizedDescription: aiFeedbackEvents.normalizedDescription,
      merchantName: aiFeedbackEvents.merchantName,
    })
    .from(aiFeedbackEvents)
    .where(
      and(
        eq(aiFeedbackEvents.userId, input.userId),
        eq(aiFeedbackEvents.correctedCategoryId, input.correctedCategoryId),
        eq(aiFeedbackEvents.feedbackAction, 'corrected'),
        gte(aiFeedbackEvents.createdAt, lookbackDate),
      ),
    );

  const targetMerchantNorm = trimmedMerchant ? normalizeDescription(trimmedMerchant) : '';
  const occurrences = recentEvents.filter((ev) => {
    if (targetMerchantNorm) {
      return ev.merchantName ? normalizeDescription(ev.merchantName) === targetMerchantNorm : false;
    }
    return ev.normalizedDescription === normalizedDesc;
  }).length;

  const existingRules = await db
    .select({
      categoryId: categorizationRules.categoryId,
      matchField: categorizationRules.matchField,
      matchValue: categorizationRules.matchValue,
      isActive: categorizationRules.isActive,
      deletedAt: categorizationRules.deletedAt,
    })
    .from(categorizationRules)
    .where(
      and(
        eq(categorizationRules.userId, input.userId),
        eq(categorizationRules.isActive, true),
        isNull(categorizationRules.deletedAt),
      ),
    );

  const suggestedRule = buildSuggestedRuleFromPattern({
    description: input.description,
    merchantName: trimmedMerchant,
    categoryId: input.correctedCategoryId,
    occurrences,
    existingActiveRules: existingRules,
  });

  return {
    feedbackId,
    suggestedRule,
  };
}
