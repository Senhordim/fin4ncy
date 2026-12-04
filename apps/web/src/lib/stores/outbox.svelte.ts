import { generateUuidV7 } from '@fin4ncy/shared';
import type { CreateTransactionInput } from '$lib/api/types';

export type OutboxEntryStatus = 'pending' | 'failed';

export interface OutboxEntry {
  id: string;
  idempotency_key: string;
  user_id?: string | null;
  payload: CreateTransactionInput;
  created_at: string;
  attempts: number;
  status?: OutboxEntryStatus;
  last_error?: string;
  next_retry_at?: string | null;
}

export interface OutboxStorage {
  getAll(): Promise<OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

export interface OutboxOptions {
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
}

const DB_NAME = 'fin4ncy-outbox';
const DB_VERSION = 1;
const STORE_NAME = 'pending_transactions';
const DEFAULT_BASE_RETRY_DELAY_MS = 2000;
const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;

const TRANSIENT_4XX_STATUSES = new Set([401, 408, 409, 429]);

function isPermanentClientError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: unknown }).status;
  if (typeof status !== 'number') return false;
  return status >= 400 && status < 500 && !TRANSIENT_4XX_STATUSES.has(status);
}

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
      try {
        return await new Promise<OutboxEntry[]>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const req = store.getAll();
          req.onsuccess = () => {
            const rows = (req.result as OutboxEntry[]) ?? [];
            rows.sort((a, b) => a.created_at.localeCompare(b.created_at));
            resolve(rows);
          };
          req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'));
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB read transaction failed'));
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB read transaction aborted'));
        });
      } finally {
        db.close();
      }
    },
    async put(entry) {
      const db = await openOutboxDb();
      try {
        return await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(entry);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'));
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write transaction aborted'));
        });
      } finally {
        db.close();
      }
    },
    async delete(id) {
      const db = await openOutboxDb();
      try {
        return await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(id);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete transaction aborted'));
        });
      } finally {
        db.close();
      }
    },
    async clear() {
      const db = await openOutboxDb();
      try {
        return await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB clear failed'));
          tx.onabort = () => reject(tx.error ?? new Error('IndexedDB clear transaction aborted'));
        });
      } finally {
        db.close();
      }
    }
  };
}

export type OutboxSender = (entry: OutboxEntry) => Promise<void>;

export class OutboxStore {
  isOnline = $state(true);
  pending = $state<OutboxEntry[]>([]);
  syncing = $state(false);
  pendingCount = $derived(this.pending.length);
  failedCount = $derived(this.pending.filter((e) => e.status === 'failed').length);

  private storage: OutboxStorage;
  private initialized = false;
  private sender: OutboxSender | null = null;
  private activeUserId: string | null = null;
  private paused = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;

