import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEnv, type Env } from './config/env.js';
import { resolveRedisConnection } from './worker/queues.js';

const ORIGINAL_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, ORIGINAL_ENV);
}

describe('Lote 1 — Bloqueadores de deploy (apps/api)', () => {
  afterEach(() => {
    restoreEnv();
    vi.resetModules();
    vi.restoreAllMocks();
  });

  // --- Item 1: Worker entrypoint actually boots worker ---
  describe('Item 1: apps/api/src/infra/queue/worker.ts boots worker', () => {
    it('exports bootWorker from worker/index.ts and invokes it from infra/queue/worker.ts', async () => {
      const bootWorkerSpy = vi.fn().mockReturnValue({
        shutdown: vi.fn().mockResolvedValue(undefined),
      });

      vi.doMock('./worker/index.js', () => ({
        bootWorker: bootWorkerSpy,
      }));

      await import('./infra/queue/worker.js');
      expect(bootWorkerSpy).toHaveBeenCalledTimes(1);
    });
  });

  // --- Item 3: Production secrets and DATABASE_URL validation ---
  describe('Item 3: env.ts rejects missing or default secrets/DATABASE_URL in production', () => {
    it('rejects missing JWT_ACCESS_SECRET, REFRESH_TOKEN_SECRET, and DATABASE_URL in NODE_ENV=production', async () => {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_ACCESS_SECRET;
      delete process.env.REFRESH_TOKEN_SECRET;
      delete process.env.DATABASE_URL;

      const mod = await import('./config/env.js');
      expect(() => mod.getEnv()).toThrow();
    });

    it('rejects dev default JWT_ACCESS_SECRET, REFRESH_TOKEN_SECRET, and localhost DATABASE_URL in NODE_ENV=production', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_ACCESS_SECRET =
        'fin4ncy-dev-access-secret-key-change-in-production-32chars';
      process.env.REFRESH_TOKEN_SECRET =
        'change-me-to-another-long-random-string-at-least-32-chars';
      process.env.DATABASE_URL = 'postgresql://fin4ncy:fin4ncy@localhost:5432/fin4ncy';

      const mod = await import('./config/env.js');
      expect(() => mod.getEnv()).toThrow();
    });

    it('accepts strong production secrets and non-localhost DATABASE_URL in NODE_ENV=production', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_ACCESS_SECRET = 'prod-jwt-secret-9f8e7d6c5b4a3210-super-secure-key';
      process.env.REFRESH_TOKEN_SECRET = 'prod-refresh-secret-1a2b3c4d5e6f7890-super-secure';
      process.env.DATABASE_URL = 'postgresql://fin4ncy:s3cr3t@fin4ncy-db.internal:5432/fin4ncy';
      delete process.env.AI_MOCK_MODE;

      const mod = await import('./config/env.js');
      const env: Env = mod.getEnv();
      expect(env.NODE_ENV).toBe('production');
      expect(env.JWT_ACCESS_SECRET).toBe('prod-jwt-secret-9f8e7d6c5b4a3210-super-secure-key');
      expect((env as Env & { REFRESH_TOKEN_SECRET?: string }).REFRESH_TOKEN_SECRET).toBe(
        'prod-refresh-secret-1a2b3c4d5e6f7890-super-secure',
      );
    });
  });

  // --- Item 4: BullMQ queues resolve REDIS_HOST / REDIS_PORT / REDIS_PASSWORD ---
  describe('Item 4: worker/queues.ts resolves REDIS_HOST/REDIS_PORT/REDIS_PASSWORD when REDIS_URL is unset', () => {
    it('falls back to REDIS_HOST, REDIS_PORT, and REDIS_PASSWORD when REDIS_URL is absent', () => {
      delete process.env.REDIS_URL;
      process.env.REDIS_HOST = 'fin4ncy-redis.internal';
      process.env.REDIS_PORT = '6380';
      process.env.REDIS_PASSWORD = 'redis-secret-password';

      const conn = resolveRedisConnection();
      expect(conn).toEqual({
        host: 'fin4ncy-redis.internal',
        port: 6380,
        password: 'redis-secret-password',
        maxRetriesPerRequest: null,
      });
    });

    it('returns null when neither REDIS_URL nor REDIS_HOST is configured', () => {
      delete process.env.REDIS_URL;
      delete process.env.REDIS_HOST;
      delete process.env.REDIS_PORT;
      delete process.env.REDIS_PASSWORD;

      expect(resolveRedisConnection()).toBeNull();
    });
  });

  // --- Item 5: AI_MOCK_MODE defaults to false in production ---
  describe('Item 5: env.ts defaults AI_MOCK_MODE to false in production and true in dev/test', () => {
    it('defaults AI_MOCK_MODE to false when NODE_ENV=production and unset', async () => {
      process.env.NODE_ENV = 'production';
      process.env.JWT_ACCESS_SECRET = 'prod-jwt-secret-9f8e7d6c5b4a3210-super-secure-key';
      process.env.REFRESH_TOKEN_SECRET = 'prod-refresh-secret-1a2b3c4d5e6f7890-super-secure';
      process.env.DATABASE_URL = 'postgresql://fin4ncy:s3cr3t@fin4ncy-db.internal:5432/fin4ncy';
      delete process.env.AI_MOCK_MODE;

      const mod = await import('./config/env.js');
      expect(mod.getEnv().AI_MOCK_MODE).toBe(false);
    });

    it('keeps AI_MOCK_MODE defaulting to true in development/test when unset', () => {
      process.env.NODE_ENV = 'test';
      delete process.env.AI_MOCK_MODE;
      expect(getEnv().AI_MOCK_MODE).toBe(true);
    });
  });
});
