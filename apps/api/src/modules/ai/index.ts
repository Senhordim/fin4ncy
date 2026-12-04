export { redactPii } from './pii.js';
export {
  matchDeterministicRule,
  type DeterministicRule,
  type RuleMatchInput,
} from './rules-engine.js';
export {
  EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
  SEMANTIC_DIRECT_HIT_THRESHOLD,
  SEMANTIC_FEW_SHOT_THRESHOLD,
  buildEmbeddingText,
  generateDeterministicEmbedding,
  generateEmbedding,
  evaluateSemanticNeighbors,
  searchSemanticMemory,
  formatPgVector,
  type EmbeddingTextInput,
  type SemanticNeighbor,
  type SemanticMemoryHit,
  type SemanticSearchResult,
} from './semantic-memory.js';
export {
  categorizeWithHeuristic,
  categorizeWithLlm,
  type UserCategoryOption,
  type LlmCategorizeInput,
  type LlmCategorizeOutput,
} from './llm-categorizer.js';
export {
  MIN_LLM_ACCEPT_CONFIDENCE,
  SUGGESTED_RULE_MIN_OCCURRENCES,
  SUGGESTED_RULE_LOOKBACK_DAYS,
  categorizeTransaction,
  recordCategorizationFeedback,
  buildSuggestedRuleFromPattern,
  type CategorizeInput,
  type CategorizationResult,
  type FeedbackInput,
  type FeedbackResult,
  type SuggestedRule,
} from './categorization-pipeline.js';
