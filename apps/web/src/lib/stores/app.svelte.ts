import { browser } from '$app/environment';
import {
  DEFAULT_CURRENCY,
  generateUuidV7,
  normalizeDescription,
  type CategorizationSource
} from '@fin4ncy/shared';
import { ApiError, apiClient, setAccessToken } from '$lib/api/client';
import type {
  Account,
  AnalyticsSummary,
  BudgetWithProgress,
  CategorizationRule,
  Category,
  CategoryBreakdownItem,
  CreateTransactionInput,
  SuggestedRule,
  Transaction,
  UserProfile
} from '$lib/api/types';
import { currentMonthKey } from '$lib/utils';
import {
  computeDemoBudgets,
  createDemoTransactions,
  DEMO_ACCOUNTS,
  DEMO_BUDGET_SPECS,
  DEMO_CATEGORIES,
  DEMO_RULES,
  DEMO_USER
} from './demo-data';
import { toast } from './toast.svelte';

const DEMO_STORAGE_KEY = 'fin4ncy:demo-mode';

class AppStore {
  user = $state<UserProfile | null>(null);
  isDemoMode = $state(false);
  bootstrapped = $state(false);
  loading = $state(false);

  // UI state
  hideValues = $state(false);
  quickAddOpen = $state(false);
  sidebarCollapsed = $state(false);
  selectedMonth = $state(currentMonthKey());
  recategorizeTxId = $state<string | null>(null);
  suggestedRuleBanner = $state<SuggestedRule | null>(null);

  // Domain state
  accounts = $state<Account[]>([]);
  categories = $state<Category[]>([]);
  transactions = $state<Transaction[]>([]);
  rules = $state<CategorizationRule[]>([]);
  budgets = $state<BudgetWithProgress[]>([]);
  private demoBudgetSpecs = $state([...DEMO_BUDGET_SPECS]);
  private demoCorrectionCounts = new Map<string, number>();

  isAuthenticated = $derived(this.user !== null);

  categoryMap = $derived.by(() => {
    const map = new Map<string, Category>();
    for (const c of this.categories) map.set(c.id, c);
    return map;
  });

  accountMap = $derived.by(() => {
    const map = new Map<string, Account>();
    for (const a of this.accounts) map.set(a.id, a);
    return map;
  });

  summary = $derived.by<AnalyticsSummary>(() => {
    const totalBalance = this.accounts.reduce((acc, a) => acc + a.cached_balance_cents, 0);
    let income = 0;
    let expense = 0;
    let needsReview = 0;

    for (const tx of this.transactions) {
      if (tx.status === 'voided') continue;
      if (tx.type === 'income') income += tx.amount_cents;
      else if (tx.type === 'expense') expense += tx.amount_cents;
      if (tx.needs_review) needsReview += 1;
    }

    return {
      currency: this.user?.default_currency ?? DEFAULT_CURRENCY,
      total_balance_cents: totalBalance,
      income_cents: income,
      expense_cents: expense,
      net_cents: income - expense,
      needs_review_count: needsReview
    };
  });

  topExpenseCategories = $derived.by<CategoryBreakdownItem[]>(() => {
    const totals = new Map<string, { cents: number; count: number }>();
    let grandTotal = 0;

    for (const tx of this.transactions) {
      if (tx.type !== 'expense' || tx.status === 'voided') continue;
      grandTotal += tx.amount_cents;
      const cat = tx.category_id ? this.categoryMap.get(tx.category_id) : undefined;
      // Agrega pela Categoria Pai (nível 1) para visão limpa no dashboard
      const rootId = cat?.parent_id ?? cat?.id ?? 'uncategorized';
      const entry = totals.get(rootId) ?? { cents: 0, count: 0 };
      entry.cents += tx.amount_cents;
      entry.count += 1;
      totals.set(rootId, entry);
    }

    return Array.from(totals.entries())
      .map(([rootId, { cents, count }]) => {
        const cat = rootId === 'uncategorized' ? undefined : this.categoryMap.get(rootId);
        return {
          category_id: cat?.id ?? null,
          category_name: cat?.name ?? 'Sem categoria',
          color: cat?.color ?? '#64748B',
          icon: cat?.icon ?? 'tag',
          total_cents: cents,
          percentage: grandTotal > 0 ? Math.round((cents / grandTotal) * 100) : 0,
          transaction_count: count
        };
      })
      .sort((a, b) => b.total_cents - a.total_cents)
      .slice(0, 5);
  });

