import { browser } from '$app/environment';
import { goto } from '$app/navigation';
import { env } from '$env/dynamic/public';
import {
  DEFAULT_CURRENCY,
  formatCents,
  generateUuidV7,
  normalizeDescription,
  parseDecimalToCents,
  type CategorizationSource,
  type CopilotCitation,
  type CopilotSseEvent,
  type TransactionDraft
} from '@fin4ncy/shared';
import { ApiError, apiClient, setAccessToken, setOnAuthLost } from '$lib/api/client';
import type {
  Account,
  AiConversation,
  AiMessage,
  AnalyticsSummary,
  BudgetWithProgress,
  CategorizationRule,
  Category,
  CategoryBreakdownItem,
  CreateTransactionInput,
  ImportJob,
  SuggestedRule,
  Transaction,
  UserProfile
} from '$lib/api/types';
import {
  currentMonthKey,
  getMonthDateRange,
  shiftMonthKey,
  shouldRestoreDemoMode,
  toDateKey
} from '$lib/utils';
import {
  computeDemoBudgets,
  createDemoTransactions,
  DEMO_ACCOUNTS,
  DEMO_BUDGET_SPECS,
  DEMO_CATEGORIES,
  DEMO_RULES,
  DEMO_USER
} from './demo-data';
import { outbox } from './outbox.svelte';
import { toast } from './toast.svelte';

const DEMO_STORAGE_KEY = 'fin4ncy:demo-mode';

