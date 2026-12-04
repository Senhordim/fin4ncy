export type AiModelTier = 'fast' | 'balanced' | 'reasoning' | 'embeddings';

interface TierState {
  failures: number;
  openedAt: number | null;
  halfOpenInFlight: boolean;
  halfOpenStartedAt: number | null;
}

/**
 * Lightweight per-tier circuit breaker to protect the API from cascading
 * provider failures and enable fast fallback to deterministic/mock paths.
 */
export class AiCircuitBreaker {
  private readonly states = new Map<AiModelTier, TierState>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly halfOpenTimeoutMs: number;

  constructor(options?: {
    failureThreshold?: number;
    cooldownMs?: number;
    halfOpenTimeoutMs?: number;
  }) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.cooldownMs = options?.cooldownMs ?? 30_000;
    this.halfOpenTimeoutMs = options?.halfOpenTimeoutMs ?? 30_000;
  }

  canExecute(tier: AiModelTier, nowMs: number = Date.now()): boolean {
    const state = this.states.get(tier);
    if (!state) {
      return true;
    }

    if (state.halfOpenInFlight) {
      if (
        state.halfOpenStartedAt !== null &&
        nowMs - state.halfOpenStartedAt >= this.halfOpenTimeoutMs
      ) {
        // Previous probe timed out / was abandoned -> allow a fresh probe
        state.halfOpenStartedAt = nowMs;
        return true;
      }
      return false;
    }

    if (state.openedAt === null) {
      return true;
    }

    if (nowMs - state.openedAt >= this.cooldownMs) {
      // Half-open: allow strictly ONE concurrent probe request until it resolves or times out
      state.halfOpenInFlight = true;
      state.halfOpenStartedAt = nowMs;
      return true;
    }

    return false;
  }

  /**
   * Releases an in-flight half-open probe when the caller aborts (e.g., client disconnect)
   * without counting it as a provider failure or falsely closing the circuit.
   */
  releaseHalfOpenProbe(tier: AiModelTier): void {
    const state = this.states.get(tier);
    if (state?.halfOpenInFlight) {
      state.halfOpenInFlight = false;
      state.halfOpenStartedAt = null;
    }
  }

  recordSuccess(tier: AiModelTier): void {
    this.states.set(tier, {
      failures: 0,
      openedAt: null,
      halfOpenInFlight: false,
      halfOpenStartedAt: null,
    });
  }

  recordFailure(tier: AiModelTier, nowMs: number = Date.now()): void {
    const current = this.states.get(tier) ?? {
      failures: 0,
      openedAt: null,
      halfOpenInFlight: false,
      halfOpenStartedAt: null,
    };

    if (current.halfOpenInFlight) {
      // Half-open probe failed -> re-open circuit immediately
      current.halfOpenInFlight = false;
      current.halfOpenStartedAt = null;
      current.failures = this.failureThreshold;
      current.openedAt = nowMs;
      this.states.set(tier, current);
      return;
    }

    current.failures += 1;
    if (current.failures >= this.failureThreshold) {
      current.openedAt = nowMs;
    }
    this.states.set(tier, current);
  }

  isOpen(tier: AiModelTier, nowMs: number = Date.now()): boolean {
    const state = this.states.get(tier);
    if (!state) {
      return false;
    }
    if (state.halfOpenInFlight) {
      if (
        state.halfOpenStartedAt !== null &&
        nowMs - state.halfOpenStartedAt >= this.halfOpenTimeoutMs
      ) {
        return false;
      }
      return true;
    }
    if (state.openedAt === null) {
      return false;
    }
    return nowMs - state.openedAt < this.cooldownMs;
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