  recategorizeTarget = $derived(
    this.recategorizeTxId
      ? (this.transactions.find((t) => t.id === this.recategorizeTxId) ?? null)
      : null
  );

  getCategoryLabel(categoryId: string | null): string {
    if (!categoryId) return 'Sem categoria';
    const cat = this.categoryMap.get(categoryId);
    if (!cat) return 'Sem categoria';
    if (cat.parent_id) {
      const parent = this.categoryMap.get(cat.parent_id);
      if (parent) return `${parent.name} • ${cat.name}`;
    }
    return cat.name;
  }

  getCategoryVisual(categoryId: string | null): { icon: string; color: string; name: string } {
    if (!categoryId) return { icon: 'tag', color: '#64748B', name: 'Sem categoria' };
    const cat = this.categoryMap.get(categoryId);
    if (!cat) return { icon: 'tag', color: '#64748B', name: 'Sem categoria' };
    return { icon: cat.icon, color: cat.color, name: cat.name };
  }

  /**
   * Preview instantâneo client-side para o Quick-Add baseado em regras ativas.
   */
  suggestCategoryLocally(description: string): {
    categoryId: string;
    source: CategorizationSource;
    confidence: number;
  } | null {
    const normalized = normalizeDescription(description);
    if (!normalized) return null;

    const sortedRules = [...this.rules]
      .filter((r) => r.is_active)
      .sort((a, b) => a.priority - b.priority);

    for (const rule of sortedRules) {
      const needle = normalizeDescription(rule.match_value);
      if (!needle) continue;
      let matched = false;
      if (rule.match_operator === 'equals') matched = normalized === needle;
      else if (rule.match_operator === 'contains') matched = normalized.includes(needle);
      else if (rule.match_operator === 'starts_with') matched = normalized.startsWith(needle);
      else if (rule.match_operator === 'regex') {
        try {
          matched = new RegExp(rule.match_value, 'i').test(description);
        } catch {
          matched = false;
        }
      }
      if (matched) {
        return { categoryId: rule.category_id, source: 'rule', confidence: 1 };
      }
    }

    // Heurística leve de preview para melhorar UX no modo Demo / offline
    const heuristics: Array<[RegExp, string, number]> = [
      [/farmacia|drogasil|raia|pacheco/i, 'cat-health-pharmacy', 0.92],
      [/mercado|pao de acucar|carrefour|assai|hortifruti/i, 'cat-food-market', 0.9],
      [/ifood|rappi|delivery|pizza|burger/i, 'cat-food-delivery', 0.89],
      [/cafe|padaria|restaurante|almoco|jantar/i, 'cat-food-rest', 0.78],
      [/uber|99|taxi|estacionamento/i, 'cat-transport-app', 0.91],
      [/posto|gasolina|combustivel|shell|ipiranga/i, 'cat-transport-fuel', 0.9],
      [/netflix|spotify|cinema|disney|prime/i, 'cat-leisure-stream', 0.86],
      [/vivo|claro|tim|energia|aluguel|condominio/i, 'cat-home-bills', 0.88],
      [/salario|pagamento|freela|pix recebido/i, 'cat-income-salary', 0.88]
    ];

    for (const [regex, catId, score] of heuristics) {
      if (regex.test(description) && this.categoryMap.has(catId)) {
        return { categoryId: catId, source: 'ai_llm', confidence: score };
      }
    }
    return null;
  }

  async bootstrap(): Promise<void> {
    if (this.bootstrapped || !browser) return;
    this.loading = true;
    try {
      if (localStorage.getItem(DEMO_STORAGE_KEY) === '1') {
        this.loadDemoDataset();
        return;
      }

      const me = await apiClient.me();
      this.user = me;
      this.isDemoMode = false;
      await this.refreshAllFromApi();
    } catch {
      // Sem sessão ativa: mantém desautenticado (usuário escolhe Login ou Demo)
      this.user = null;
    } finally {
      this.loading = false;
      this.bootstrapped = true;
    }
  }

  enterDemoMode(): void {
    this.loadDemoDataset();
    if (browser) localStorage.setItem(DEMO_STORAGE_KEY, '1');
    this.bootstrapped = true;
    toast.info('Modo Demo ativo', {
      description: 'Dados locais interativos com Optimistic UI e categorização inteligente.'
    });
  }

