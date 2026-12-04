import { describe, expect, it } from 'vitest';
import {
  categories,
  categorizationRules,
  aiFeedbackEvents,
  transactions,
  type DbExecutor,
} from '@fin4ncy/db';
import {
  buildSuggestedRuleFromPattern,
  categorizeTransaction,
  evaluateSemanticNeighbors,
  generateDeterministicEmbedding,
  matchDeterministicRule,
  recordCategorizationFeedback,
  redactPii,
  resolveLlmConfig,
  DEFAULT_DEEPSEEK_BASE_URL,
  DEFAULT_LLM_MODEL,
  type DeterministicRule,
} from './index.js';
import { AI_EMBEDDINGS_QUEUE, enqueueEmbeddingJob } from '../../worker/queues.js';

const USER_ID = '0195f1a2-0000-7000-8000-000000000001';
const TX_ID_1 = '0195f1a2-0000-7000-8000-000000000101';
const TX_ID_2 = '0195f1a2-0000-7000-8000-000000000102';
const CAT_DELIVERY = '0195f1a2-0000-7000-8000-000000000201';
const CAT_PHARMACY = '0195f1a2-0000-7000-8000-000000000202';
const CAT_TRANSPORT = '0195f1a2-0000-7000-8000-000000000203';
const CAT_SALARY = '0195f1a2-0000-7000-8000-000000000204';
const RULE_ID_1 = '0195f1a2-0000-7000-8000-000000000301';
const RULE_ID_2 = '0195f1a2-0000-7000-8000-000000000302';

interface MockDbState {
  rules: Array<Record<string, unknown>>;
  categories: Array<Record<string, unknown>>;
  transactions: Array<Record<string, unknown>>;
  feedbackEvents: Array<Record<string, unknown>>;
  semanticRows: Array<Record<string, unknown>>;
}

function createMockDb(initial?: Partial<MockDbState>): { db: DbExecutor; state: MockDbState } {
  const state: MockDbState = {
    rules: initial?.rules ?? [],
    categories: initial?.categories ?? [],
    transactions: initial?.transactions ?? [],
    feedbackEvents: initial?.feedbackEvents ?? [],
    semanticRows: initial?.semanticRows ?? [],
  };

  const resolveTableRows = (table: unknown): Array<Record<string, unknown>> => {
    if (table === categorizationRules) return state.rules;
    if (table === categories) return state.categories;
    if (table === transactions) return state.transactions;
    if (table === aiFeedbackEvents) return state.feedbackEvents;
    return [];
  };

  const db = {
    select: () => ({
      from: (table: unknown) => {
        const rows = resolveTableRows(table);
        const chain = {
          where: () => chain,
          orderBy: () => chain,
          limit: (n: number) => Promise.resolve(rows.slice(0, n)),
          then: (
            onFulfilled?: (val: unknown) => unknown,
            onRejected?: (err: unknown) => unknown,
          ) => Promise.resolve(rows).then(onFulfilled, onRejected),
        };
        return chain;
      },
    }),
    update: () => ({
      set: () => ({
        where: () => Promise.resolve([]),
      }),
    }),
    insert: (table: unknown) => ({
      values: (val: Record<string, unknown>) => {
        if (table === aiFeedbackEvents) {
          state.feedbackEvents.push({
            ...val,
            createdAt: new Date(),
          });
        }
        return Promise.resolve([val]);
      },
    }),
    execute: () => Promise.resolve(state.semanticRows),
  } as unknown as DbExecutor;

  return { db, state };
}

describe('redactPii', () => {
  it('masks CPF, CNPJ, email, phone, card PAN, PIX UUID and bank account while preserving money and dates', () => {
    const raw =
      'PIX de R$ 89,90 em 14/03/2026 CPF 123.456.789-01 CNPJ 12.345.678/0001-99 ' +
      'email joao.silva@example.com tel (11) 98765-4321 cartao 4111 1111 1111 1234 ' +
      'chave 550e8400-e29b-41d4-a716-446655440000 ag 1234 cc 56789-0';

    const redacted = redactPii(raw);

    expect(redacted).toContain('R$ 89,90');
    expect(redacted).toContain('14/03/2026');
    expect(redacted).toContain('[CPF]');
    expect(redacted).toContain('[CNPJ]');
    expect(redacted).toContain('[EMAIL]');
    expect(redacted).toContain('[PHONE]');
    expect(redacted).toContain('[CARD_REDACTED]');
    expect(redacted).toContain('[PIX_KEY]');
    expect(redacted).toContain('[BANK_ACCOUNT]');
    expect(redacted).not.toContain('123.456.789-01');
    expect(redacted).not.toContain('joao.silva@example.com');
    expect(redacted).not.toContain('4111 1111 1111 1234');
  });
});

