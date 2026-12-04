import { describe, expect, it, vi } from 'vitest';
import type { CreateTransactionInput } from '$lib/api/types';
import { createMemoryOutboxStorage, OutboxStore } from './outbox.svelte';

function makePayload(overrides: Partial<CreateTransactionInput> = {}): CreateTransactionInput {
  return {
    account_id: 'acc-1',
    category_id: 'cat-food',
    type: 'expense',
    amount_cents: 4590,
    currency: 'BRL',
    description: 'Almoço executivo',
    occurred_at: '2026-12-03T12:00:00.000Z',
    ...overrides
  };
}

describe('OutboxStore (offline queue)', () => {
  it('enqueues entries, persists them to storage, and deduplicates by idempotency_key', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();

    const first = await store.enqueue(makePayload({ description: 'Café' }), 'idem-1');
    const duplicate = await store.enqueue(makePayload({ description: 'Café duplicado' }), 'idem-1');
    const second = await store.enqueue(makePayload({ description: 'Farmácia' }), 'idem-2');

    expect(duplicate.id).toBe(first.id);
    expect(store.pendingCount).toBe(2);
    expect(store.pending.map((e) => e.idempotency_key)).toEqual(['idem-1', 'idem-2']);
    expect(second.attempts).toBe(0);

    const persisted = await storage.getAll();
    expect(persisted).toHaveLength(2);
  });

  it('loads persisted pending entries on init', async () => {
    const storage = createMemoryOutboxStorage();
    await storage.put({
      id: 'idem-pre',
      idempotency_key: 'idem-pre',
      payload: makePayload({ description: 'Salvo antes do reload' }),
      created_at: '2026-12-03T10:00:00.000Z',
      attempts: 1,
      last_error: 'NETWORK_ERROR'
    });

    const store = new OutboxStore(storage);
    await store.init();

    expect(store.pendingCount).toBe(1);
    expect(store.pending[0]?.payload.description).toBe('Salvo antes do reload');
  });

  it('syncs all entries via sender and clears them from state and storage', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();
    store.setActiveUserId('user-1');

    await store.enqueue(makePayload({ description: 'Item 1' }), 'k-1');
    await store.enqueue(makePayload({ description: 'Item 2' }), 'k-2');

    const sentKeys: string[] = [];
    const sender = vi.fn(async (entry) => {
      sentKeys.push(entry.idempotency_key);
    });

    const result = await store.syncAll(sender);

    expect(result).toEqual({ synced: 2, failed: 0 });
    expect(sentKeys).toEqual(['k-1', 'k-2']);
    expect(store.pendingCount).toBe(0);
    expect(await storage.getAll()).toHaveLength(0);
    expect(store.syncing).toBe(false);
  });

  it('handles partial failures by incrementing attempts and keeping failed entries queued', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();
    store.setActiveUserId('user-1');

    await store.enqueue(makePayload({ description: 'Sucesso' }), 'ok-1');
    await store.enqueue(makePayload({ description: 'Falha' }), 'fail-1');

    const result = await store.syncAll(async (entry) => {
      if (entry.idempotency_key === 'fail-1') {
        throw new Error('Servidor indisponível');
      }
    });

    expect(result).toEqual({ synced: 1, failed: 1 });
    expect(store.pendingCount).toBe(1);
    expect(store.pending[0]?.idempotency_key).toBe('fail-1');
    expect(store.pending[0]?.attempts).toBe(1);
    expect(store.pending[0]?.last_error).toBe('Servidor indisponível');

    const stored = await storage.getAll();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.attempts).toBe(1);
  });

  it('supports remove and clear operations', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();

    await store.enqueue(makePayload({ description: 'A' }), 'a');
    await store.enqueue(makePayload({ description: 'B' }), 'b');
    await store.enqueue(makePayload({ description: 'C' }), 'c');

    await store.remove('b');
    expect(store.pending.map((e) => e.id)).toEqual(['a', 'c']);

    await store.clear();
    expect(store.pendingCount).toBe(0);
    expect(await storage.getAll()).toHaveLength(0);
  });

  it('tags entries with user_id and only drains entries matching the active user (Item 31)', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();

    store.setActiveUserId('user-a');
    await store.enqueue(makePayload({ description: 'Conta A' }), 'ua-1');

    store.setActiveUserId('user-b');
    await store.enqueue(makePayload({ description: 'Conta B' }), 'ub-1');

    const sent: string[] = [];
    const res = await store.syncAll(async (entry) => {
      sent.push(entry.idempotency_key);
    });

    expect(res).toEqual({ synced: 1, failed: 0 });
    expect(sent).toEqual(['ub-1']);
    expect(store.pending.map((e) => e.idempotency_key)).toEqual(['ua-1']);
    expect(store.pending[0]?.user_id).toBe('user-a');
  });

  it('does not drain entries while paused (e.g. Demo mode) (Item 32)', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();

    store.setActiveUserId('user-real');
    await store.enqueue(makePayload({ description: 'Real offline' }), 'real-1');

    store.setPaused(true);
    const sender = vi.fn(async () => {});
    const res = await store.syncAll(sender);

    expect(res).toEqual({ synced: 0, failed: 0 });
    expect(sender).not.toHaveBeenCalled();
    expect(store.pendingCount).toBe(1);
    expect(await storage.getAll()).toHaveLength(1);
  });

  it('marks 4xx errors as failed and stops retrying them automatically (Item 33)', async () => {
    const storage = createMemoryOutboxStorage();
    const store = new OutboxStore(storage);
    await store.init();
    store.setActiveUserId('user-1');

    await store.enqueue(makePayload({ description: 'Inválido' }), 'bad-422');
    await store.enqueue(makePayload({ description: 'Temporário' }), 'err-503');

    const sender = vi.fn(async (entry) => {
      if (entry.idempotency_key === 'bad-422') {
        const err = new Error('Validation failed') as Error & { status?: number };
        err.status = 422;
        throw err;
      }
      const err = new Error('Service Unavailable') as Error & { status?: number };
      err.status = 503;
      throw err;
    });

    const first = await store.syncAll(sender);
    expect(first).toEqual({ synced: 0, failed: 2 });

    const badEntry = store.pending.find((e) => e.idempotency_key === 'bad-422');
    const retryEntry = store.pending.find((e) => e.idempotency_key === 'err-503');
    expect(badEntry?.status).toBe('failed');
    expect(retryEntry?.status).toBe('pending');

    // Second sync should NOT retry the 4xx failed entry
    sender.mockClear();
    await store.syncAll(sender);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sender.mock.calls[0]?.[0]?.idempotency_key).toBe('err-503');
  });

  it('retries automatically with exponential backoff and on visibilitychange (Item 33)', async () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryOutboxStorage();
      const store = new OutboxStore(storage, { baseRetryDelayMs: 1000, maxRetryDelayMs: 10_000 });
      let failCount = 0;
      const sender = vi.fn(async () => {
        if (failCount === 0) {
          failCount += 1;
          throw new Error('Temporary network glitch');
        }
      });

      await store.init(sender);
      store.setActiveUserId('user-1');
      await store.enqueue(makePayload({ description: 'Backoff item' }), 'bk-1');

      const first = await store.syncAll();
      expect(first).toEqual({ synced: 0, failed: 1 });
      expect(store.pendingCount).toBe(1);

      // Advance timer to trigger scheduled exponential backoff retry
      await vi.advanceTimersByTimeAsync(1100);
      expect(store.pendingCount).toBe(0);
      expect(sender).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects IndexedDB transactions when tx.onabort fires (Item 33)', async () => {
    const fakeTx = {
      error: new DOMException('Transaction aborted', 'AbortError'),
      oncomplete: null as (() => void) | null,
      onerror: null as (() => void) | null,
      onabort: null as (() => void) | null,
      objectStore: () => ({
        put: () => {
          queueMicrotask(() => fakeTx.onabort?.());
        }
      })
    };
    const fakeDb = {
      objectStoreNames: { contains: () => true },
      transaction: () => fakeTx,
      close: vi.fn()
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

    try {
      const { createIndexedDbOutboxStorage } = await import('./outbox.svelte');
      const idbStorage = createIndexedDbOutboxStorage();
      await expect(
        idbStorage.put({
          id: 'abort-1',
          idempotency_key: 'abort-1',
          payload: makePayload(),
          created_at: new Date().toISOString(),
          attempts: 0
        })
      ).rejects.toThrow(/aborted/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