  private loadDemoDataset(): void {
    this.user = DEMO_USER;
    this.isDemoMode = true;
    this.accounts = DEMO_ACCOUNTS.map((a) => ({ ...a }));
    this.categories = DEMO_CATEGORIES.map((c) => ({ ...c }));
    this.transactions = createDemoTransactions();
    this.rules = DEMO_RULES.map((r) => ({ ...r }));
    this.demoBudgetSpecs = DEMO_BUDGET_SPECS.map((b) => ({ ...b }));
    this.recomputeDemoBudgets();
  }

  private recomputeDemoBudgets(): void {
    this.budgets = computeDemoBudgets(this.demoBudgetSpecs, this.transactions, this.categories);
  }

  async refreshAllFromApi(): Promise<void> {
    if (this.isDemoMode) {
      this.recomputeDemoBudgets();
      return;
    }
    const [accounts, categories, txPage, rules, budgets] = await Promise.all([
      apiClient.listAccounts(),
      apiClient.listCategories(),
      apiClient.listTransactions({ limit: 100 }),
      apiClient.listRules(),
      apiClient.listBudgets(this.selectedMonth)
    ]);
    this.accounts = accounts;
    this.categories = categories;
    this.transactions = txPage.data;
    this.rules = rules;
    this.budgets = budgets;
  }

  async login(email: string, password: string): Promise<void> {
    this.loading = true;
    try {
      const auth = await apiClient.login({ email, password });
      this.user = auth.user;
      this.isDemoMode = false;
      if (browser) localStorage.removeItem(DEMO_STORAGE_KEY);
      await this.refreshAllFromApi();
      toast.success(`Bem-vindo(a), ${auth.user.name}!`);
    } finally {
      this.loading = false;
    }
  }

  async register(name: string, email: string, password: string): Promise<void> {
    this.loading = true;
    try {
      const auth = await apiClient.register({ name, email, password });
      this.user = auth.user;
      this.isDemoMode = false;
      if (browser) localStorage.removeItem(DEMO_STORAGE_KEY);
      await this.refreshAllFromApi();
      toast.success('Conta criada com sucesso!', {
        description: 'Taxonomia padrão de categorias pronta para uso.'
      });
    } finally {
      this.loading = false;
    }
  }

  async logout(): Promise<void> {
    if (!this.isDemoMode) {
      try {
        await apiClient.logout();
      } catch {
        // ignore logout error
      }
    }
    setAccessToken(null);
    if (browser) localStorage.removeItem(DEMO_STORAGE_KEY);
    this.user = null;
    this.isDemoMode = false;
    this.accounts = [];
    this.categories = [];
    this.transactions = [];
    this.rules = [];
    this.budgets = [];
    this.suggestedRuleBanner = null;
  }

  async createTransaction(input: CreateTransactionInput): Promise<void> {
    const idempotencyKey = generateUuidV7();
    const localSuggestion =
      !input.category_id && input.type !== 'transfer'
        ? this.suggestCategoryLocally(input.description)
        : null;

    const categoryId = input.category_id ?? localSuggestion?.categoryId ?? null;
    const source: CategorizationSource = input.category_id
      ? 'user'
      : (localSuggestion?.source ?? 'uncategorized');
    const confidence = input.category_id ? 1 : (localSuggestion?.confidence ?? null);
    const threshold = this.user?.ai_confidence_threshold ?? 0.85;

    const optimisticTx: Transaction = {
      id: idempotencyKey,
      account_id: input.account_id,
      category_id: categoryId,
      type: input.type,
      status: 'posted',
      amount_cents: input.amount_cents,
      signed_amount_cents: input.type === 'income' ? input.amount_cents : -input.amount_cents,
      currency: input.currency ?? DEFAULT_CURRENCY,
      description: input.description,
      merchant_name: input.merchant_name ?? null,
      occurred_at: input.occurred_at,
      categorization_source: source,
      confidence_score: confidence,
      needs_review: source === 'uncategorized' || (confidence !== null && confidence < threshold),
      entry_source: 'manual',
      notes: input.notes ?? null
    };

    const prevTransactions = this.transactions;
    const prevAccounts = this.accounts;

    // Optimistic UI
    this.transactions = [optimisticTx, ...this.transactions];
    this.accounts = this.accounts.map((acc) => {
      if (acc.id === input.account_id) {
        const delta = input.type === 'income' ? input.amount_cents : -input.amount_cents;
        return { ...acc, cached_balance_cents: acc.cached_balance_cents + delta };
      }
      if (input.type === 'transfer' && acc.id === input.destination_account_id) {
        return { ...acc, cached_balance_cents: acc.cached_balance_cents + input.amount_cents };
      }
      return acc;
    });

    if (this.isDemoMode) {
      this.recomputeDemoBudgets();
      toast.success('Lançamento salvo', {
        description: `${input.description} (${this.getCategoryLabel(categoryId)})`,
        action: {
          label: 'Desfazer',
          onClick: () => {
            this.transactions = prevTransactions;
            this.accounts = prevAccounts;
            this.recomputeDemoBudgets();
          }
        }
      });
      return;
    }

    try {
      const saved = await apiClient.createTransaction(input, idempotencyKey);
      this.transactions = this.transactions.map((t) => (t.id === optimisticTx.id ? saved : t));
      toast.success('Lançamento salvo', {
        description: saved.description
      });
      void this.refreshAllFromApi();
    } catch (err) {
      this.transactions = prevTransactions;
      this.accounts = prevAccounts;
      const msg = err instanceof ApiError ? err.problem.detail : 'Erro ao salvar lançamento.';
      toast.error('Falha ao salvar lançamento', msg);
      throw err;
    }
  }

