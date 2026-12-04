import { createMiddleware } from 'hono/factory';
import { tooManyRequests } from '../lib/errors.js';
import type { AppEnv } from '../types.js';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix?: string;
}

/**
 * Computes the rate-limit bucket key.
 * Trusts only authenticated `userId` or Fly Proxy's `fly-client-ip` header
 * (never spoofable `x-forwarded-for`).
 */
export function resolveRateLimitKey(params: {
  keyPrefix?: string;
  userId?: string;
  flyClientIp?: string;
}): string {
  const prefix = params.keyPrefix ?? 'global';
  const identity = params.userId?.trim() || params.flyClientIp?.trim() || 'unknown';
  return `${prefix}:${identity}`;
}

export function rateLimit(options: RateLimitOptions) {
  const buckets = new Map<string, RateLimitBucket>();

  return createMiddleware<AppEnv>(async (c, next) => {
    if (process.env.NODE_ENV === 'test') {
      await next();
      return;
    }

    const now = Date.now();
    const key = resolveRateLimitKey({
      keyPrefix: options.keyPrefix,
      userId: c.get('userId'),
      flyClientIp: c.req.header('fly-client-ip'),
    });

    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, options.max - bucket.count);
    const resetSeconds = Math.ceil((bucket.resetAt - now) / 1000);

    c.header('RateLimit-Limit', String(options.max));
    c.header('RateLimit-Remaining', String(remaining));
    c.header('RateLimit-Reset', String(resetSeconds));

    if (bucket.count > options.max) {
      c.header('Retry-After', String(Math.max(1, resetSeconds)));
      throw tooManyRequests('Too many requests, please retry later.');
    }

    if (buckets.size > 10_000) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(k);
      }
    }

    await next();
  });
}
