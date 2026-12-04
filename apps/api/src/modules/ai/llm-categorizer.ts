import { normalizeDescription, type CategoryKind } from '@fin4ncy/shared';
import { z } from 'zod';
import { aiCircuitBreaker } from './circuit-breaker.js';
import { redactPii } from './pii.js';
import type { SemanticNeighbor } from './semantic-memory.js';

export interface UserCategoryOption {
  id: string;
  name: string;
  slug: string;
  systemKey?: string | null;
  parentId?: string | null;
  level: number;
  kind: CategoryKind;
}

export interface LlmCategorizeInput {
  description: string;
  merchantName?: string | null;
  amountCents: number;
  type: CategoryKind;
  categories: readonly UserCategoryOption[];
  fewShotExamples?: readonly SemanticNeighbor[];
}

export interface LlmCategorizeOutput {
  categoryId: string | null;
  confidenceScore: number;
  rationale: string;
}

const llmResponseSchema = z.object({
  category_id: z.string().nullable(),
  confidence_score: z.number().min(0).max(1),
  rationale: z.string().max(240),
});

interface HeuristicRule {
  keywords: readonly string[];
  systemKeys: readonly string[];
  slugFragments: readonly string[];
  confidence: number;
  rationale: string;
}

const EXPENSE_HEURISTICS: readonly HeuristicRule[] = [
  {
    keywords: ['ifood', 'rappi', 'ubereats', 'delivery', 'ze delivery'],
    systemKeys: ['food_delivery', 'food'],
    slugFragments: ['delivery', 'restaurante', 'alimentacao'],
    confidence: 0.92,
    rationale: 'Identificado como pedido de delivery de alimentação.',
  },
  {
    keywords: ['restaurante', 'lanchonete', 'padaria', 'cafe', 'cafeteria', 'pizzaria', 'burger', 'mcdonalds', 'bk ', 'starbucks'],
    systemKeys: ['food_restaurants', 'food_coffee', 'food'],
    slugFragments: ['restaurante', 'cafe', 'alimentacao'],
    confidence: 0.88,
    rationale: 'Identificado como refeição em restaurante ou cafeteria.',
  },
  {
    keywords: ['supermercado', 'mercado', 'carrefour', 'assai', 'atacadao', 'pao de acucar', 'extra ', 'hortifruti', 'sacolao'],
    systemKeys: ['food_groceries', 'food'],
    slugFragments: ['supermercado', 'mercado', 'alimentacao'],
    confidence: 0.91,
    rationale: 'Identificado como compra de supermercado.',
  },
  {
    keywords: ['farmacia', 'drogaria', 'drogasil', 'droga raia', 'pague menos', 'panvel', 'ultrafarma'],
    systemKeys: ['health_pharmacy', 'health'],
    slugFragments: ['farmacia', 'saude'],
    confidence: 0.92,
    rationale: 'Estabelecimento identificado como farmácia/drogaria.',
  },
  {
    keywords: ['uber', '99pop', '99app', 'cabify', 'taxi'],
    systemKeys: ['transport_rideshare', 'transport'],
    slugFragments: ['aplicativo', 'uber', 'transporte'],
    confidence: 0.91,
    rationale: 'Identificado como transporte por aplicativo.',
  },
  {
    keywords: ['posto', 'shell', 'ipiranga', 'br mania', 'combustivel', 'gasolina', 'etanol'],
    systemKeys: ['transport_fuel', 'transport'],
    slugFragments: ['combustivel', 'transporte'],
    confidence: 0.9,
    rationale: 'Identificado como abastecimento de combustível.',
  },
  {
    keywords: ['netflix', 'spotify', 'disney', 'hbo', 'max ', 'amazon prime', 'youtube', 'icloud', 'chatgpt', 'openai'],
    systemKeys: ['subscriptions_streaming', 'subscriptions', 'leisure'],
    slugFragments: ['streaming', 'assinatura', 'lazer'],
    confidence: 0.92,
    rationale: 'Identificado como assinatura digital ou serviço de streaming.',
  },
  {
    keywords: ['aluguel', 'condominio', 'iptu'],
    systemKeys: ['housing_rent', 'housing'],
    slugFragments: ['aluguel', 'condominio', 'moradia'],
    confidence: 0.9,
    rationale: 'Identificado como despesa fixa de moradia.',
  },
  {
    keywords: ['enel', 'cpfl', 'cemig', 'light', 'sabesp', 'sanepar', 'vivo', 'claro', 'tim', 'internet', 'energia', 'agua'],
    systemKeys: ['housing_utilities', 'housing'],
    slugFragments: ['conta', 'energia', 'internet', 'moradia'],
    confidence: 0.87,
    rationale: 'Identificado como conta de consumo ou telecomunicações.',
  },
  {
    keywords: ['academia', 'smartfit', 'smart fit', 'wellhub', 'gympass', 'crossfit'],
    systemKeys: ['health_fitness', 'health'],
    slugFragments: ['academia', 'saude'],
    confidence: 0.89,
    rationale: 'Identificado como academia ou atividade física.',
  },
];