  async recategorizeTransaction(transactionId: string, categoryId: string): Promise<void> {
    const target = this.transactions.find((t) => t.id === transactionId);
    if (!target) return;

    const previousSnapshot: Transaction = { ...target };

    // Optimistic UI imediato
    this.transactions = this.transactions.map((t) =>
      t.id === transactionId
        ? {
            ...t,
            category_id: categoryId,
            categorization_source: 'user',
            confidence_score: 1,
            needs_review: false
          }
        : t
    );
    this.recategorizeTxId = null;

    const categoryLabel = this.getCategoryLabel(categoryId);

    const revert = () => {
      this.transactions = this.transactions.map((t) =>
        t.id === transactionId ? previousSnapshot : t
      );
      if (this.isDemoMode) {
        this.recomputeDemoBudgets();
      } else if (previousSnapshot.category_id) {
        void apiClient.recategorizeTransaction(transactionId, previousSnapshot.category_id);
      }
    };

    if (this.isDemoMode) {
      this.recomputeDemoBudgets();
      const pattern = normalizeDescription(target.merchant_name || target.description)
        .split(' ')
        .slice(0, 2)
        .join(' ');
      const key = `${pattern}::${categoryId}`;
      const count = (this.demoCorrectionCounts.get(key) ?? 0) + 1;
      this.demoCorrectionCounts.set(key, count);

      const hasExistingRule = this.rules.some(
        (r) =>
          r.is_active &&
          r.category_id === categoryId &&
          normalizeDescription(r.match_value) === pattern
      );

      if (pattern.length >= 3 && !hasExistingRule) {
        this.suggestedRuleBanner = {
          name: `${target.merchant_name || target.description} -> ${categoryLabel}`,
          match_field: target.merchant_name ? 'merchant_name' : 'description',
          match_operator: 'contains',
          match_value: target.merchant_name || target.description.split(' ')[0] || pattern,
          category_id: categoryId,
          occurrences: Math.max(count, 2)
        };
      }

      toast.success(`Categoria: ${categoryLabel}`, {
        description: 'Feedback registrado para melhorar as sugestões da IA.',
        action: { label: 'Desfazer', onClick: revert }
      });
      return;
    }

    try {
      const res = await apiClient.recategorizeTransaction(transactionId, categoryId);
      this.transactions = this.transactions.map((t) =>
        t.id === transactionId ? res.transaction : t
      );
      if (res.suggested_rule) {
        this.suggestedRuleBanner = res.suggested_rule;
      }
      toast.success(`Categoria: ${categoryLabel}`, {
        description: 'Feedback enviado ao motor de categorização.',
        action: { label: 'Desfazer', onClick: revert }
      });
      void apiClient.listBudgets(this.selectedMonth).then((b) => (this.budgets = b));
    } catch (err) {
      this.transactions = this.transactions.map((t) =>
        t.id === transactionId ? previousSnapshot : t
      );
      const msg = err instanceof ApiError ? err.problem.detail : 'Não foi possível recategorizar.';
      toast.error('Erro ao recategorizar', msg);
    }
  }

