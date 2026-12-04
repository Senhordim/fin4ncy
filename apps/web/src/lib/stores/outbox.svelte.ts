import { generateUuidV7 } from '@fin4ncy/shared';
import type { CreateTransactionInput } from '$lib/api/types';

export interface OutboxEntry {
  id: string;
  idempotency_key: string;
  payload: CreateTransactionInput;
  created_at: string;
  attempts: number;
  last_error?: string;
}

export interface OutboxStorage {
  getAll(): Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = 'fin4ncy-outbox';
const DB_VERSION = 1;
const STORE_NAME = 'pending_transactions';

export function createMemoryOutboxStorage(): OutboxStorage {
  const map = new Map<string, OutboxEntry>();
  return {
    async getAll() {
      return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
    },
    async put(entry) {
      map.set(entry.id, { ...entry });
    },
    async delete(id) {
      map.delete(id);
    },
    async clear() {
      map.clear();
    }
  };
}

function openOutboxDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export function createIndexedDbOutboxStorage(): OutboxStorage {
  if (typeof indexedDB === 'undefined') {
    return createMemoryOutboxStorage();
  }

  return {
    async getAll() {
      const db = await openOutboxDb();
      return new Promise<OutboxEntry[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = (req.result as OutboxEntry[]) ?? [];
          rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
          resolve(rows);
        };
        req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
      });
    },
    async put(entry) {
      const db = await openOutboxDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
      });
    },
    async delete(id) {
      const db = await openOutboxDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
      });
    },
    async clear() {
      const db = await openOutboxDb();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB clear failed'));
      });
    }
  };
}

export type OutboxSender = (entry: OutboxEntry) => Promise<void>;

export class OutboxStore {
  isOnline = $state(true);
  pending = $state<OutboxEntry[]>([]);
  syncing = $state(false);
  pendingCount = $derived(this.pending.length);

  private storage: OutboxStorage;
  private initialized = false;
  private sender: OutboxSender | null = null;

  constructor(storage?: OutboxStorage) {
    this.storage = storage ?? createIndexedDbOutboxStorage();
  }

  async init(sender?: OutboxSender): Promise<void> {
    if (sender) this.sender = sender;
    if (this.initialized) return;
    this.initialized = true;

    if (typeof navigator !== 'undefined') {
      this.isOnline = navigator.onLine;
    }

    try {
      this.pending = await this.storage.getAll();
    } catch {
      this.pending = [];
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this.isOnline = true;
        void this.syncAll();
      });
      window.addEventListener('offline', () => {
        this.isOnline = false;
      });
    }

    if (this.isOnline && this.pending.length > 0 && this.sender) {
      void this.syncAll();
    }
  }

  setSender(sender: OutboxSender): void {
    this.sender = sender;
  }

  async enqueue(payload: CreateTransactionInput, idempotencyKey?: string): Promise<OutboxEntry> {
    const key = idempotencyKey ?? generateUuidV7();
    const existing = this.pending.find((e) => e.idempotency_key === key);
    if (existing) return existing;

    const entry: OutboxEntry = {
      id: key,
      idempotency_key: key,
      payload,
      created_at: new Date().toISOString(),
      attempts: 0
    };
    await this.storage.put(entry);
    this.pending = [...this.pending, entry];
    return entry;
  }

  async remove(id: string): Promise<void> {
    await this.storage.delete(id);
    this.pending = this.pending.filter((e) => e.id !== id);
  }

  async clear(): Promise<void> {
    await this.storage.clear();
    this.pending = [];
  }

  async syncAll(customSender?: OutboxSender): Promise<{ synced: number; failed: number }> {
    const fn = customSender ?? this.sender;
    if (!fn || this.syncing || this.pending.length === 0) {
      return { synced: 0, failed: 0 };
    }

    this.syncing = true;
    let synced = 0;
    let failed = 0;

    try {
      const snapshot = [...this.pending];
      for (const entry of snapshot) {
        try {
          await fn(entry);
          await this.storage.delete(entry.id);
          this.pending = this.pending.filter((e) => e.id !== entry.id);
          synced += 1;
        } catch (err) {
          failed += 1;
          const updated: OutboxEntry = {
            ...entry,
            attempts: entry.attempts + 1,
            last_error: err instanceof Error ? err.message : 'Falha na sincronização'
          };
          await this.storage.put(updated);
          this.pending = this.pending.map((e) => (e.id === entry.id ? updated : e));
        }
      }
    } finally {
      this.syncing = false;
    }

    return { synced, failed };
  }
}

export const outbox = new OutboxStore();