describe('matchDeterministicRule (Layer 1)', () => {
  const rules: DeterministicRule[] = [
    {
      id: RULE_ID_2,
      name: 'Farmacia generica',
      categoryId: CAT_PHARMACY,
      matchField: 'description',
      matchOperator: 'contains',
      matchValue: 'farmacia',
      priority: 50,
      isActive: true,
    },
    {
      id: RULE_ID_1,
      name: 'Drogasil prioritaria',
      categoryId: CAT_PHARMACY,
      matchField: 'merchant_name',
      matchOperator: 'equals',
      matchValue: 'Drogasil',
      priority: 10,
      isActive: true,
    },
    {
      id: '0195f1a2-0000-7000-8000-000000000303',
      name: 'Regra inativa',
      categoryId: CAT_DELIVERY,
      matchField: 'description',
      matchOperator: 'starts_with',
      matchValue: 'drogasil',
      priority: 1,
      isActive: false,
    },
    {
      id: '0195f1a2-0000-7000-8000-000000000304',
      name: 'Regex Uber',
      categoryId: CAT_TRANSPORT,
      matchField: 'description',
      matchOperator: 'regex',
      matchValue: '^uber\\s*\\*\\s*trip',
      priority: 20,
      isActive: true,
    },
    {
      id: '0195f1a2-0000-7000-8000-000000000305',
      name: 'Regex invalida segura',
      categoryId: CAT_DELIVERY,
      matchField: 'description',
      matchOperator: 'regex',
      matchValue: '[invalid(regex',
      priority: 5,
      isActive: true,
    },
  ];

  it('respects priority ordering and ignores inactive rules', () => {
    const matched = matchDeterministicRule(rules, {
      description: 'Compra na Farmácia Drogasil',
      merchantName: 'Drogasil',
      amountCents: 8990,
      type: 'expense',
    });

    expect(matched?.id).toBe(RULE_ID_1);
  });

  it('matches regex safely without throwing on invalid regex rules', () => {
    const matched = matchDeterministicRule(rules, {
      description: 'UBER *TRIP SAO PAULO',
      merchantName: null,
      amountCents: 3250,
      type: 'expense',
    });

    expect(matched?.categoryId).toBe(CAT_TRANSPORT);
  });

  it('supports starts_with and amount range filtering', () => {
    const rangedRules: DeterministicRule[] = [
      {
        id: RULE_ID_1,
        name: 'Pix pequeno',
        categoryId: CAT_DELIVERY,
        matchField: 'description',
        matchOperator: 'starts_with',
        matchValue: 'pix',
        minAmountCents: 100,
        maxAmountCents: 5000,
        priority: 10,
        isActive: true,
      },
    ];

    expect(
      matchDeterministicRule(rangedRules, {
        description: 'PIX Padaria Central',
        amountCents: 2500,
        type: 'expense',
      })?.id,
    ).toBe(RULE_ID_1);

    expect(
      matchDeterministicRule(rangedRules, {
        description: 'PIX Padaria Central',
        amountCents: 12000,
        type: 'expense',
      }),
    ).toBeNull();
  });
});

describe('semantic memory helpers (Layer 2)', () => {
  it('produces high similarity for identical text in deterministic mock embeddings', () => {
    const v1 = generateDeterministicEmbedding('expense | merchant:drogasil | desc:farmacia | bucket:low');
    const v2 = generateDeterministicEmbedding('expense | merchant:drogasil | desc:farmacia | bucket:low');

    expect(v1).toHaveLength(1536);
    const dot = v1.reduce((acc, val, i) => acc + val * (v2[i] ?? 0), 0);
    expect(dot).toBeGreaterThan(0.99);
  });

  it('returns direct hit on >= 0.88 consensus and few-shot examples on 0.72..0.87', () => {
    const direct = evaluateSemanticNeighbors([
      {
        feedbackEventId: '1',
        categoryId: CAT_PHARMACY,
        normalizedDescription: 'drogasil',
        merchantName: 'Drogasil',
        similarity: 0.93,
      },
      {
        feedbackEventId: '2',
        categoryId: CAT_PHARMACY,
        normalizedDescription: 'drogasil filial',
        merchantName: 'Drogasil',
        similarity: 0.9,
      },
    ]);

    expect(direct.hit?.categoryId).toBe(CAT_PHARMACY);
    expect(direct.hit?.confidenceScore).toBeGreaterThanOrEqual(0.9);

    const partial = evaluateSemanticNeighbors([
      {
        feedbackEventId: '3',
        categoryId: CAT_DELIVERY,
        normalizedDescription: 'ifood pedido',
        merchantName: 'iFood',
        similarity: 0.79,
      },
    ]);

    expect(partial.hit).toBeNull();
    expect(partial.fewShotExamples).toHaveLength(1);
  });
});

