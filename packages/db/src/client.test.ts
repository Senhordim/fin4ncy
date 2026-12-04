import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { postgresMock } = vi.hoisted(() => ({
  postgresMock: vi.fn((url: string, opts?: Record<string, unknown>) => ({
    url,
    opts,
    end: vi.fn(async () => undefined),
  })),
}));

vi.mock('postgres', () => ({
  default: postgresMock,
}));

vi.mock('drizzle-orm/postgres-js', () => ({
  drizzle: vi.fn((client: unknown) => ({ __mockDrizzleClient: client })),
}));

import { createDb } from './client.js';

describe('createDb — Lote 1 (production DATABASE_URL & DATABASE_SSL)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    postgresMock.mockClear();
    process.env = { ...originalEnv };
    delete process.env.DATABASE_URL;
    delete process.env.DATABASE_SSL;
    delete process.env.NODE_ENV;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('Item 3: DATABASE_URL enforcement in production', () => {
    it('throws when NODE_ENV=production and DATABASE_URL is missing', () => {
      process.env.NODE_ENV = 'production';
      expect(() => createDb()).toThrow(/DATABASE_URL/i);
      expect(postgresMock).not.toHaveBeenCalled();
    });

    it('throws when NODE_ENV=production and DATABASE_URL uses the default dev URL', () => {
      process.env.NODE_ENV = 'production';
      process.env.DATABASE_URL = 'postgresql://fin4ncy:fin4ncy@localhost:5432/fin4ncy';
      expect(() => createDb()).toThrow(/localhost|default/i);
      expect(postgresMock).not.toHaveBeenCalled();
    });

    it('throws when NODE_ENV=production and connectionString points to localhost or 127.0.0.1', () => {
      process.env.NODE_ENV = 'production';
      expect(() => createDb('postgresql://user:pass@localhost:5432/prod')).toThrow(/localhost/i);
      expect(() => createDb('postgresql://user:pass@127.0.0.1:5432/prod')).toThrow(/localhost/i);
      expect(postgresMock).not.toHaveBeenCalled();
    });

    it('accepts a non-localhost DATABASE_URL in NODE_ENV=production', () => {
      process.env.NODE_ENV = 'production';
      process.env.DATABASE_URL = 'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy';

      createDb();

      expect(postgresMock).toHaveBeenCalledTimes(1);
      expect(postgresMock).toHaveBeenCalledWith(
        'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy',
        expect.objectContaining({ prepare: false }),
      );
    });

    it('allows default localhost fallback in non-production environments', () => {
      process.env.NODE_ENV = 'development';

      createDb();

      expect(postgresMock).toHaveBeenCalledWith(
        'postgresql://fin4ncy:fin4ncy@localhost:5432/fin4ncy',
        expect.objectContaining({ prepare: false }),
      );
    });
  });

  describe('Item 8: DATABASE_SSL configuration', () => {
    it('enables ssl: "require" when DATABASE_SSL=true', () => {
      process.env.DATABASE_URL = 'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy';
      process.env.DATABASE_SSL = 'true';

      createDb();

      expect(postgresMock).toHaveBeenCalledWith(
        'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy',
        expect.objectContaining({ ssl: 'require' }),
      );
    });

    it('enables ssl: "require" when DATABASE_SSL=require', () => {
      process.env.DATABASE_URL = 'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy';
      process.env.DATABASE_SSL = 'require';

      createDb();

      expect(postgresMock).toHaveBeenCalledWith(
        'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy',
        expect.objectContaining({ ssl: 'require' }),
      );
    });

    it('disables ssl (false) when DATABASE_SSL=false', () => {
      process.env.DATABASE_URL = 'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy';
      process.env.DATABASE_SSL = 'false';

      createDb();

      expect(postgresMock).toHaveBeenCalledWith(
        'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy',
        expect.objectContaining({ ssl: false }),
      );
    });

    it('omits ssl option when DATABASE_SSL is unset', () => {
      process.env.DATABASE_URL = 'postgresql://app:secret@fin4ncy-db.internal:5432/fin4ncy';

      createDb();

      const passedOpts = postgresMock.mock.calls[0]?.[1] as Record<string, unknown> | undefined;
      expect(passedOpts).toBeDefined();
      expect(passedOpts?.ssl).toBeUndefined();
    });
  });
});
