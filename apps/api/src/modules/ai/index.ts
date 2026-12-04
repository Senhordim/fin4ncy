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
  DEFAULT_LLM_PROVIDER,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_LLM_MODEL,
  resolveLlmConfig,
  categorizeWithHeuristic,
  categorizeWithLlm,
  type ResolvedLlmConfig,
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
export {
  AiCircuitBreaker,
  UserAiRateLimiter,
  aiCircuitBreaker,
  aiRateLimiter,
  type AiModelTier,
} from './circuit-breaker.js';
export {
  parseTransactionText,
  transcribeAudio,
  type ParseTransactionTextInput,
  type TranscribeAudioInput,
  type TranscribeAudioResult,
} from './multimodal-parser.js';
export {
  parseNfceQrCode,
  extractReceiptDraft,
  type ExtractReceiptDraftInput,
} from './receipt-ocr.js';
export {
  COPILOT_TOOL_DEFINITIONS,
  executeCopilotTool,
  toolGetSpendingByCategory,
  toolCompareMonths,
  toolSearchTransactions,
  toolGetBudgetStatus,
  toolGetAccountBalances,
  toolGetRecurringCommitments,
  toolForecastCashflow,
  type CopilotToolName,
  type CopilotToolExecutionResult,
  type OpenAiToolDefinition,
} from './copilot-tools.js';
export {
  streamCopilotReply,
  type CopilotHistoryMessage,
  type StreamCopilotInput,
  type StreamCopilotResult,
} from './copilot.js';
