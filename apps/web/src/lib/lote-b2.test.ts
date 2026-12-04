import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CreateTransactionInput, Transaction } from '$lib/api/types';
import { createIndexedDbOutboxStorage, createMemoryOutboxStorage, OutboxStore } from '$lib/stores/outbox.svelte';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));

function makePayload(overrides: Partial<CreateTransactionInput> = {}): CreateTransactionInput {
  return {
    account_id: 'acc-1',
    category_id: 'cat-food',
    type: 'expense',
    amount_cents: 4200,
    currency: 'BRL',
    description: 'Restaurante',
    occurred_at: '2026-12-04T12:00:00.000Z',
    ...overrides
  };
}

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    account_id: 'acc-1',
    category_id: 'cat-food',
    type: 'expense',
    status: 'posted',
    amount_cents: 4200,
    currency: 'BRL',
    description: 'Restaurante',
    occurred_at: '2026-12-04T12:00:00.000Z',
    categorization_source: 'rule',
    confidence_score: 1,
    needs_review: false,
    ...overrides
  };
}

describe('Lote B2 — Frontend & PWA', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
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

  it('Item 30: /offline prerendered route exists, vite.config.ts sets navigateFallback /offline, and +layout.svelte registers SW', () => {
    const offlinePage = resolve(process.cwd(), 'src/routes/offline/+page.svelte');
    const offlinePageTs = resolve(process.cwd(), 'src/routes/offline/+page.ts');
    expect(existsSync(offlinePage)).toBe(true);
    expect(existsSync(offlinePageTs)).toBe(true);
    expect(readFileSync(offlinePageTs, 'utf8')).toContain('export const prerender = true');

    const viteCfg = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain("navigateFallback: '/offline'");

    const layoutSrc = readFileSync(resolve(process.cwd(), 'src/routes/+layout.svelte'), 'utf8');
    expect(layoutSrc).toContain('virtual:pwa-register');
    expect(layoutSrc).toContain('registerSW');
  });

  it('Item 33: IndexedDB outbox closes db connection in finally and OutboxStore supports retryFailed() & discardFailed()', async () => {
    // 1. Verify db.close() is called after IndexedDB operation
    const closeSpy = vi.fn();
    const fakeTx = {
      error: null,
      oncomplete: null as (() => void) | null,
      onerror: null as (() => void) | null,
      onabort: null as (() => void) | null,
      objectStore: () => ({
        put: () => {
          queueMicrotask(() => fakeTx.oncomplete?.());
        }
      })
    };
    const fakeDb = {
      objectStoreNames: { contains: () => true },
      transaction: () => fakeTx,
      close: closeSpy
    };
    const fakeOpenReq = {
      result: fakeDb,
      error: null,
      onupgradeneeded: null as (() => void) | null,
      onsuccess: null as (() => void) | null,
      onerror: null as (() => void) | null
    };
    vi.stubGlobal('indexedDB', {
      open: () => {
        queueMicrotask(() => fakeOpenReq.onsuccess?.());
        return fakeOpenReq;
      }
    });

    const idb = createIndexedDbOutboxStorage();
    await idb.put({
      id: 'idb-1',
      idempotency_key: 'idb-1',
      payload: makePayload(),
      created_at: new Date().toISOString(),
      attempts: 0
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // 2. Verify retryFailed() & discardFailed()
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();
    store.setActiveUserId('u-1');

    await store.enqueue(makePayload({ description: 'Fail A' }), 'f-1', 'u-1');
    await store.enqueue(makePayload({ description: 'Fail B' }), 'f-2', 'u-1');

    // Mark both as failed via 422
    await store.syncAll(async () => {
      const err = new Error('Unprocessable') as Error & { status?: number };
      err.status = 422;
      throw err;
    });
    expect(store.failedCount).toBe(2);

    // Retry failed with succeeding sender for f-1, still failing for f-2
    store.setSender(async (entry) => {
      if (entry.idempotency_key === 'f-2') {
        const err = new Error('Still invalid') as Error & { status?: number };
        err.status = 422;
        throw err;
      }
    });
    const retryRes = await store.retryFailed();
    expect(retryRes).toEqual({ synced: 1, failed: 1 });
    expect(store.failedCount).toBe(1);

    // Discard remaining failed entries
    const discarded = await store.discardFailed();
    expect(discarded).toBe(1);
    expect(store.failedCount).toBe(0);
    expect(store.pendingCount).toBe(0);
  });

  it('Item 35: transactions/+page.svelte uses measureElement and app.fetchTransactions sends server-side q/type/needs_review filters', async () => {
    const txPageSrc = readFileSync(resolve(process.cwd(), 'src/routes/transactions/+page.svelte'), 'utf8');
    expect(txPageSrc).toContain('measureElement');
    expect(txPageSrc).toContain('data-index={vItem.index}');

    const { app } = await import('$lib/stores/app.svelte');
    const { apiClient } = await import('$lib/api/client');

    app.isDemoMode = false;
    const listSpy = vi.spyOn(apiClient, 'listTransactions').mockResolvedValue({
      data: [makeTx({ id: 'tx-filtered', description: 'Farmácia Central' })],
      next_cursor: 'cur-2'
    });

    await app.fetchTransactions({ q: 'farmacia', type: 'expense', needs_review: true });
    expect(listSpy).toHaveBeenCalledWith({
      limit: 100,
      q: 'farmacia',
      type: 'expense',
      needs_review: true
    });
    expect(app.transactions.map((t) => t.id)).toEqual(['tx-filtered']);
    expect(app.transactionsNextCursor).toBe('cur-2');

    // loadMoreTransactions preserves active filters
    listSpy.mockResolvedValueOnce({
      data: [makeTx({ id: 'tx-filtered-2', description: 'Farmácia 2' })],
      next_cursor: null
    });
    await app.loadMoreTransactions();
    expect(listSpy).toHaveBeenLastCalledWith({
      limit: 100,
      cursor: 'cur-2',
      q: 'farmacia',
      type: 'expense',
      needs_review: true
    });
    expect(app.transactions.map((t) => t.id)).toEqual(['tx-filtered', 'tx-filtered-2']);
  });

  it('Menores: shiftMonthKey shifts months cleanly and app.setSelectedMonth reloads analytics for the new month', async () => {
    const { shiftMonthKey } = await import('$lib/utils');
    expect(shiftMonthKey('2026-12', 1)).toBe('2027-01');
    expect(shiftMonthKey('2026-01', -1)).toBe('2025-12');
    expect(shiftMonthKey('2026-05', -1)).toBe('2026-04');

    const { app } = await import('$lib/stores/app.svelte');
    const { apiClient } = await import('$lib/api/client');

    app.isDemoMode = false;
    app.selectedMonth = '2026-12';
    const summarySpy = vi.spyOn(apiClient, 'getSummary').mockResolvedValue({
      currency: 'BRL',
      total_balance_cents: 50000,
      income_cents: 400000,
      expense_cents: 120000,
      net_cents: 280000,
      needs_review_count: 1
    });
    const byCatSpy = vi.spyOn(apiClient, 'getByCategory').mockResolvedValue([]);
    const budgetsSpy = vi.spyOn(apiClient, 'listBudgets').mockResolvedValue([]);

    await app.setSelectedMonth('2026-11');

    expect(app.selectedMonth).toBe('2026-11');
    expect(summarySpy).toHaveBeenCalledWith('2026-11-01', '2026-11-30');
    expect(byCatSpy).toHaveBeenCalledWith('2026-11-01', '2026-11-30', 'expense');
    expect(budgetsSpy).toHaveBeenCalledWith('2026-11');
    expect(app.summary.expense_cents).toBe(120000);
  });

  it('Menores: bootstrap ignores fin4ncy:demo-mode in localStorage when demo is disabled in production', async () => {
    const { shouldRestoreDemoMode } = await import('$lib/utils');
    expect(
      shouldRestoreDemoMode({
        storedFlag: '1',
        publicEnableDemo: undefined,
        isDev: false
      })
    ).toBe(false);
    expect(
      shouldRestoreDemoMode({
        storedFlag: '1',
        publicEnableDemo: 'true',
        isDev: false
      })
    ).toBe(true);
    expect(
      shouldRestoreDemoMode({
        storedFlag: '1',
        publicEnableDemo: undefined,
        isDev: true
      })
    ).toBe(true);
    expect(
      shouldRestoreDemoMode({
        storedFlag: null,
        publicEnableDemo: 'true',
        isDev: true
      })
    ).toBe(false);
  });
});
