import { createRoute, z } from '@hono/zod-openapi';
import { sql } from '@fin4ncy/db';
import { Redis } from 'ioredis';
import { getEnv } from '../config/env.js';
import { createRouter } from '../types.js';

const healthRoutes = createRouter();

const liveRoute = createRoute({
  method: 'get',
  path: '/health/live',
  tags: ['Health'],
  summary: 'Liveness probe',
  responses: {
    200: {
      description: 'API process is alive',
      content: {
        'application/json': {
          schema: z.object({
            status: z.literal('ok'),
            timestamp: z.string(),
          }),
        },
      },
    },
  },
});

healthRoutes.openapi(liveRoute, (c) => {
  return c.json({ status: 'ok' as const, timestamp: new Date().toISOString() }, 200);
});

const readyRoute = createRoute({
  method: 'get',
  path: '/health/ready',
  tags: ['Health'],
  summary: 'Readiness probe checking PostgreSQL and optional Redis',
  responses: {
    200: {
      description: 'Dependencies are ready',
      content: {
        'application/json': {
          schema: z.object({
            status: z.literal('ready'),
            checks: z.object({
              database: z.enum(['ok', 'error']),
              redis: z.enum(['ok', 'skipped', 'error']),
            }),
          }),
        },
      },
    },
    503: {
      description: 'Service unavailable',
      content: {
        'application/json': {
          schema: z.object({
            status: z.literal('not_ready'),
            checks: z.object({
              database: z.enum(['ok', 'error']),
              redis: z.enum(['ok', 'skipped', 'error']),
            }),
          }),
        },
      },
    },
  },
});

healthRoutes.openapi(readyRoute, async (c) => {
  const db = c.get('db');
  let dbStatus: 'ok' | 'error' = 'error';
  let redisStatus: 'ok' | 'skipped' | 'error' = 'skipped';

  try {
    await db.execute(sql`SELECT 1`);
    dbStatus = 'ok';
  } catch {
    dbStatus = 'error';
  }

  const env = getEnv();
  const redisUrl = env.REDIS_URL ?? (env.REDIS_HOST ? `redis://${env.REDIS_HOST}:${env.REDIS_PORT ?? 6379}` : undefined);
  if (redisUrl) {
    let redis: Redis | null = null;
    try {
      redis = new Redis(redisUrl, {
        password: env.REDIS_PASSWORD || undefined,
        maxRetriesPerRequest: 1,
        connectTimeout: 1500,
        lazyConnect: true,
      });
      await redis.connect();
      const pong = await redis.ping();
      redisStatus = pong === 'PONG' ? 'ok' : 'error';
    } catch {
      redisStatus = 'error';
    } finally {
      if (redis) {
        redis.disconnect();
      }
    }
  }

  const healthy = dbStatus === 'ok' && redisStatus !== 'error';
  if (!healthy) {
    return c.json(
      { status: 'not_ready' as const, checks: { database: dbStatus, redis: redisStatus } },
      503,
    );
  }

  return c.json(
    { status: 'ready' as const, checks: { database: dbStatus, redis: redisStatus } },
    200,
  );
});

export { healthRoutes };
