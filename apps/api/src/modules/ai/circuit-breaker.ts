export type AiModelTier = 'fast' | 'balanced' | 'reasoning' | 'embeddings';

interface TierState {
  failures: number;
  openedAt: number | null;
}

/**
 * Lightweight per-tier circuit breaker to protect the API from cascading
 * provider failures and enable fast fallback to deterministic/mock paths.
 */
export class AiCircuitBreaker {
  private readonly states = new Map<AiModelTier, TierState>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(options?: { failureThreshold?: number; cooldownMs?: number }) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.cooldownMs = options?.cooldownMs ?? 30_000;
  }

  canExecute(tier: AiModelTier, nowMs: number = Date.now()): boolean {
    const state = this.states.get(tier);
    if (!state || state.openedAt === null) {
      return true;
    }

    if (nowMs - state.openedAt >= this.cooldownMs) {
      // Half-open: allow one probe request
      state.openedAt = null;
      state.failures = Math.max(0, this.failureThreshold - 1);
      return true;
    }

    return false;
  }

  recordSuccess(tier: AiModelTier): void {
    this.states.set(tier, { failures: 0, openedAt: null });
  }

  recordFailure(tier: AiModelTier, nowMs: number = Date.now()): void {
    const current = this.states.get(tier) ?? { failures: 0, openedAt: null };
    current.failures += 1;
    if (current.failures >= this.failureThreshold) {
      current.openedAt = nowMs;
    }
    this.states.set(tier, current);
  }

  isOpen(tier: AiModelTier, nowMs: number = Date.now()): boolean {
    return !this.canExecute(tier, nowMs);
  }

  reset(): void {
    this.states.clear();
  }
}

/**
 * Per-user sliding-window rate limiter for AI endpoints (parsing, OCR, copilot).
 */
export class UserAiRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  consume(
    userId: string,
    feature: 'parse' | 'ocr' | 'copilot',
    limit: number = 30,
    windowMs: number = 60_000,
    nowMs: number = Date.now(),
  ): { allowed: boolean; remaining: number } {
    const key = `${userId}:${feature}`;
    const cutoff = nowMs - windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (timestamps.length >= limit) {
      this.buckets.set(key, timestamps);
      return { allowed: false, remaining: 0 };
    }

    timestamps.push(nowMs);
    this.buckets.set(key, timestamps);
    return { allowed: true, remaining: Math.max(0, limit - timestamps.length) };
  }

  reset(): void {
    this.buckets.clear();
  }
}

export const aiCircuitBreaker = new AiCircuitBreaker();
export const aiRateLimiter = new UserAiRateLimiter();