describe('categorizeTransaction (full hybrid pipeline in mock mode)', () => {
  const sampleCategories = [
    {
      id: CAT_DELIVERY,
      name: 'Delivery',
      slug: 'delivery',
      systemKey: 'food_delivery',
      parentId: null,
      level: 2,
      kind: 'expense',
    },
    {
      id: CAT_PHARMACY,
      name: 'Farmácia',
      slug: 'farmacia',
      systemKey: 'health_pharmacy',
      parentId: null,
      level: 2,
      kind: 'expense',
    },
    {
      id: CAT_SALARY,
      name: 'Salário',
      slug: 'salario',
      systemKey: 'income_salary',
      parentId: null,
      level: 2,
      kind: 'income',
    },
  ];

  it('resolves via Layer 1 rule with confidence 1.0 and needsReview false', async () => {
    const { db } = createMockDb({
      rules: [
        {
          id: RULE_ID_1,
          name: 'Regra Drogasil',
          categoryId: CAT_PHARMACY,
          matchField: 'merchant_name',
          matchOperator: 'contains',
          matchValue: 'drogasil',
          priority: 10,
          isActive: true,
        },
      ],
      categories: sampleCategories,
    });

    const result = await categorizeTransaction(db, {
      userId: USER_ID,
      description: 'Compra no crédito',
      merchantName: 'Drogasil Paulista',
      amountCents: 8990,
      type: 'expense',
    });

    expect(result.categorizationSource).toBe('rule');
    expect(result.categoryId).toBe(CAT_PHARMACY);
    expect(result.confidenceScore).toBe(1);
    expect(result.needsReview).toBe(false);
    expect(result.matchedRuleId).toBe(RULE_ID_1);
  });

  it('resolves via Layer 2 semantic memory when pgvector returns high-similarity consensus', async () => {
    const { db } = createMockDb({
      rules: [],
      categories: sampleCategories,
      semanticRows: [
        {
          id: '0195f1a2-0000-7000-8000-000000000901',
          corrected_category_id: CAT_DELIVERY,
          normalized_description: 'ifd restaurante',
          merchant_name: 'iFood',
          cosine_distance: 0.07, // similarity = 0.93
        },
      ],
    });

    const result = await categorizeTransaction(db, {
      userId: USER_ID,
      description: 'IFD*RESTAURANTE',
      merchantName: 'iFood',
      amountCents: 6500,
      type: 'expense',
    });

    expect(result.categorizationSource).toBe('ai_semantic');
    expect(result.categoryId).toBe(CAT_DELIVERY);
    expect(result.confidenceScore).toBeCloseTo(0.93, 2);
    expect(result.needsReview).toBe(false);
  });

  it('falls back to Layer 3 mock/heuristic LLM and picks a valid user category', async () => {
    const { db } = createMockDb({
      rules: [],
      categories: sampleCategories,
      semanticRows: [],
    });

    const result = await categorizeTransaction(db, {
      userId: USER_ID,
      description: 'Pedido iFood jantar',
      merchantName: 'iFood',
      amountCents: 7490,
      type: 'expense',
      confidenceThreshold: 0.85,
    });

    expect(result.categorizationSource).toBe('ai_llm');
    expect(result.categoryId).toBe(CAT_DELIVERY);
    expect(result.confidenceScore).toBeGreaterThanOrEqual(0.85);
    expect(result.needsReview).toBe(false);
  });

  it('marks unknown descriptions as uncategorized with needsReview true', async () => {
    const { db } = createMockDb({
      rules: [],
      categories: sampleCategories,
      semanticRows: [],
    });

    const result = await categorizeTransaction(db, {
      userId: USER_ID,
      description: 'XYZ123 PAGAMENTO GENERICO',
      amountCents: 4200,
      type: 'expense',
    });

    expect(result.categorizationSource).toBe('uncategorized');
    expect(result.categoryId).toBeNull();
    expect(result.needsReview).toBe(true);
  });

  it('does not categorize internal transfers', async () => {
    const { db } = createMockDb({ categories: sampleCategories });

    const result = await categorizeTransaction(db, {
      userId: USER_ID,
      description: 'Transferência entre contas',
      amountCents: 100000,
      type: 'transfer',
    });

    expect(result.categoryId).toBeNull();
    expect(result.needsReview).toBe(false);
  });
});

