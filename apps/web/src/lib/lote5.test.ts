import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateTransactionInput, Transaction } from '$lib/api/types';

// Mock SvelteKit modules that aren't available in Node Vitest runtime
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    account_id: 'acc-1',
    category_id: 'cat-food',
    type: 'expense',
    status: 'posted',
    amount_cents: 5000,
    currency: 'BRL',
    description: 'Supermercado',
    occurred_at: '2026-12-03T15:00:00.000Z',
    categorization_source: 'rule',
    confidence_score: 1,
    needs_review: false,
    ...overrides
  };
}

function makePayload(overrides: Partial<CreateTransactionInput> = {}): CreateTransactionInput {
  return {
    account_id: 'acc-1',
    category_id: 'cat-food',
    type: 'expense',
    amount_cents: 2500,
    currency: 'BRL',
    description: 'Café',
    occurred_at: '2026-12-03T15:00:00.000Z',
    ...overrides
  };
}

describe('Lote 5 — Frontend fixes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // Minimal localStorage stub for Node environment
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear()
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Item 31 & 32: logout clears outbox for real accounts, but Demo mode never clears or drains real outbox', async () => {
    const { app } = await import('$lib/stores/app.svelte');
    const { outbox } = await import('$lib/stores/outbox.svelte');
    const { apiClient } = await import('$lib/api/client');

    vi.spyOn(apiClient, 'logout').mockResolvedValue(undefined);
    await outbox.clear();

    // Real user enqueues offline entry
    app.user = {
      id: 'user-real-1',
      email: 'real@fin4ncy.app',
      name: 'Real User',
      default_currency: 'BRL',
      ai_confidence_threshold: 0.85
    };
    app.isDemoMode = false;
    outbox.setActiveUserId('user-real-1');
    await outbox.enqueue(makePayload({ description: 'Pendente real' }), 'real-key-1', 'user-real-1');
    expect(outbox.pendingCount).toBe(1);

    // Entering Demo mode + clicking syncOutboxNow + exiting Demo mode must NOT erase real outbox
    app.enterDemoMode();
    expect(app.isDemoMode).toBe(true);
    await app.syncOutboxNow();
    expect(outbox.pendingCount).toBe(1);

    await app.logout(); // exiting demo mode
    expect(outbox.pendingCount).toBe(1);

    // Now logout as a real authenticated user MUST clear outbox
    app.user = {
      id: 'user-real-1',
      email: 'real@fin4ncy.app',
      name: 'Real User',
      default_currency: 'BRL',
      ai_confidence_threshold: 0.85
    };
    app.isDemoMode = false;
    await app.logout();
    expect(outbox.pendingCount).toBe(0);
  });

  it('Item 34: client.ts fires onAuthLost callback when /auth/refresh fails after 401', async () => {
    const { apiClient, setAccessToken, setOnAuthLost } = await import('$lib/api/client');
    const onAuthLost = vi.fn();
    setOnAuthLost(onAuthLost);
    setAccessToken('expired-token');

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ title: 'Unauthorized', status: 401, detail: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ title: 'Unauthorized', status: 401, detail: 'Refresh invalid' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(apiClient.listAccounts()).rejects.toThrow();
    expect(onAuthLost).toHaveBeenCalledTimes(1);

    setOnAuthLost(null);
  });

  it('Item 35: saves transactionsNextCursor and loads more transactions with cursor pagination', async () => {
    const { app } = await import('$lib/stores/app.svelte');
    const { apiClient } = await import('$lib/api/client');

    app.isDemoMode = false;
    vi.spyOn(apiClient, 'listAccounts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'listCategories').mockResolvedValue([]);
    vi.spyOn(apiClient, 'listRules').mockResolvedValue([]);
    vi.spyOn(apiClient, 'listBudgets').mockResolvedValue([]);
    vi.spyOn(apiClient, 'getSummary').mockResolvedValue({
      currency: 'BRL',
      total_balance_cents: 0,
      income_cents: 0,
      expense_cents: 0,
      net_cents: 0,
      needs_review_count: 0
    });
    vi.spyOn(apiClient, 'getByCategory').mockResolvedValue([]);

    const listTxSpy = vi
      .spyOn(apiClient, 'listTransactions')
      .mockResolvedValueOnce({
        data: [makeTx({ id: 'tx-1', description: 'Primeira' })],
        next_cursor: 'cursor-page-2'
      })
      .mockResolvedValueOnce({
        data: [
          makeTx({ id: 'tx-1', description: 'Primeira' }),
          makeTx({ id: 'tx-2', description: 'Segunda' })
        ],
        next_cursor: null
      });

    await app.refreshAllFromApi();
    expect(app.transactionsNextCursor).toBe('cursor-page-2');
    expect(app.transactions.map((t) => t.id)).toEqual(['tx-1']);

    await app.loadMoreTransactions();
    expect(listTxSpy).toHaveBeenLastCalledWith({ limit: 100, cursor: 'cursor-page-2' });
    expect(app.transactions.map((t) => t.id)).toEqual(['tx-1', 'tx-2']);
    expect(app.transactionsNextCursor).toBeNull();
  });

  it('Item 36: Dashboard summary and topExpenseCategories use backend SQL analytics in API mode', async () => {
    const { app } = await import('$lib/stores/app.svelte');
    const { apiClient } = await import('$lib/api/client');

    app.isDemoMode = false;
    app.selectedMonth = '2026-12';
    vi.spyOn(apiClient, 'listAccounts').mockResolvedValue([]);
    vi.spyOn(apiClient, 'listCategories').mockResolvedValue([
      {
        id: 'cat-food',
        name: 'Alimentação',
        kind: 'expense',
        parent_id: null,
        level: 1,
        icon: 'utensils',
        color: '#F97316'
      }
    ]);
    vi.spyOn(apiClient, 'listTransactions').mockResolvedValue({
      data: [makeTx({ id: 'old-tx', amount_cents: 999999, occurred_at: '2025-01-10T12:00:00.000Z' })],
      next_cursor: null
    });
    vi.spyOn(apiClient, 'listRules').mockResolvedValue([]);
    vi.spyOn(apiClient, 'listBudgets').mockResolvedValue([]);
    vi.spyOn(apiClient, 'getSummary').mockResolvedValue({
      currency: 'BRL',
      total_balance_cents: 150000,
      income_cents: 800000,
      expense_cents: 250000,
      net_cents: 550000,
      needs_review_count: 3
    });
    vi.spyOn(apiClient, 'getByCategory').mockResolvedValue([
      {
        category_id: 'cat-food',
        category_name: 'Alimentação',
        color: '#F97316',
        icon: 'utensils',
        total_cents: 120000,
        percentage: 48,
        transaction_count: 12
      }
    ]);

    await app.refreshAllFromApi();

    expect(app.summary.income_cents).toBe(800000);
    expect(app.summary.expense_cents).toBe(250000);
    expect(app.summary.total_balance_cents).toBe(150000);
    expect(app.summary.needs_review_count).toBe(3);
    expect(app.topExpenseCategories).toHaveLength(1);
    expect(app.topExpenseCategories[0]?.total_cents).toBe(120000);
  });

  it('Item 37: regex does not match numeric prices with 99 and local heuristic uses rule source (not ai_llm)', async () => {
    const { app } = await import('$lib/stores/app.svelte');
    app.enterDemoMode();

    // Must NOT match transport for numeric values containing "99"
    const numericPrice = app.suggestCategoryLocally('Compra loja 19,99');
    expect(numericPrice?.categoryId).not.toBe('cat-transport-app');

    const numeric99 = app.suggestCategoryLocally('Item 99,00');
    expect(numeric99?.categoryId).not.toBe('cat-transport-app');

    // Must match real transport apps and NOT claim ai_llm
    const uber = app.suggestCategoryLocally('Uber para o aeroporto');
    expect(uber?.categoryId).toBe('cat-transport-app');
    expect(uber?.source).toBe('rule');

    const pop99 = app.suggestCategoryLocally('Corrida 99pop centro');
    expect(pop99?.categoryId).toBe('cat-transport-app');
    expect(pop99?.source).toBe('rule');
  });

  it('Item 37: formatLocalDate uses local calendar date instead of UTC toISOString', async () => {
    const { formatLocalDate, getMonthDateRange } = await import('$lib/utils');
    // Construct a local date late at night (23:30 local time)
    const lateLocal = new Date(2026, 11, 4, 23, 30, 0);
    expect(formatLocalDate(lateLocal)).toBe('2026-12-04');

    expect(getMonthDateRange('2026-02')).toEqual({
      dateFrom: '2026-02-01',
      dateTo: '2026-02-28'
    });
    expect(getMonthDateRange('2026-12')).toEqual({
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31'
    });
  });

  it('Item 37: recategorizeTransaction in API mode omits Desfazer action when previous category was null', async () => {
    const { app } = await import('$lib/stores/app.svelte');
    const { apiClient } = await import('$lib/api/client');
    const { toast } = await import('$lib/stores/toast.svelte');

    app.isDemoMode = false;
    app.categories = [
      {
        id: 'cat-food',
        name: 'Alimentação',
        kind: 'expense',
        parent_id: null,
        level: 1,
        icon: 'utensils',
        color: '#F97316'
      }
    ];
    const uncategorizedTx = makeTx({ id: 'tx-null-cat', category_id: null, categorization_source: 'uncategorized' });
    app.transactions = [uncategorizedTx];

    vi.spyOn(apiClient, 'recategorizeTransaction').mockResolvedValue({
      transaction: { ...uncategorizedTx, category_id: 'cat-food', categorization_source: 'user' },
      suggested_rule: null
    });
    vi.spyOn(apiClient, 'listBudgets').mockResolvedValue([]);
    vi.spyOn(apiClient, 'getSummary').mockResolvedValue({
      currency: 'BRL',
      total_balance_cents: 0,
      income_cents: 0,
      expense_cents: 0,
      net_cents: 0,
      needs_review_count: 0
    });
    vi.spyOn(apiClient, 'getByCategory').mockResolvedValue([]);
    const toastSpy = vi.spyOn(toast, 'success');

    await app.recategorizeTransaction('tx-null-cat', 'cat-food');

    expect(toastSpy).toHaveBeenCalledTimes(1);
    const toastOptions = toastSpy.mock.calls[0]?.[1];
    expect(toastOptions?.action).toBeUndefined();
  });

  it('Item 37: isDemoModeEnabled gates Demo button by PUBLIC_ENABLE_DEMO or DEV', async () => {
    const { isDemoModeEnabled } = await import('$lib/utils');
    expect(isDemoModeEnabled({ publicEnableDemo: 'true', isDev: false })).toBe(true);
    expect(isDemoModeEnabled({ publicEnableDemo: 'false', isDev: true })).toBe(true);
    expect(isDemoModeEnabled({ publicEnableDemo: 'false', isDev: false })).toBe(false);
    expect(isDemoModeEnabled({ publicEnableDemo: undefined, isDev: false })).toBe(false);
  });
});
