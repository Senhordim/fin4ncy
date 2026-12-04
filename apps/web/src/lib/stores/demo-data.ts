import type {
  Account,
  BudgetWithProgress,
  CategorizationRule,
  Category,
  Transaction,
  UserProfile
} from '$lib/api/types';

export const DEMO_USER: UserProfile = {
  id: '01950000-0000-7000-8000-000000000001',
  email: 'demo@fin4ncy.app',
  name: 'Marina Silva',
  default_currency: 'BRL',
  ai_confidence_threshold: 0.85
};

export const DEMO_ACCOUNTS: Account[] = [
  {
    id: '01950000-0000-7000-8000-000000000101',
    name: 'Nubank Conta',
    type: 'checking',
    currency: 'BRL',
    cached_balance_cents: 642850,
    institution: 'Nubank',
    color: '#8B5CF6'
  },
  {
    id: '01950000-0000-7000-8000-000000000102',
    name: 'Cartão Ultravioleta',
    type: 'credit_card',
    currency: 'BRL',
    cached_balance_cents: -184320,
    institution: 'Nubank',
    color: '#4F46E5'
  },
  {
    id: '01950000-0000-7000-8000-000000000103',
    name: 'Reserva CDI',
    type: 'savings',
    currency: 'BRL',
    cached_balance_cents: 1250000,
    institution: 'Itaú',
    color: '#10B981'
  }
];

export const DEMO_CATEGORIES: Category[] = [
  // Nível 1 — Despesas
  { id: 'cat-food', name: 'Alimentação', kind: 'expense', parent_id: null, level: 1, icon: 'utensils', color: '#F97316' },
  { id: 'cat-food-market', name: 'Supermercado', kind: 'expense', parent_id: 'cat-food', level: 2, icon: 'shopping-cart', color: '#F97316' },
  { id: 'cat-food-delivery', name: 'Delivery & iFood', kind: 'expense', parent_id: 'cat-food', level: 2, icon: 'bike', color: '#F97316' },
  { id: 'cat-food-rest', name: 'Restaurantes & Café', kind: 'expense', parent_id: 'cat-food', level: 2, icon: 'coffee', color: '#F97316' },

  { id: 'cat-transport', name: 'Transporte', kind: 'expense', parent_id: null, level: 1, icon: 'car', color: '#3B82F6' },
  { id: 'cat-transport-app', name: 'Apps (Uber/99)', kind: 'expense', parent_id: 'cat-transport', level: 2, icon: 'navigation', color: '#3B82F6' },
  { id: 'cat-transport-fuel', name: 'Combustível', kind: 'expense', parent_id: 'cat-transport', level: 2, icon: 'fuel', color: '#3B82F6' },

  { id: 'cat-health', name: 'Saúde', kind: 'expense', parent_id: null, level: 1, icon: 'heart-pulse', color: '#EF4444' },
  { id: 'cat-health-pharmacy', name: 'Farmácia', kind: 'expense', parent_id: 'cat-health', level: 2, icon: 'pill', color: '#EF4444' },
  { id: 'cat-health-gym', name: 'Academia & Bem-estar', kind: 'expense', parent_id: 'cat-health', level: 2, icon: 'dumbbell', color: '#EF4444' },

  { id: 'cat-home', name: 'Moradia', kind: 'expense', parent_id: null, level: 1, icon: 'home', color: '#8B5CF6' },
  { id: 'cat-home-bills', name: 'Contas & Internet', kind: 'expense', parent_id: 'cat-home', level: 2, icon: 'zap', color: '#8B5CF6' },

  { id: 'cat-leisure', name: 'Lazer & Assinaturas', kind: 'expense', parent_id: null, level: 1, icon: 'tv', color: '#EC4899' },
  { id: 'cat-leisure-stream', name: 'Streaming', kind: 'expense', parent_id: 'cat-leisure', level: 2, icon: 'play-circle', color: '#EC4899' },

  // Nível 1 — Receitas
  { id: 'cat-income-salary', name: 'Salário', kind: 'income', parent_id: null, level: 1, icon: 'briefcase', color: '#10B981' },
  { id: 'cat-income-freela', name: 'Freelance & Consultoria', kind: 'income', parent_id: null, level: 1, icon: 'laptop', color: '#14B8A6' },
  { id: 'cat-income-yield', name: 'Rendimentos', kind: 'income', parent_id: null, level: 1, icon: 'trending-up', color: '#059669' }
];

