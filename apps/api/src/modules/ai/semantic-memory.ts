import { normalizeDescription, type CategoryKind } from '@fin4ncy/shared';
import { sql, type DbExecutor } from '@fin4ncy/db';
import { aiCircuitBreaker } from './circuit-breaker.js';
import { redactPii } from './pii.js';

export const EMBEDDING_DIMENSIONS = 1536;
export const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';

export const SEMANTIC_DIRECT_HIT_THRESHOLD = 0.88;
export const SEMANTIC_FEW_SHOT_THRESHOLD = 0.72;
export const SEMANTIC_CONSENSUS_RATIO = 0.8;

export interface EmbeddingTextInput {
  description: string;
  merchantName?: string | null;
  amountCents?: number;
  type?: CategoryKind;
}

export interface SemanticNeighbor {
  feedbackEventId: string;
  categoryId: string;
  normalizedDescription: string;
  merchantName: string | null;
  similarity: number;
}

export interface SemanticMemoryHit {
  categoryId: string;
  confidenceScore: number;
  rationale: string;
}

export interface SemanticSearchResult {
  hit: SemanticMemoryHit | null;
  fewShotExamples: SemanticNeighbor[];
}

export function getAmountBucket(amountCents: number): string {
  if (amountCents < 2000) return 'micro';
  if (amountCents < 10000) return 'low';
  if (amountCents < 50000) return 'mid';
  return 'high';
}

export function buildEmbeddingText(input: EmbeddingTextInput): string {
  const merchant = input.merchantName ? normalizeDescription(redactPii(input.merchantName)) : '';
  const desc = normalizeDescription(redactPii(input.description));
  return `merchant:${merchant} | desc:${desc}`;
}

/**
 * Deterministic unit-normalized vector for AI_MOCK_MODE or local/offline tests.
 * Uses hashed word tokens and bigrams so similar descriptions yield high cosine similarity.
 */
export function generateDeterministicEmbedding(
  text: string,
  dimensions: number = EMBEDDING_DIMENSIONS,
): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const normalized = normalizeDescription(redactPii(text));
  const tokens = normalized.split(' ').filter((t) => t.length > 0);

  const features: string[] = [...tokens];
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = tokens[i];
    const b = tokens[i + 1];
    if (a && b) {
      features.push(`${a}_${b}`);
    }
  }

  for (const feature of features) {
    let hash = 2166136261;
    for (let i = 0; i < feature.length; i++) {
      hash ^= feature.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const idx = Math.abs(hash) % dimensions;
    const sign = (hash & 1) === 0 ? 1 : -1;
    vector[idx] = (vector[idx] ?? 0) + sign;
  }

  let normSq = 0;
  for (let i = 0; i < dimensions; i++) {
    const val = vector[i] ?? 0;
    normSq += val * val;
  }

  if (normSq === 0) {
    vector[0] = 1;
    return vector;
  }

  const invNorm = 1 / Math.sqrt(normSq);
  for (let i = 0; i < dimensions; i++) {
    vector[i] = Number(((vector[i] ?? 0) * invNorm).toFixed(6));
  }

  return vector;
}

function isMockMode(): boolean {
  const mockFlag = process.env.AI_MOCK_MODE?.trim().toLowerCase();
  if (mockFlag === 'true') return true;
  if (mockFlag === 'false') return false;
  return process.env.NODE_ENV === 'test';
}

/**
 * Generates an embedding vector (1536 dims) using an OpenAI-compatible endpoint,
 * or deterministic local embedding ONLY when explicit AI_MOCK_MODE=true (or test default).
 * Outside mock mode, throws on missing API key, open circuit breaker, or provider failure
 * so BullMQ retries instead of mixing incompatible vector spaces.
 */