describe('recordCategorizationFeedback & suggestedRule detection', () => {
  it('returns null on first correction and suggests a rule on second correction for the same merchant', async () => {
    const { db } = createMockDb({
      transactions: [
        {
          id: TX_ID_1,
          amountCents: 8990,
          type: 'expense',
          categorizationSource: 'ai_llm',
          confidenceScore: '0.720',
        },
      ],
      rules: [],
      feedbackEvents: [],
    });

    const first = await recordCategorizationFeedback(db, {
      userId: USER_ID,
      transactionId: TX_ID_1,
      description: 'Compra Drogasil',
      merchantName: 'Drogasil',
      previousCategoryId: CAT_DELIVERY,
      correctedCategoryId: CAT_PHARMACY,
      action: 'recategorized',
    });

    expect(first.feedbackId).toBeTruthy();
    expect(first.suggestedRule).toBeNull();

    const second = await recordCategorizationFeedback(db, {
      userId: USER_ID,
      transactionId: TX_ID_2,
      description: 'Drogasil Avenida Paulista',
      merchantName: 'Drogasil',
      previousCategoryId: CAT_DELIVERY,
      correctedCategoryId: CAT_PHARMACY,
      action: 'recategorized',
    });

    expect(second.suggestedRule).not.toBeNull();
    expect(second.suggestedRule?.matchField).toBe('merchant_name');
    expect(second.suggestedRule?.matchValue).toBe('Drogasil');
    expect(second.suggestedRule?.categoryId).toBe(CAT_PHARMACY);
    expect(second.suggestedRule?.occurrences).toBe(2);
  });

  it('does not suggest a rule if an equivalent active rule already exists', () => {
    const suggestion = buildSuggestedRuleFromPattern({
      description: 'Compra Drogasil',
      merchantName: 'Drogasil',
      categoryId: CAT_PHARMACY,
      occurrences: 3,
      existingActiveRules: [
        {
          categoryId: CAT_PHARMACY,
          matchField: 'merchant_name',
          matchValue: 'drogasil',
          isActive: true,
        },
      ],
    });

    expect(suggestion).toBeNull();
  });
});

describe('resolveLlmConfig (DeepSeek default provider)', () => {
  it('defaults to DeepSeek with DeepSeek-V4.1-Flash-1017 and mock mode when no API key is set', () => {
    const cfg = resolveLlmConfig({});
    expect(cfg.provider).toBe('deepseek');
    expect(cfg.baseUrl).toBe(DEFAULT_DEEPSEEK_BASE_URL);
    expect(cfg.model).toBe(DEFAULT_LLM_MODEL);
    expect(cfg.model).toBe('DeepSeek-V4.1-Flash-1017');
    expect(cfg.apiKey).toBeNull();
    expect(cfg.isMock).toBe(true);
  });

  it('activates DeepSeek live mode when DEEPSEEK_API_KEY is present and AI_MOCK_MODE is false', () => {
    const cfg = resolveLlmConfig({
      DEEPSEEK_API_KEY: 'sk-deepseek-test',
      AI_MOCK_MODE: 'false',
    });
    expect(cfg.provider).toBe('deepseek');
    expect(cfg.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(cfg.model).toBe('DeepSeek-V4.1-Flash-1017');
    expect(cfg.apiKey).toBe('sk-deepseek-test');
    expect(cfg.isMock).toBe(false);
  });

  it('respects AI_MOCK_MODE=true even when DEEPSEEK_API_KEY is configured', () => {
    const cfg = resolveLlmConfig({
      DEEPSEEK_API_KEY: 'sk-deepseek-test',
      AI_MOCK_MODE: 'true',
    });
    expect(cfg.isMock).toBe(true);
  });

  it('supports optional OpenAI provider configuration', () => {
    const cfg = resolveLlmConfig({
      AI_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-openai-test',
      AI_MOCK_MODE: 'false',
    });
    expect(cfg.provider).toBe('openai');
    expect(cfg.baseUrl).toBe('https://api.openai.com/v1');
    expect(cfg.apiKey).toBe('sk-openai-test');
    expect(cfg.isMock).toBe(false);
  });
});

describe('worker queue safe no-op', () => {
  it('does not throw when REDIS_URL is unset or in test environment', async () => {
    expect(AI_EMBEDDINGS_QUEUE).toBe('ai-embeddings');
    await expect(
      enqueueEmbeddingJob({
        userId: USER_ID,
        feedbackEventId: '0195f1a2-0000-7000-8000-000000000999',
        text: 'expense | merchant:drogasil | desc:farmacia | bucket:low',
      }),
    ).resolves.toBeUndefined();
  });
});