  constructor(storage?: OutboxStorage, options?: OutboxOptions) {
    this.storage = storage ?? createIndexedDbOutboxStorage();
    this.baseRetryDelayMs = options?.baseRetryDelayMs ?? DEFAULT_BASE_RETRY_DELAY_MS;
    this.maxRetryDelayMs = options?.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(delayMs: number): void {
    this.clearRetryTimer();
    if (this.paused || !this.isOnline || !this.sender) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.syncAll();
    }, delayMs);
  }

  setActiveUserId(userId: string | null): void {
    this.activeUserId = userId;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.clearRetryTimer();
    }
  }

  async init(sender?: OutboxSender): Promise<void> {
    if (sender) this.sender = sender;
    if (this.initialized) return;
    this.initialized = true;

    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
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
        this.clearRetryTimer();
      });
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          const online =
            typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
              ? navigator.onLine
              : this.isOnline;
          this.isOnline = online;
          if (online) {
            void this.syncAll();
          }
        }
      });
    }

    if (
      this.isOnline &&
      !this.paused &&
      this.activeUserId !== null &&
      this.pending.length > 0 &&
      this.sender
    ) {
      void this.syncAll();
    }
  }

  setSender(sender: OutboxSender): void {
    this.sender = sender;
  }

  async enqueue(
    payload: CreateTransactionInput,
    idempotencyKey?: string,
    userId?: string | null
  ): Promise<OutboxEntry> {
    const key = idempotencyKey ?? generateUuidV7();
    const existing = this.pending.find((e) => e.idempotency_key === key);
    if (existing) return existing;

    const entry: OutboxEntry = {
      id: key,
      idempotency_key: key,
      user_id: userId !== undefined ? userId : this.activeUserId,
      payload,
      created_at: new Date().toISOString(),
      attempts: 0,
      status: 'pending'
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
    this.clearRetryTimer();
    await this.storage.clear();
    this.pending = [];
  }

  async retryFailed(customSender?: OutboxSender): Promise<{ synced: number; failed: number }> {
    const failedEntries = this.pending.filter(
      (e) =>
        e.status === 'failed' &&
        (this.activeUserId === null || e.user_id === this.activeUserId)
    );
    if (failedEntries.length === 0) {
      return { synced: 0, failed: 0 };
    }

    const updatedMap = new Map<string, OutboxEntry>();
    for (const entry of failedEntries) {
      const reset: OutboxEntry = {
        ...entry,
        status: 'pending',
        attempts: 0,
        last_error: undefined,
        next_retry_at: null
      };
      await this.storage.put(reset);
      updatedMap.set(entry.id, reset);
    }

    this.pending = this.pending.map((e) => updatedMap.get(e.id) ?? e);
    return this.syncAll(customSender);
  }

  async discardFailed(): Promise<number> {
    const failedEntries = this.pending.filter(
      (e) =>
        e.status === 'failed' &&
        (this.activeUserId === null || e.user_id === this.activeUserId)
    );
    if (failedEntries.length === 0) return 0;

    const failedIds = new Set(failedEntries.map((e) => e.id));
    for (const id of failedIds) {
      await this.storage.delete(id);
    }
    this.pending = this.pending.filter((e) => !failedIds.has(e.id));
    return failedIds.size;
  }

  async syncAll(customSender?: OutboxSender): Promise<{ synced: number; failed: number }> {
    const fn = customSender ?? this.sender;
    if (
      this.paused ||
      this.activeUserId === null ||
      !fn ||
      this.syncing ||
      this.pending.length === 0
    ) {
      return { synced: 0, failed: 0 };
    }

    const candidates = this.pending.filter((entry) => {
      if (entry.status === 'failed') return false;
      if (entry.user_id !== this.activeUserId) return false;
      return true;
    });

    if (candidates.length === 0) {
      return { synced: 0, failed: 0 };
    }

    this.clearRetryTimer();
    this.syncing = true;
    let synced = 0;
    let failed = 0;
    let minBackoffMs: number | null = null;

    try {
      for (const entry of candidates) {
        try {
          await fn(entry);
          await this.storage.delete(entry.id);
          this.pending = this.pending.filter((e) => e.id !== entry.id);
          synced += 1;
        } catch (err) {
          failed += 1;
          const nextAttempts = entry.attempts + 1;
          const permanentError = isPermanentClientError(err);
          const backoffMs = permanentError
            ? null
            : Math.min(
                this.baseRetryDelayMs * Math.pow(2, Math.max(0, nextAttempts - 1)),
                this.maxRetryDelayMs
              );

          if (backoffMs !== null) {
            minBackoffMs = minBackoffMs === null ? backoffMs : Math.min(minBackoffMs, backoffMs);
          }

          const updated: OutboxEntry = {
            ...entry,
            attempts: nextAttempts,
            status: permanentError ? 'failed' : 'pending',
            last_error: err instanceof Error ? err.message : 'Falha na sincronização',
            next_retry_at: backoffMs !== null ? new Date(Date.now() + backoffMs).toISOString() : null
          };
          await this.storage.put(updated);
          this.pending = this.pending.map((e) => (e.id === entry.id ? updated : e));
        }
      }
    } finally {
      this.syncing = false;
    }

    if (minBackoffMs !== null && this.isOnline && !this.paused && this.sender) {
      this.scheduleRetry(minBackoffMs);
    }

    return { synced, failed };
  }
}

export const outbox = new OutboxStore();