export async function generateEmbedding(text: string): Promise<{
  embedding: number[];
  model: string;
}> {
  const safeText = redactPii(text);
  const model = process.env.OPENAI_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL;

  if (isMockMode()) {
    return {
      embedding: generateDeterministicEmbedding(safeText, EMBEDDING_DIMENSIONS),
      model: 'mock-deterministic-1536',
    };
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is required to generate embeddings outside AI_MOCK_MODE.');
  }

  if (!aiCircuitBreaker.canExecute('embeddings')) {
    throw new Error('Embeddings circuit breaker is open.');
  }

  const baseUrl = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');

  try {
    const response = await fetch(`${baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        input: safeText,
        dimensions: EMBEDDING_DIMENSIONS,
      }),
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      aiCircuitBreaker.recordFailure('embeddings');
      throw new Error(`Embedding provider failed with HTTP ${response.status}.`);
    }

    const payload = (await response.json()) as {
      data?: Array<{ embedding?: number[] }>;
    };
    const vector = payload.data?.[0]?.embedding;

    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      aiCircuitBreaker.recordFailure('embeddings');
      throw new Error('Embedding provider returned an invalid vector payload.');
    }

    aiCircuitBreaker.recordSuccess('embeddings');
    return { embedding: vector, model };
  } catch (err) {
    if (
      !(err instanceof Error) ||
      (!err.message.startsWith('Embedding provider failed with HTTP') &&
        !err.message.startsWith('Embedding provider returned an invalid vector'))
    ) {
      aiCircuitBreaker.recordFailure('embeddings');
    }
    throw err;
  }
}

export function formatPgVector(vector: readonly number[]): string {
  return `[${vector.join(',')}]`;
}

/**
 * Evaluates top-k semantic neighbors to decide between a direct Layer 2 hit
 * (>= 0.88 with >= 80% consensus) and few-shot context (0.72..0.87) for Layer 3.
 */
export function evaluateSemanticNeighbors(
  neighbors: readonly SemanticNeighbor[],
): SemanticSearchResult {
  const highMatches = neighbors.filter((n) => n.similarity >= SEMANTIC_DIRECT_HIT_THRESHOLD);

  if (highMatches.length > 0) {
    const counts = new Map<string, { count: number; maxSim: number }>();
    for (const match of highMatches) {
      const current = counts.get(match.categoryId);
      if (current) {
        current.count += 1;
        current.maxSim = Math.max(current.maxSim, match.similarity);
      } else {
        counts.set(match.categoryId, { count: 1, maxSim: match.similarity });
      }
    }

    let bestCategoryId: string | null = null;
    let bestCount = 0;
    let bestSim = 0;

    for (const [catId, stats] of counts.entries()) {
      if (stats.count > bestCount || (stats.count === bestCount && stats.maxSim > bestSim)) {
        bestCategoryId = catId;
        bestCount = stats.count;
        bestSim = stats.maxSim;
      }
    }

    const consensusRatio = bestCount / highMatches.length;
    if (bestCategoryId && consensusRatio >= SEMANTIC_CONSENSUS_RATIO) {
      const confidenceScore = Math.min(0.97, Number(bestSim.toFixed(3)));
      return {
        hit: {
          categoryId: bestCategoryId,
          confidenceScore,
          rationale: `Classificado pela memória semântica com base em ${bestCount} transação(ões) anterior(es) semelhante(s).`,
        },
        fewShotExamples: [],
      };
    }
  }

  const fewShotExamples = neighbors
    .filter((n) => n.similarity >= SEMANTIC_FEW_SHOT_THRESHOLD)
    .slice(0, 3);

  return {
    hit: null,
    fewShotExamples,
  };
}

interface RawNeighborRow {
  id: string;
  corrected_category_id: string;
  normalized_description: string;
  merchant_name: string | null;
  cosine_distance: number | string;
}

/**
 * Layer 2 semantic memory lookup via pgvector (`<=>` cosine distance)
 * strictly scoped to `user_id` and `transaction_type`.
 */
export async function searchSemanticMemory(
  db: DbExecutor,
  input: EmbeddingTextInput & {
    userId: string;
    type: CategoryKind;
    runDb?: <T>(fn: (tx: DbExecutor) => Promise<T>) => Promise<T>;
  },
): Promise<SemanticSearchResult> {
  const embeddingText = buildEmbeddingText(input);

  // External network call MUST execute outside any DB transaction / runDb
  let embedding: number[];
  let model: string;
  try {
    const generated = await generateEmbedding(embeddingText);
    embedding = generated.embedding;
    model = generated.model;
  } catch {
    return { hit: null, fewShotExamples: [] };
  }

  const vectorLiteral = formatPgVector(embedding);
  const queryDb = (tx: DbExecutor) =>
    tx.execute(sql`
      SELECT
        id,
        corrected_category_id,
        normalized_description,
        merchant_name,
        (embedding <=> ${vectorLiteral}::vector) AS cosine_distance
      FROM ai_feedback_events
      WHERE user_id = ${input.userId}::uuid
        AND transaction_type = ${input.type}
        AND embedding_model = ${model}
        AND embedding IS NOT NULL
      ORDER BY embedding <=> ${vectorLiteral}::vector ASC
      LIMIT 5
    `);

  try {
    const rows = (await (input.runDb ? input.runDb(queryDb) : queryDb(db))) as unknown as RawNeighborRow[];

    const list = Array.isArray(rows) ? rows : [];
    const neighbors: SemanticNeighbor[] = list.map((row) => {
      const dist = Number(row.cosine_distance);
      const similarity = Number.isFinite(dist) ? Math.max(0, Math.min(1, 1 - dist)) : 0;
      return {
        feedbackEventId: row.id,
        categoryId: row.corrected_category_id,
        normalizedDescription: row.normalized_description,
        merchantName: row.merchant_name,
        similarity,
      };
    });

    return evaluateSemanticNeighbors(neighbors);
  } catch {
    return { hit: null, fewShotExamples: [] };
  }
}