function daysAgoIso(days: number, hour = 14): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, 30, 0, 0);
  return d.toISOString();
}

export function createDemoTransactions(): Transaction[] {
  return [
    {
      id: '01950000-0000-7000-8000-000000001001',
      account_id: DEMO_ACCOUNTS[1]!.id,
      category_id: 'cat-health-pharmacy',
      type: 'expense',
      status: 'posted',
      amount_cents: 8990,
      signed_amount_cents: -8990,
      currency: 'BRL',
      description: 'Drogasil Av Paulista',
      merchant_name: 'Drogasil',
      occurred_at: daysAgoIso(0, 18),
      categorization_source: 'ai_llm',
      confidence_score: 0.94,
      needs_review: false,
      entry_source: 'natural_language'
    },
    {
      id: '01950000-0000-7000-8000-000000001002',
      account_id: DEMO_ACCOUNTS[1]!.id,
      category_id: 'cat-food-rest',
      type: 'expense',
      status: 'posted',
      amount_cents: 4250,
      signed_amount_cents: -4250,
      currency: 'BRL',
      description: 'Padaria Bella Paulista',
      merchant_name: 'Bella Paulista',
      occurred_at: daysAgoIso(0, 9),
      categorization_source: 'ai_llm',
      confidence_score: 0.71,
      needs_review: true,
      entry_source: 'manual'
    },
    {
      id: '01950000-0000-7000-8000-000000001003',
      account_id: DEMO_ACCOUNTS[1]!.id,
      category_id: 'cat-food-delivery',
      type: 'expense',
      status: 'posted',
      amount_cents: 7680,
      signed_amount_cents: -7680,
      currency: 'BRL',
      description: 'iFood *Poke Bowl Express',
      merchant_name: 'iFood',
      occurred_at: daysAgoIso(1, 20),
      categorization_source: 'rule',
      confidence_score: 1,
      needs_review: false,
      entry_source: 'manual'
    },
    {
      id: '01950000-0000-7000-8000-000000001004',
      account_id: DEMO_ACCOUNTS[1]!.id,
      category_id: 'cat-transport-app',
      type: 'expense',
      status: 'posted',
      amount_cents: 3490,
      signed_amount_cents: -3490,
      currency: 'BRL',
      description: 'Uber *Trip Aeroporto',
      merchant_name: 'Uber',
      occurred_at: daysAgoIso(1, 11),
      categorization_source: 'rule',
      confidence_score: 1,
      needs_review: false,
      entry_source: 'manual'
    },
    {
      id: '01950000-0000-7000-8000-000000001005',
      account_id: DEMO_ACCOUNTS[0]!.id,
      category_id: 'cat-food-market',
      type: 'expense',
      status: 'posted',
      amount_cents: 41230,
      signed_amount_cents: -41230,
      currency: 'BRL',
      description: 'Pão de Açúcar Compra Semanal',
      merchant_name: 'Pão de Açúcar',
      occurred_at: daysAgoIso(2, 16),
      categorization_source: 'ai_semantic',
      confidence_score: 0.91,
      needs_review: false,
      entry_source: 'receipt_ocr'
    },
    {
      id: '01950000-0000-7000-8000-000000001006',
      account_id: DEMO_ACCOUNTS[1]!.id,
      category_id: 'cat-leisure-stream',
      type: 'expense',
      status: 'posted',
      amount_cents: 5590,
      signed_amount_cents: -5590,
      currency: 'BRL',
      description: 'Spotify + Netflix',
      merchant_name: 'Spotify',
      occurred_at: daysAgoIso(3, 8),
      categorization_source: 'ai_llm',
      confidence_score: 0.79,
      needs_review: true,
      entry_source: 'recurring'
    },
    {
      id: '01950000-0000-7000-8000-000000001007',
      account_id: DEMO_ACCOUNTS[0]!.id,
      category_id: 'cat-home-bills',
      type: 'expense',
      status: 'posted',
      amount_cents: 16990,
      signed_amount_cents: -16990,
      currency: 'BRL',
      description: 'Vivo Fibra 500MB',
      merchant_name: 'Vivo',
      occurred_at: daysAgoIso(4, 10),
      categorization_source: 'user',
      confidence_score: 1,
      needs_review: false,
      entry_source: 'manual'
    },
    {
      id: '01950000-0000-7000-8000-000000001008',
      account_id: DEMO_ACCOUNTS[0]!.id,
      category_id: 'cat-income-salary',
      type: 'income',
      status: 'posted',
      amount_cents: 850000,
      signed_amount_cents: 850000,
      currency: 'BRL',
      description: 'Salário Mensal',
      merchant_name: 'Empresa Tech Ltda',
      occurred_at: daysAgoIso(5, 9),
      categorization_source: 'user',
      confidence_score: 1,
      needs_review: false,
      entry_source: 'manual'
    },
    {
      id: '01950000-0000-7000-8000-000000001009',
      account_id: DEMO_ACCOUNTS[0]!.id,
      category_id: 'cat-income-freela',
      type: 'income',
      status: 'posted',
      amount_cents: 120000,
      signed_amount_cents: 120000,
      currency: 'BRL',
      description: 'Consultoria UI Design',
      merchant_name: 'Cliente Studio',
      occurred_at: daysAgoIso(2, 13),
      categorization_source: 'ai_semantic',
      confidence_score: 0.88,
      needs_review: false,
      entry_source: 'manual'
    }
  ];
}