const INCOME_HEURISTICS: readonly HeuristicRule[] = [
  {
    keywords: ['salario', 'folha', 'holerite', 'pro labore', 'remuneracao'],
    systemKeys: ['income_salary', 'salary'],
    slugFragments: ['salario', 'remuneracao'],
    confidence: 0.93,
    rationale: 'Identificado como recebimento de salário.',
  },
  {
    keywords: ['freelance', 'freela', 'consultoria', 'honorarios', 'nota fiscal', 'nfse'],
    systemKeys: ['income_freelance', 'freelance'],
    slugFragments: ['freelance', 'servico', 'extra'],
    confidence: 0.88,
    rationale: 'Identificado como receita de trabalho autônomo ou consultoria.',
  },
  {
    keywords: ['dividendo', 'jcp', 'rendimento', 'cdi', 'tesouro', 'fii'],
    systemKeys: ['income_investments', 'investments'],
    slugFragments: ['investimento', 'rendimento', 'dividendo'],
    confidence: 0.9,
    rationale: 'Identificado como rendimento de investimentos.',
  },
];

function findBestCategoryMatch(
  categories: readonly UserCategoryOption[],
  heuristic: HeuristicRule,
): UserCategoryOption | null {
  for (const key of heuristic.systemKeys) {
    const exact = categories.find((c) => c.systemKey === key);
    if (exact) return exact;
  }

  // Prefer level 2 (subcategory) over level 1 when matching slug/name
  const sorted = [...categories].sort((a, b) => b.level - a.level);
  for (const fragment of heuristic.slugFragments) {
    const match = sorted.find(
      (c) =>
        c.slug.toLowerCase().includes(fragment) ||
        normalizeDescription(c.name).includes(fragment),
    );
    if (match) return match;
  }

  return null;
}

/**
 * Deterministic mock/fallback categorizer that strictly selects from the user's
 * valid category list and never throws or invents IDs.
 */
export function categorizeWithHeuristic(input: LlmCategorizeInput): LlmCategorizeOutput {
  if (input.categories.length === 0) {
    return {
      categoryId: null,
      confidenceScore: 0,
      rationale: 'Usuário não possui categorias ativas para este tipo de transação.',
    };
  }

  const combined = normalizeDescription(
    redactPii(`${input.merchantName ?? ''} ${input.description}`),
  );
  const heuristics = input.type === 'income' ? INCOME_HEURISTICS : EXPENSE_HEURISTICS;

  for (const heuristic of heuristics) {
    const hit = heuristic.keywords.some((kw) => combined.includes(kw));
    if (hit) {
      const category = findBestCategoryMatch(input.categories, heuristic);
      if (category) {
        return {
          categoryId: category.id,
          confidenceScore: heuristic.confidence,
          rationale: heuristic.rationale,
        };
      }
    }
  }

  // Fallback: direct token match against user's own category names
  const sorted = [...input.categories].sort((a, b) => b.level - a.level);
  for (const category of sorted) {
    const normName = normalizeDescription(category.name);
    if (normName.length >= 4 && combined.includes(normName)) {
      return {
        categoryId: category.id,
        confidenceScore: 0.78,
        rationale: `Descrição contém referência direta à categoria "${category.name}".`,
      };
    }
  }

  return {
    categoryId: null,
    confidenceScore: 0.35,
    rationale: 'Não foi possível identificar a categoria com confiança suficiente.',
  };
}

export const DEFAULT_LLM_PROVIDER = 'deepseek';
export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_LLM_MODEL = 'DeepSeek-V4.1-Flash-1017';

export interface ResolvedLlmConfig {
  provider: 'deepseek' | 'openai';
  baseUrl: string;
  apiKey: string | null;
  model: string;
  isMock: boolean;
}

/**
 * Resolves the active LLM provider configuration.
 * Defaults to DeepSeek (`DeepSeek-V4.1-Flash-1017` at `https://api.deepseek.com/v1`),
 * supports optional OpenAI configuration, and falls back to mock/heuristic mode when
 * `AI_MOCK_MODE=true` or no API key is present.
 */
export function resolveLlmConfig(
  env: Record<string, string | undefined> = process.env,
): ResolvedLlmConfig {
  const explicitProvider = env.AI_PROVIDER?.trim().toLowerCase();
  const deepseekKey = env.DEEPSEEK_API_KEY?.trim() || null;
  const openaiKey = env.OPENAI_API_KEY?.trim() || null;

  const useOpenAi =
    explicitProvider === 'openai' || (!explicitProvider && !deepseekKey && Boolean(openaiKey));

  const provider: 'deepseek' | 'openai' = useOpenAi ? 'openai' : DEFAULT_LLM_PROVIDER;
  const apiKey = provider === 'openai' ? openaiKey : deepseekKey;
  const baseUrl = (
    provider === 'openai'
      ? (env.OPENAI_BASE_URL?.trim() || DEFAULT_OPENAI_BASE_URL)
      : (env.DEEPSEEK_BASE_URL?.trim() || DEFAULT_DEEPSEEK_BASE_URL)
  ).replace(/\/+$/, '');

  const model =
    env.AI_FAST_MODEL?.trim() ||
    env.AI_LLM_MODEL?.trim() ||
    (provider === 'openai' ? env.OPENAI_FAST_MODEL?.trim() || 'gpt-4o-mini' : DEFAULT_LLM_MODEL);

  const mockFlag = env.AI_MOCK_MODE?.trim().toLowerCase();
  const isMock =
    mockFlag === 'true' ||
    !apiKey ||
    (env.NODE_ENV === 'test' && mockFlag !== 'false');

  return {
    provider,
    baseUrl,
    apiKey,
    model,
    isMock,
  };
}