  async deleteTransaction(transactionId: string): Promise<void> {
    const target = this.transactions.find((t) => t.id === transactionId);
    if (!target) return;

    const prevTransactions = this.transactions;
    const prevAccounts = this.accounts;

    this.transactions = this.transactions.filter((t) => t.id !== transactionId);
    this.accounts = this.accounts.map((acc) => {
      if (acc.id !== target.account_id) return acc;
      const delta = target.type === 'income' ? -target.amount_cents : target.amount_cents;
      return { ...acc, cached_balance_cents: acc.cached_balance_cents + delta };
    });

    if (this.isDemoMode) {
      this.recomputeDemoBudgets();
      toast.info('Transação removida', {
        description: target.description,
        action: {
          label: 'Desfazer',
          onClick: () => {
            this.transactions = prevTransactions;
            this.accounts = prevAccounts;
            this.recomputeDemoBudgets();
          }
        }
      });
      return;
    }

    try {
      await apiClient.deleteTransaction(transactionId);
      toast.info('Transação removida', { description: target.description });
      void this.refreshAllFromApi();
    } catch (err) {
      this.transactions = prevTransactions;
      this.accounts = prevAccounts;
      toast.error('Erro ao remover', err instanceof ApiError ? err.problem.detail : undefined);
    }
  }

  async acceptSuggestedRule(): Promise<void> {
    const suggestion = this.suggestedRuleBanner;
    if (!suggestion) return;
    this.suggestedRuleBanner = null;
    await this.createRule({
      name: suggestion.name,
      category_id: suggestion.category_id,
      match_field: suggestion.match_field,
      match_operator: suggestion.match_operator,
      match_value: suggestion.match_value,
      priority: 50
    });
  }

  async createRule(input: {
    name: string;
    category_id: string;
    match_field: 'description' | 'merchant_name' | 'any';
    match_operator: 'equals' | 'contains' | 'starts_with' | 'regex';
    match_value: string;
    priority?: number;
  }): Promise<void> {
    if (this.isDemoMode) {
      const rule: CategorizationRule = {
        id: generateUuidV7(),
        name: input.name,
        category_id: input.category_id,
        match_field: input.match_field,
        match_operator: input.match_operator,
        match_value: input.match_value,
        priority: input.priority ?? 50,
        is_active: true
      };
      this.rules = [rule, ...this.rules];
      toast.success('Regra automática criada', { description: rule.name });
      return;
    }

    const created = await apiClient.createRule(input);
    this.rules = [created, ...this.rules];
    toast.success('Regra automática criada', { description: created.name });
  }

  async deleteRule(ruleId: string): Promise<void> {
    const prev = this.rules;
    this.rules = this.rules.filter((r) => r.id !== ruleId);
    if (this.isDemoMode) {
      toast.info('Regra removida', {
        action: { label: 'Desfazer', onClick: () => (this.rules = prev) }
      });
      return;
    }
    try {
      await apiClient.deleteRule(ruleId);
      toast.info('Regra removida');
    } catch (err) {
      this.rules = prev;
      toast.error('Erro ao remover regra', err instanceof ApiError ? err.problem.detail : undefined);
    }
  }

  async createCategory(input: {
    name: string;
    kind: 'expense' | 'income';
    parent_id: string | null;
    icon: string;
    color: string;
  }): Promise<void> {
    if (this.isDemoMode) {
      const created: Category = {
        id: generateUuidV7(),
        name: input.name,
        kind: input.kind,
        parent_id: input.parent_id,
        level: input.parent_id ? 2 : 1,
        icon: input.icon,
        color: input.color
      };
      this.categories = [...this.categories, created];
      toast.success('Categoria criada', { description: created.name });
      return;
    }

    const created = await apiClient.createCategory(input);
    this.categories = [...this.categories, created];
    toast.success('Categoria criada', { description: created.name });
  }

  async createBudget(input: {
    name: string;
    category_id: string | null;
    limit_cents: number;
  }): Promise<void> {
    if (this.isDemoMode) {
      this.demoBudgetSpecs = [
        ...this.demoBudgetSpecs,
        {
          id: generateUuidV7(),
          name: input.name,
          category_id: input.category_id,
          limit_cents: input.limit_cents
        }
      ];
      this.recomputeDemoBudgets();
      toast.success('Orçamento criado', { description: input.name });
      return;
    }

    const created = await apiClient.createBudget({
      name: input.name,
      category_id: input.category_id,
      period_type: 'monthly',
      limit_cents: input.limit_cents,
      currency: this.user?.default_currency ?? DEFAULT_CURRENCY
    });
    this.budgets = [...this.budgets, created];
    toast.success('Orçamento criado', { description: created.name });
  }
}

export const app = new AppStore();
