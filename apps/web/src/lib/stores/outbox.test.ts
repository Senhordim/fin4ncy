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
});