/**
 * Layer 3 LLM categorizer with strict JSON Schema Structured Outputs
 * restricted to the user's valid `category_id`s, mandatory PII redaction,
 * short timeout, and clean fallback in mock/offline mode.
 */
export async function categorizeWithLlm(input: LlmCategorizeInput): Promise<LlmCategorizeOutput> {
  if (input.categories.length === 0) {
    return {
      categoryId: null,
      confidenceScore: 0,
      rationale: 'Nenhuma categoria disponível para classificação.',
    };
  }

  const config = resolveLlmConfig();
  if (config.isMock || !config.apiKey || !aiCircuitBreaker.canExecute('fast')) {
    return categorizeWithHeuristic(input);
  }

  const safeDescription = redactPii(input.description);
  const safeMerchant = input.merchantName ? redactPii(input.merchantName) : '';
  const validIds = new Set(input.categories.map((c) => c.id));
  const categoryEnum = [...validIds];

  const parentNameMap = new Map<string, string>();
  for (const cat of input.categories) {
    if (cat.level === 1) {
      parentNameMap.set(cat.id, cat.name);
    }
  }

  const taxonomyLines = input.categories.map((cat) => {
    const label =
      cat.level === 2 && cat.parentId && parentNameMap.has(cat.parentId)
        ? `${parentNameMap.get(cat.parentId)} > ${cat.name}`
        : cat.name;
    return `- ${cat.id}: ${label}`;
  });

  const fewShotSection =
    input.fewShotExamples && input.fewShotExamples.length > 0
      ? `\nExemplos anteriores confirmados pelo usuário:\n${input.fewShotExamples
          .map(
            (ex) =>
              `- "${redactPii(ex.merchantName ?? ex.normalizedDescription)}" -> category_id=${ex.categoryId} (sim=${ex.similarity.toFixed(2)})`,
          )
          .join('\n')}\n`
      : '';

  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.1,
        max_tokens: 256,
        messages: [
          {
            role: 'system',
            content:
              'Você é o classificador financeiro do fin4ncy. Escolha EXATAMENTE um category_id da lista válida do usuário (prefira subcategoria nível 2 quando aplicável), informe confidence_score entre 0 e 1 e uma justificativa curta em pt-BR (máx. 120 chars). Nunca invente IDs.',
          },
          {
            role: 'user',
            content: [
              `Transação (${input.type}):`,
              `- Estabelecimento: ${safeMerchant || 'N/A'}`,
              `- Descrição: ${safeDescription}`,
              `- Valor (centavos BRL): ${input.amountCents}`,
              fewShotSection,
              'Categorias válidas do usuário:',
              ...taxonomyLines,
            ].join('\n'),
          },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'categorization_result',
            strict: true,
            schema: {
              type: 'object',
              additionalProperties: false,
              required: ['category_id', 'confidence_score', 'rationale'],
              properties: {
                category_id: {
                  anyOf: [{ type: 'string', enum: categoryEnum }, { type: 'null' }],
                },
                confidence_score: { type: 'number', minimum: 0, maximum: 1 },
                rationale: { type: 'string', maxLength: 160 },
              },
            },
          },
        },
      }),
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) {
      aiCircuitBreaker.recordFailure('fast');
      return categorizeWithHeuristic(input);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = payload.choices?.[0]?.message?.content;
    if (!rawContent) {
      aiCircuitBreaker.recordFailure('fast');
      return categorizeWithHeuristic(input);
    }

    const parsed = llmResponseSchema.safeParse(JSON.parse(rawContent));
    if (!parsed.success) {
      aiCircuitBreaker.recordFailure('fast');
      return categorizeWithHeuristic(input);
    }

    aiCircuitBreaker.recordSuccess('fast');

    const chosenId =
      parsed.data.category_id && validIds.has(parsed.data.category_id)
        ? parsed.data.category_id
        : null;

    return {
      categoryId: chosenId,
      confidenceScore: chosenId ? Number(parsed.data.confidence_score.toFixed(3)) : 0,
      rationale: parsed.data.rationale,
    };
  } catch {
    aiCircuitBreaker.recordFailure('fast');
    return categorizeWithHeuristic(input);
  }
}