export interface TransactionFilters {
  q?: string;
  type?: 'expense' | 'income';
  needs_review?: boolean;
}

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
  transactionsNextCursor = $state<string | null>(null);
  loadingTransactions = $state(false);
  loadingMoreTransactions = $state(false);
  transactionFilters = $state<TransactionFilters>({});
  apiSummary = $state<AnalyticsSummary | null>(null);
  apiCategoryBreakdown = $state<CategoryBreakdownItem[] | null>(null);
  rules = $state<CategorizationRule[]>([]);
  budgets = $state<BudgetWithProgress[]>([]);
  conversations = $state<AiConversation[]>([]);
  private demoMessages = new Map<string, AiMessage[]>();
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
    if (!this.isDemoMode && this.apiSummary) {
      return this.apiSummary;
    }

    const totalBalance = this.accounts.reduce((acc, a) => acc + a.cached_balance_cents, 0);
    let income = 0;
    let expense = 0;
    let needsReview = 0;

    for (const tx of this.transactions) {
      if (tx.status === 'voided') continue;
      if (!toDateKey(tx.occurred_at).startsWith(this.selectedMonth)) continue;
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
    if (!this.isDemoMode && this.apiCategoryBreakdown !== null) {
      return this.apiCategoryBreakdown.slice(0, 5);
    }

    const totals = new Map<string, { cents: number; count: number }>();
    let grandTotal = 0;

    for (const tx of this.transactions) {
      if (tx.type !== 'expense' || tx.status === 'voided') continue;
      if (!toDateKey(tx.occurred_at).startsWith(this.selectedMonth)) continue;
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
      [/\b(uber|99app|99pop|99\s*taxi|taxi|estacionamento)\b/i, 'cat-transport-app', 0.91],
      [/posto|gasolina|combustivel|shell|ipiranga/i, 'cat-transport-fuel', 0.9],
      [/netflix|spotify|cinema|disney|prime/i, 'cat-leisure-stream', 0.86],
      [/vivo|claro|tim|energia|aluguel|condominio/i, 'cat-home-bills', 0.88],
      [/salario|pagamento|freela|pix recebido/i, 'cat-income-salary', 0.88]
    ];

    for (const [regex, catId, score] of heuristics) {
      if (regex.test(description) && this.categoryMap.has(catId)) {
        return { categoryId: catId, source: 'rule', confidence: score };
      }
    }
    return null;
  }

  async handleAuthLost(): Promise<void> {
    if (this.isDemoMode) return;
    const hadSession = this.user !== null;
    setAccessToken(null);
    // Preserva a fila offline em IndexedDB quando a sessão expira (pausa sem apagar);
    // somente logout() explícito limpa o outbox.
    outbox.setActiveUserId(null);
    outbox.setPaused(true);
    this.clearDomainState();
    if (browser && hadSession) {
      toast.error('Sessão expirada', 'Faça login novamente para continuar.');
    }
    if (browser) {
      const path = typeof window !== 'undefined' ? window.location.pathname : '';
      if (!path.startsWith('/login') && !path.startsWith('/register')) {
        void goto('/login');
      }
    }
  }

  private clearDomainState(): void {
    this.user = null;
    this.isDemoMode = false;
    this.accounts = [];
    this.categories = [];
    this.transactions = [];
    this.transactionsNextCursor = null;
    this.loadingTransactions = false;
    this.loadingMoreTransactions = false;
    this.transactionFilters = {};
    this.apiSummary = null;
    this.apiCategoryBreakdown = null;
    this.rules = [];
    this.budgets = [];
    this.suggestedRuleBanner = null;
  }

  async bootstrap(): Promise<void> {
    if (this.bootstrapped || !browser) return;
    this.loading = true;

    setOnAuthLost(() => {
      void this.handleAuthLost();
    });

    const rawDemoFlag = localStorage.getItem(DEMO_STORAGE_KEY);
    const isDemoStored = shouldRestoreDemoMode({
      storedFlag: rawDemoFlag,
      publicEnableDemo: env.PUBLIC_ENABLE_DEMO,
      isDev: import.meta.env.DEV
    });
    if (rawDemoFlag === '1' && !isDemoStored) {
      localStorage.removeItem(DEMO_STORAGE_KEY);
    }
    if (isDemoStored) {
      outbox.setPaused(true);
    }

    void outbox.init(async (entry) => {
      if (this.isDemoMode) {
        throw new Error('Outbox paused in Demo mode');
      }
      await apiClient.createTransaction(entry.payload, entry.idempotency_key);
      await this.refreshAllFromApi();
    });

    try {
      if (isDemoStored) {
        this.loadDemoDataset();
        return;
      }

      const me = await apiClient.me();
      this.user = me;
      this.isDemoMode = false;
      outbox.setPaused(false);
      outbox.setActiveUserId(me.id);
      await this.refreshAllFromApi();
      void outbox.syncAll();
    } catch {
      // Sem sessão ativa: mantém desautenticado (usuário escolhe Login ou Demo)
      this.user = null;
    } finally {
      this.loading = false;
      this.bootstrapped = true;
    }
  }

  enterDemoMode(): void {
    outbox.setPaused(true);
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
    this.transactionsNextCursor = null;
    this.apiSummary = null;
    this.apiCategoryBreakdown = null;
    this.accounts = DEMO_ACCOUNTS.map((a) => ({ ...a }));
    this.categories = DEMO_CATEGORIES.map((c) => ({ ...c }));
    this.transactions = createDemoTransactions();
    this.rules = DEMO_RULES.map((r) => ({ ...r }));
    this.demoBudgetSpecs = DEMO_BUDGET_SPECS.map((b) => ({ ...b }));
    const demoConvId = '01950000-0000-7000-8000-000000009001';
    this.conversations = [
      {
        id: demoConvId,
        title: 'Resumo financeiro do mês',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      }
    ];
    this.demoMessages.set(demoConvId, [
      {
        id: '01950000-0000-7000-8000-000000009002',
        conversation_id: demoConvId,
        role: 'assistant',
        content:
          'Olá! Sou o Copiloto do fin4ncy. Pergunte sobre seus gastos por categoria, compare meses ou acompanhe seus orçamentos — todas as contas são 100% determinísticas.',
        created_at: new Date().toISOString()
      }
    ]);
    this.recomputeDemoBudgets();
  }

  private recomputeDemoBudgets(): void {
    this.budgets = computeDemoBudgets(this.demoBudgetSpecs, this.transactions, this.categories);
  }

  private applyCategoryBreakdown(
    items: CategoryBreakdownItem[],
    categoriesList: Category[] = this.categories
  ): void {
    const catById = new Map(categoriesList.map((c) => [c.id, c]));
    this.apiCategoryBreakdown = items.map((item) => {
      const cat = item.category_id ? catById.get(item.category_id) : undefined;
      return {
        ...item,
        color: cat?.color ?? item.color ?? '#64748B',
        icon: cat?.icon ?? item.icon ?? 'tag'
      };
    });
  }

  async refreshDashboardAnalytics(): Promise<void> {
    if (this.isDemoMode) {
      this.recomputeDemoBudgets();
      return;
    }
    const { dateFrom, dateTo } = getMonthDateRange(this.selectedMonth);
    const [accounts, budgets, summary, byCategory] = await Promise.all([
      apiClient.listAccounts(),
      apiClient.listBudgets(this.selectedMonth),
      apiClient.getSummary(dateFrom, dateTo),
      apiClient.getByCategory(dateFrom, dateTo, 'expense')
    ]);
    this.accounts = accounts;
    this.budgets = budgets;
    this.apiSummary = summary;
    this.applyCategoryBreakdown(byCategory);
  }

  async setSelectedMonth(monthKey: string): Promise<void> {
    this.selectedMonth = monthKey;
    if (this.isDemoMode) {
      this.recomputeDemoBudgets();
      return;
    }
    const { dateFrom, dateTo } = getMonthDateRange(monthKey);
    const [summary, byCategory, budgets] = await Promise.all([
      apiClient.getSummary(dateFrom, dateTo),
      apiClient.getByCategory(dateFrom, dateTo, 'expense'),
      apiClient.listBudgets(monthKey)
    ]);
    this.apiSummary = summary;
    this.applyCategoryBreakdown(byCategory);
    this.budgets = budgets;
  }

  async shiftSelectedMonth(deltaMonths: number): Promise<void> {
    await this.setSelectedMonth(shiftMonthKey(this.selectedMonth, deltaMonths));
  }

  async fetchTransactions(filters?: TransactionFilters): Promise<void> {
    if (filters !== undefined) {
      this.transactionFilters = filters;
    }
    if (this.isDemoMode) return;
    this.loadingTransactions = true;
    try {
      const txPage = await apiClient.listTransactions({
        limit: 100,
        ...this.transactionFilters
      });
      this.transactions = txPage.data;
      this.transactionsNextCursor = txPage.next_cursor ?? null;
    } finally {
      this.loadingTransactions = false;
    }
  }

  async refreshAllFromApi(): Promise<void> {
    if (this.isDemoMode) {
      this.recomputeDemoBudgets();
      return;
    }
    const { dateFrom, dateTo } = getMonthDateRange(this.selectedMonth);
    const [accounts, categories, txPage, rules, budgets, summary, byCategory] = await Promise.all([
      apiClient.listAccounts(),
      apiClient.listCategories(),
      apiClient.listTransactions({ limit: 100, ...this.transactionFilters }),
      apiClient.listRules(),
      apiClient.listBudgets(this.selectedMonth),
      apiClient.getSummary(dateFrom, dateTo),
      apiClient.getByCategory(dateFrom, dateTo, 'expense')
    ]);
    this.accounts = accounts;
    this.categories = categories;
    this.transactions = txPage.data;
    this.transactionsNextCursor = txPage.next_cursor ?? null;
    this.rules = rules;
    this.budgets = budgets;
    this.apiSummary = summary;
    this.applyCategoryBreakdown(byCategory, categories);
  }

  async loadMoreTransactions(): Promise<void> {
    if (this.isDemoMode || !this.transactionsNextCursor || this.loadingMoreTransactions) {
      return;
    }
    this.loadingMoreTransactions = true;
    try {
      const nextPage = await apiClient.listTransactions({
        limit: 100,
        cursor: this.transactionsNextCursor,
        ...this.transactionFilters
      });
      const existingIds = new Set(this.transactions.map((t) => t.id));
      const appended = nextPage.data.filter((t) => !existingIds.has(t.id));
      this.transactions = [...this.transactions, ...appended];
      this.transactionsNextCursor = nextPage.next_cursor ?? null;
    } finally {
      this.loadingMoreTransactions = false;
    }
  }

  async login(email: string, password: string): Promise<void> {
    this.loading = true;
    try {
      const auth = await apiClient.login({ email, password });
      this.user = auth.user;
      this.isDemoMode = false;
      outbox.setPaused(false);
      outbox.setActiveUserId(auth.user.id);
      if (browser) localStorage.removeItem(DEMO_STORAGE_KEY);
      await this.refreshAllFromApi();
      void outbox.syncAll();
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
      outbox.setPaused(false);
      outbox.setActiveUserId(auth.user.id);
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
    const wasDemo = this.isDemoMode;
    if (!wasDemo) {
      try {
        await apiClient.logout();
      } catch {
        // ignore logout error
      }
      await outbox.clear();
      outbox.setActiveUserId(null);
    } else {
      // Ao sair do Modo Demo, preservar a fila real em IndexedDB intacta
      outbox.setPaused(false);
    }
    setAccessToken(null);
    if (browser) localStorage.removeItem(DEMO_STORAGE_KEY);
    this.clearDomainState();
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

    if (!outbox.isOnline) {
      await outbox.enqueue(input, idempotencyKey, this.user?.id ?? null);
      toast.info('Salvo offline na fila', {
        description: 'Será sincronizado automaticamente quando a conexão voltar.'
      });
      return;
    }

    try {
      const saved = await apiClient.createTransaction(input, idempotencyKey);
      this.transactions = this.transactions.map((t) => (t.id === optimisticTx.id ? saved : t));
      toast.success('Lançamento salvo', {
        description: saved.description
      });
      // Preserva paginação e filtros já carregados no Extrato, atualizando saldos e analytics
      void this.refreshDashboardAnalytics();
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'NETWORK_ERROR') {
        await outbox.enqueue(input, idempotencyKey, this.user?.id ?? null);
        toast.info('Sem conexão — salvo na fila offline', {
          description: 'O lançamento será enviado automaticamente ao reconectar.'
        });
        return;
      }
      this.transactions = prevTransactions;
      this.accounts = prevAccounts;
      const msg = err instanceof ApiError ? err.problem.detail : 'Erro ao salvar lançamento.';
      toast.error('Falha ao salvar lançamento', msg);
      throw err;
    }
  }

  async syncOutboxNow(): Promise<void> {
    if (this.isDemoMode) {
      toast.info('Modo Demo ativo', {
        description: 'A fila offline real permanece intacta até você entrar na sua conta.'
      });
      return;
    }
    const res = await outbox.syncAll(async (entry) => {
      await apiClient.createTransaction(entry.payload, entry.idempotency_key);
    });
    if (res.synced > 0) {
      await this.refreshAllFromApi();
      toast.success(`${res.synced} lançamento(s) sincronizado(s)!`);
    } else if (res.failed > 0) {
      toast.error('Falha ao sincronizar fila', 'Verifique sua conexão e tente novamente.');
    }
  }

  // ---- Phase 2: Multimodal Parsing (Text, Voice & Receipt OCR) ----

  private parseNaturalTextLocally(text: string, accountId?: string | null): TransactionDraft {
    const lower = text.toLowerCase();
    const isIncome = /\b(recebi|salario|salário|freela|ganhei|pix recebido)\b/i.test(lower);
    const isTransfer = /\b(transferi|transferencia|transferência)\b/i.test(lower);
    const type = isTransfer ? 'transfer' : isIncome ? 'income' : 'expense';

    // Extrai valor monetário em centavos inteiros
    const amountMatch = text.match(/(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2})?)/i);
    let amountCents = 0;
    if (amountMatch?.[1]) {
      try {
        amountCents = Math.abs(parseDecimalToCents(amountMatch[1]));
      } catch {
        amountCents = 0;
      }
    }

    // Data relativa (ontem / anteontem / hoje)
    const date = new Date();
    if (/\bontem\b/i.test(lower)) date.setDate(date.getDate() - 1);
    else if (/\banteontem\b/i.test(lower)) date.setDate(date.getDate() - 2);

    // Resolve conta por pista (crédito / cartão / débito / pix)
    let resolvedAccountId = accountId ?? null;
    if (!resolvedAccountId) {
      if (/\b(credito|crédito|cartao|cartão)\b/i.test(lower)) {
        resolvedAccountId =
          this.accounts.find((a) => a.type === 'credit_card')?.id ?? this.accounts[0]?.id ?? null;
      } else {
        resolvedAccountId =
          this.accounts.find((a) => a.type === 'checking')?.id ?? this.accounts[0]?.id ?? null;
      }
    }

    // Limpa palavras auxiliares para descrição legível
    const cleaned = text
      .replace(/(?:r\$\s*)?\d{1,3}(?:\.\d{3})*(?:,\d{1,2})|\d+(?:[.,]\d{1,2})?/gi, '')
      .replace(/\b(gastei|paguei|comprei|recebi|no|na|nos|nas|de|do|da|em|com|ontem|hoje|anteontem|credito|crédito|debito|débito|cartao|cartão|reais|real)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const description = cleaned
      ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1)
      : text.trim().slice(0, 60);

    const suggestion = type === 'transfer' ? null : this.suggestCategoryLocally(text);
    const uncertainFields: string[] = [];
    if (amountCents <= 0) uncertainFields.push('amount_cents');
    if (!suggestion) uncertainFields.push('category_id');
    if (!resolvedAccountId) uncertainFields.push('account_id');

    const overallConfidence =
      uncertainFields.length === 0
        ? Math.min(0.95, suggestion?.confidence ?? 0.9)
        : Math.max(0.45, 0.85 - uncertainFields.length * 0.2);

    return {
      description,
      merchant_name: description.split(' ').slice(0, 2).join(' '),
      amount_cents: amountCents,
      currency: this.user?.default_currency ?? DEFAULT_CURRENCY,
      type,
      occurred_at: date.toISOString(),
      account_id: resolvedAccountId,
      category_id: suggestion?.categoryId ?? null,
      confidence_score: suggestion?.confidence ?? null,
      categorization_source: suggestion?.source ?? 'uncategorized',
      overall_confidence: overallConfidence,
      uncertain_fields: uncertainFields,
      raw_input: text
    };
  }

  async parseNaturalText(text: string, accountId?: string | null): Promise<TransactionDraft> {
    if (this.isDemoMode) {
      return this.parseNaturalTextLocally(text, accountId);
    }
    try {
      return await apiClient.parseTransactionText({ text, account_id: accountId ?? null });
    } catch (err) {
      if (err instanceof ApiError && err.problem.code === 'NETWORK_ERROR') {
        return this.parseNaturalTextLocally(text, accountId);
      }
      throw err;
    }
  }

  async parseVoiceAudio(audio: Blob, accountId?: string | null): Promise<TransactionDraft> {
    if (this.isDemoMode) {
      await new Promise((r) => setTimeout(r, 450));
      return this.parseNaturalTextLocally(
        'Paguei 64,90 na farmácia no crédito hoje',
        accountId
      );
    }
    return apiClient.parseTransactionAudio(audio, { account_id: accountId ?? null });
  }

  async uploadAndPollReceipt(
    file: Blob,
    filename: string,
    onStatus?: (status: ImportJob['status']) => void
  ): Promise<ImportJob> {
    if (this.isDemoMode) {
      onStatus?.('processing');
      await new Promise((r) => setTimeout(r, 650));
      const draft = this.parseNaturalTextLocally('Supermercado Pão de Açúcar 184,50 hoje');
      const job: ImportJob = {
        id: generateUuidV7(),
        job_type: 'receipt',
        status: 'ready_for_review',
        file_name: filename,
        extracted_drafts: [draft],
        created_at: new Date().toISOString()
      };
      onStatus?.('ready_for_review');
      return job;
    }

    let job = await apiClient.uploadReceipt(file, { filename });
    onStatus?.(job.status);

    let attempts = 0;
    while ((job.status === 'pending' || job.status === 'processing') && attempts < 20) {
      await new Promise((r) => setTimeout(r, 900));
      job = await apiClient.getImportJob(job.id);
      onStatus?.(job.status);
      attempts += 1;
    }

    return job;
  }

  async confirmReceiptImport(
    importId: string,
    drafts: TransactionDraft[],
    accountId?: string | null
  ): Promise<void> {
    if (this.isDemoMode) {
      for (const draft of drafts) {
        await this.createTransaction({
          account_id: accountId ?? draft.account_id ?? this.accounts[0]?.id ?? '',
          category_id: draft.category_id ?? null,
          type: draft.type,
          amount_cents: draft.amount_cents,
          currency: draft.currency,
          description: draft.description,
          merchant_name: draft.merchant_name ?? null,
          occurred_at: draft.occurred_at
        });
      }
      return;
    }

    await apiClient.confirmImportJob(importId, { drafts, account_id: accountId ?? null });
    await this.refreshAllFromApi();
    toast.success('Recibo confirmado e lançado no extrato!');
  }

  // ---- Phase 2: AI Copilot (SSE Streaming + Demo Fallback) ----

  async loadConversations(): Promise<AiConversation[]> {
    if (this.isDemoMode) {
      return this.conversations;
    }
    const list = await apiClient.listConversations();
    this.conversations = list;
    return list;
  }

  async createConversation(title?: string): Promise<AiConversation> {
    if (this.isDemoMode) {
      const conv: AiConversation = {
        id: generateUuidV7(),
        title: title?.trim() || 'Nova conversa',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      };
      this.conversations = [conv, ...this.conversations];
      this.demoMessages.set(conv.id, []);
      return conv;
    }
    const conv = await apiClient.createConversation(title);
    this.conversations = [conv, ...this.conversations];
    return conv;
  }

  async loadConversationMessages(conversationId: string): Promise<AiMessage[]> {
    if (this.isDemoMode) {
      return this.demoMessages.get(conversationId) ?? [];
    }
    return apiClient.listConversationMessages(conversationId);
  }

  async sendCopilotMessage(
    conversationId: string,
    content: string,
    onEvent: (event: CopilotSseEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    if (!this.isDemoMode) {
      await apiClient.streamConversationMessage(conversationId, content, onEvent, signal);
      return;
    }

    // Simulação determinística fiel ao protocolo SSE em Modo Demo
    const q = content.toLowerCase();
    const isBudget = /orçamento|orcamento|limite/i.test(q);
    const isCompare = /compare|comparar|anterior|passado/i.test(q);
    const toolName = isBudget
      ? 'get_budget_status'
      : isCompare
        ? 'compare_months'
        : 'get_spending_by_category';

    const userMsg: AiMessage = {
      id: generateUuidV7(),
      conversation_id: conversationId,
      role: 'user',
      content,
      created_at: new Date().toISOString()
    };
    const existing = this.demoMessages.get(conversationId) ?? [];
    this.demoMessages.set(conversationId, [...existing, userMsg]);

    const toolId = generateUuidV7();
    onEvent({ event: 'tool_call', data: { id: toolId, name: toolName, arguments: { month: this.selectedMonth } } });
    await new Promise((r) => setTimeout(r, 320));
    if (signal?.aborted) return;

    onEvent({
      event: 'tool_result',
      data: { id: toolId, name: toolName, summary: 'Consulta SQL determinística concluída', ok: true }
    });

    const currency = this.summary.currency;
    let replyText = '';
    let citedTxs: Transaction[] = [];

    if (isBudget) {
      const lines = this.budgets.map(
        (b) =>
          `• ${b.name}: ${formatCents(b.spent_cents, currency)} de ${formatCents(b.limit_cents, currency)} (${b.percentage_used}%)`
      );
      replyText = `Aqui está o status atual dos seus orçamentos:\n\n${lines.join('\n')}\n\nTodos os cálculos foram agregados diretamente dos seus lançamentos.`;
      citedTxs = this.transactions.filter((t) => t.type === 'expense').slice(0, 3);
    } else if (isCompare) {
      const currentExp = this.summary.expense_cents;
      const prevExp = Math.round(currentExp * 1.12);
      const diff = prevExp - currentExp;
      replyText = `Neste mês você registrou ${formatCents(currentExp, currency)} em despesas contra ${formatCents(prevExp, currency)} no mês anterior — uma redução estimada de ${formatCents(diff, currency)} (-10,7%).\n\nReceitas acumuladas: ${formatCents(this.summary.income_cents, currency)} (saldo líquido positivo de ${formatCents(this.summary.net_cents, currency)}).`;
      citedTxs = this.transactions.filter((t) => t.type === 'expense').slice(0, 3);
    } else {
      const foodCat = this.topExpenseCategories.find((c) => /alimenta/i.test(c.category_name)) ?? this.topExpenseCategories[0];
      if (foodCat) {
        replyText = `Sua maior categoria de despesa no período é **${foodCat.category_name}**, somando ${formatCents(foodCat.total_cents, currency)} (${foodCat.percentage}% do total de ${formatCents(this.summary.expense_cents, currency)} em despesas).\n\nAbaixo estão os lançamentos citados que compõem esse valor:`;
      } else {
        replyText = `Você totaliza ${formatCents(this.summary.expense_cents, currency)} em despesas e ${formatCents(this.summary.income_cents, currency)} em receitas no mês.`;
      }
      citedTxs = this.transactions.filter((t) => t.type === 'expense').slice(0, 4);
    }

    const tokens = replyText.split(/(\s+)/);
    for (const chunk of tokens) {
      if (signal?.aborted) return;
      onEvent({ event: 'token', data: { delta: chunk } });
      await new Promise((r) => setTimeout(r, 18));
    }

    const citations: CopilotCitation[] = citedTxs.map((tx) => ({
      transaction_id: tx.id,
      description: tx.description,
      amount_cents: tx.amount_cents,
      occurred_at: tx.occurred_at,
      category_name: this.getCategoryLabel(tx.category_id)
    }));

    if (citations.length > 0) {
      onEvent({ event: 'citations', data: { citations } });
    }

    const assistantMsgId = generateUuidV7();
    this.demoMessages.set(conversationId, [
      ...(this.demoMessages.get(conversationId) ?? []),
      {
        id: assistantMsgId,
        conversation_id: conversationId,
        role: 'assistant',
        content: replyText,
        citations,
        tool_calls: [{ id: toolId, name: toolName, ok: true }],
        model: 'DeepSeek-V4.1-Flash-1017 (demo)',
        created_at: new Date().toISOString()
      }
    ]);

    onEvent({
      event: 'done',
      data: {
        message_id: assistantMsgId,
        conversation_id: conversationId,
        model: 'DeepSeek-V4.1-Flash-1017 (demo)'
      }
    });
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

    const canRevert = this.isDemoMode || previousSnapshot.category_id !== null;

    const revert = () => {
      if (!canRevert) return;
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
        ...(canRevert ? { action: { label: 'Desfazer', onClick: revert } } : {})
      });
      const { dateFrom, dateTo } = getMonthDateRange(this.selectedMonth);
      void Promise.all([
        apiClient.listBudgets(this.selectedMonth).then((b) => (this.budgets = b)),
        apiClient.getSummary(dateFrom, dateTo).then((s) => (this.apiSummary = s)),
        apiClient.getByCategory(dateFrom, dateTo, 'expense').then((items) => {
          this.apiCategoryBreakdown = items.map((item) => {
            const cat = item.category_id ? this.categoryMap.get(item.category_id) : undefined;
            return {
              ...item,
              color: cat?.color ?? item.color ?? '#64748B',
              icon: cat?.icon ?? item.icon ?? 'tag'
            };
          });
        })
      ]);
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