export const DEMO_RULES: CategorizationRule[] = [
  {
    id: 'rule-1',
    name: 'iFood -> Delivery',
    category_id: 'cat-food-delivery',
    match_field: 'description',
    match_operator: 'contains',
    match_value: 'ifood',
    priority: 10,
    is_active: true
  },
  {
    id: 'rule-2',
    name: 'Uber -> Apps de Transporte',
    category_id: 'cat-transport-app',
    match_field: 'description',
    match_operator: 'contains',
    match_value: 'uber',
    priority: 20,
    is_active: true
  },
  {
    id: 'rule-3',
    name: 'Drogasil -> Farmácia',
    category_id: 'cat-health-pharmacy',
    match_field: 'description',
    match_operator: 'contains',
    match_value: 'drogasil',
    priority: 30,
    is_active: true
  }
];

export const DEMO_BUDGET_SPECS: Array<{
  id: string;
  name: string;
  category_id: string | null;
  limit_cents: number;
}> = [
  { id: 'bud-global', name: 'Orçamento Mensal Global', category_id: null, limit_cents: 450000 },
  { id: 'bud-food', name: 'Alimentação', category_id: 'cat-food', limit_cents: 120000 },
  { id: 'bud-transport', name: 'Transporte', category_id: 'cat-transport', limit_cents: 40000 },
  { id: 'bud-health', name: 'Saúde', category_id: 'cat-health', limit_cents: 35000 },
  { id: 'bud-leisure', name: 'Lazer & Assinaturas', category_id: 'cat-leisure', limit_cents: 25000 }
];

export function computeDemoBudgets(
  specs: typeof DEMO_BUDGET_SPECS,
  transactions: Transaction[],
  categories: Category[]
): BudgetWithProgress[] {
  const expenses = transactions.filter((t) => t.type === 'expense' && t.status !== 'voided');

  return specs.map((spec) => {
    const childIds = new Set(
      categories.filter((c) => c.parent_id === spec.category_id).map((c) => c.id)
    );
    const spent = expenses
      .filter((tx) => {
        if (spec.category_id === null) return true;
        return tx.category_id === spec.category_id || (tx.category_id && childIds.has(tx.category_id));
      })
      .reduce((acc, tx) => acc + tx.amount_cents, 0);

    const remaining = spec.limit_cents - spent;
    const pct = spec.limit_cents > 0 ? Math.round((spent / spec.limit_cents) * 100) : 0;

    return {
      id: spec.id,
      name: spec.name,
      category_id: spec.category_id,
      period_type: 'monthly',
      limit_cents: spec.limit_cents,
      currency: 'BRL',
      spent_cents: spent,
      remaining_cents: remaining,
      percentage_used: pct,
      alert_threshold_pct: 80
    };
  });
}
