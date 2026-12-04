import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CreateTransactionInput } from '$lib/api/types';
import { createMemoryOutboxStorage, OutboxStore } from '$lib/stores/outbox.svelte';

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$env/dynamic/public', () => ({ env: {} }));

function makePayload(overrides: Partial<CreateTransactionInput> = {}): CreateTransactionInput {
  return {
    account_id: 'acc-1',
    category_id: 'cat-food',
    type: 'expense',
    amount_cents: 3200,
    currency: 'BRL',
    description: 'Padaria',
    occurred_at: '2026-12-04T10:00:00.000Z',
    ...overrides
  };
}

describe('Lote A — Frontend regressions (A.2, A.5, A.6, A.7)', () => {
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

  it('A.2: transactions/+page.svelte updates virtualizer options inside untrack(get(virtualizer).setOptions) without reactive loop', () => {
    const filePath = resolve(process.cwd(), 'src/routes/transactions/+page.svelte');
    const source = readFileSync(filePath, 'utf8');

    expect(source).toContain("import { untrack } from 'svelte'");
    expect(source).toContain("import { get } from 'svelte/store'");
    expect(source).not.toContain('$virtualizer.setOptions(');
    expect(source).toMatch(/untrack\(\s*\(\)\s*=>\s*\{[\s\S]*get\(virtualizer\)\.setOptions\(/);
  });

  it('A.2 (runtime): updating virtualizer count via get(virtualizer).setOptions executes once without infinite re-subscription', async () => {
    const { createVirtualizer } = await import('@tanstack/svelte-virtual');
    const { get } = await import('svelte/store');

    const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
      count: 0,
      getScrollElement: () => null,
      estimateSize: () => 84,
      overscan: 8
    });

    let notifications = 0;
    const unsub = virtualizer.subscribe(() => {
      notifications += 1;
    });

    // Updating count via get(virtualizer).setOptions does not loop
    get(virtualizer).setOptions({ count: 25 });
    expect(get(virtualizer).options.count).toBe(25);
    expect(notifications).toBeLessThan(5);
    unsub();
  });

  it('A.5: OutboxStore.syncAll never drains entries when activeUserId is null', async () => {
    const storage = createMemoryOutboxStorage();
    await storage.put({
      id: 'pre-1',
      idempotency_key: 'pre-1',
      user_id: 'user-1',
      payload: makePayload({ description: 'Pendente antes do login' }),
      created_at: '2026-12-04T09:00:00.000Z',
      attempts: 0,
      status: 'pending'
    });

    const sender = vi.fn(async () => {});
    const store = new OutboxStore(storage);
    await store.init(sender);

    // activeUserId is null — init and explicit syncAll must NOT drain
    expect(sender).not.toHaveBeenCalled();
    const res = await store.syncAll(sender);
    expect(res).toEqual({ synced: 0, failed: 0 });
    expect(sender).not.toHaveBeenCalled();
    expect(store.pendingCount).toBe(1);

    // Once activeUserId matches, syncAll drains normally
    store.setActiveUserId('user-1');
    const res2 = await store.syncAll(sender);
    expect(res2).toEqual({ synced: 1, failed: 0 });
    expect(sender).toHaveBeenCalledTimes(1);
    expect(store.pendingCount).toBe(0);
  });

  it('A.6: OutboxStore keeps transient 4xx (401, 408, 409, 429) as pending and marks permanent 4xx (400, 403, 404, 422) as failed', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage, { baseRetryDelayMs: 60_000, maxRetryDelayMs: 60_000 });
    await store.init();
    store.setActiveUserId('user-1');

    const statuses = [401, 408, 409, 429, 400, 403, 404, 422] as const;
    for (const status of statuses) {
      await store.enqueue(makePayload({ description: `HTTP ${status}` }), `k-${status}`, 'user-1');
    }

    const res = await store.syncAll(async (entry) => {
      const status = Number(entry.idempotency_key.replace('k-', ''));
      const err = new Error(`HTTP ${status}`) as Error & { status?: number };
      err.status = status;
      throw err;
    });

    expect(res).toEqual({ synced: 0, failed: 8 });

    for (const transient of [401, 408, 409, 429]) {
      const entry = store.pending.find((e) => e.idempotency_key === `k-${transient}`);
      expect(entry?.status, `status ${transient} should remain pending`).toBe('pending');
    }

    for (const permanent of [400, 403, 404, 422]) {
      const entry = store.pending.find((e) => e.idempotency_key === `k-${permanent}`);
      expect(entry?.status, `status ${permanent} should become failed`).toBe('failed');
    }
  });

  it('A.7: handleAuthLost preserves offline outbox entries (paused, not cleared) while explicit logout clears outbox', async () => {
    const { app } = await import('$lib/stores/app.svelte');
    const { outbox } = await import('$lib/stores/outbox.svelte');
    const { apiClient } = await import('$lib/api/client');

    vi.spyOn(apiClient, 'logout').mockResolvedValue(undefined);
    await outbox.clear();

    app.user = {
      id: 'user-exp-1',
      email: 'exp@fin4ncy.app',
      name: 'Expired User',
      default_currency: 'BRL',
      ai_confidence_threshold: 0.85
    };
    app.isDemoMode = false;
    outbox.setPaused(false);
    outbox.setActiveUserId('user-exp-1');
    await outbox.enqueue(makePayload({ description: 'Salvo antes do 401' }), 'exp-key-1', 'user-exp-1');
    expect(outbox.pendingCount).toBe(1);

    // Session expires -> handleAuthLost must NOT clear outbox!
    await app.handleAuthLost();
    expect(app.user).toBeNull();
    expect(outbox.pendingCount).toBe(1);

    // While logged out after expiry, syncAll must NOT drain
    const sender = vi.fn(async () => {});
    const res = await outbox.syncAll(sender);
    expect(res).toEqual({ synced: 0, failed: 0 });
    expect(sender).not.toHaveBeenCalled();

    // Explicit logout of real user DOES clear outbox
    app.user = {
      id: 'user-exp-1',
      email: 'exp@fin4ncy.app',
      name: 'Expired User',
      default_currency: 'BRL',
      ai_confidence_threshold: 0.85
    };
    app.isDemoMode = false;
    await app.logout();
    expect(outbox.pendingCount).toBe(0);
  });
});
