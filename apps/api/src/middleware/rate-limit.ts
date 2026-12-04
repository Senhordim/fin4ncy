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

export function rateLimit(options: RateLimitOptions) {
  const buckets = new Map<string, RateLimitBucket>();

  return createMiddleware<AppEnv>(async (c, next) => {
    if (process.env.NODE_ENV === 'test') {
      await next();
      return;
    }

    const now = Date.now();
    const userId = c.get('userId');
    const ip =
      c.req.header('fly-client-ip') ??
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
      'unknown';
    const key = `${options.keyPrefix ?? 'global'}:${userId ?? ip}`;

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

    // Periodic lightweight cleanup to avoid unbounded memory growth
    if (buckets.size > 10_000) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(k);
      }
    }

    await next();
  });
}
