import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import { isValidUuid } from '@fin4ncy/shared';
import { schema } from './schema.js';

export type DbClient = PostgresJsDatabase<typeof schema>;
export type DbTransaction = Parameters<Parameters<DbClient['transaction']>[0]>[0];
export type DbExecutor = DbClient | DbTransaction;

export const DEFAULT_DEV_DATABASE_URL = 'postgresql://fin4ncy:fin4ncy@localhost:5432/fin4ncy';

export type DatabaseSslOption = boolean | 'require' | 'allow' | 'prefer' | 'verify-full';

export interface CreateDbOptions {
  /**
   * Disable prepared statements by default for PgBouncer transaction pooling compatibility
   * (Fly Managed Postgres / PgBouncer).
   */
  prepare?: boolean;
  max?: number;
  idleTimeout?: number;
  connectTimeout?: number;
  ssl?: DatabaseSslOption;
}

export interface DbConnection {
  db: DbClient;
  client: Sql;
  close: () => Promise<void>;
}

const LOCALHOST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function resolveDatabaseUrl(
  connectionString?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const isProduction = (env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  const candidate = (connectionString ?? env.DATABASE_URL ?? '').trim();

  if (isProduction) {
    if (!candidate) {
      throw new Error('DATABASE_URL is required when NODE_ENV=production');
    }
    if (candidate === DEFAULT_DEV_DATABASE_URL) {
      throw new Error('DATABASE_URL cannot use the default development URL in production');
    }
    try {
      const parsed = new URL(candidate);
      if (LOCALHOST_HOSTS.has(parsed.hostname.toLowerCase())) {
        throw new Error('DATABASE_URL cannot point to localhost in production');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('localhost')) {
        throw err;
      }
    }
    return candidate;
  }

  return candidate || DEFAULT_DEV_DATABASE_URL;
}

function resolveDatabaseSsl(
  optionSsl?: DatabaseSslOption,
  env: NodeJS.ProcessEnv = process.env,
): DatabaseSslOption | undefined {
  if (optionSsl !== undefined) {
    return optionSsl;
  }

  const raw = env.DATABASE_SSL?.trim().toLowerCase();
  if (!raw) return undefined;

  if (raw === 'true' || raw === '1' || raw === 'require') return 'require';
  if (raw === 'prefer') return 'prefer';
  if (raw === 'allow') return 'allow';
  if (raw === 'verify-full') return 'verify-full';
  if (raw === 'false' || raw === '0' || raw === 'disable' || raw === 'off') return false;

  return undefined;
}

export function createDb(
  connectionString?: string,
  options: CreateDbOptions = {},
): DbConnection {
  const url = resolveDatabaseUrl(connectionString);
  const ssl = resolveDatabaseSsl(options.ssl);

  const client = postgres(url, {
    prepare: options.prepare ?? false,
    max: options.max ?? 10,
    idle_timeout: options.idleTimeout ?? 20,
    connect_timeout: options.connectTimeout ?? 10,
    ...(ssl !== undefined ? { ssl } : {}),
  });

  const db = drizzle(client, { schema });

  return {
    db,
    client,
    close: async () => {
      await client.end({ timeout: 5 });
    },
  };
}

/**
 * Executes a callback inside a PostgreSQL transaction with RLS user isolation configured
 * via `set_config('app.current_user_id', userId, true)` (transaction-local, PgBouncer-safe).
 */
export async function withUserContext<T>(
  db: DbClient,
  userId: string,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  if (!isValidUuid(userId)) {
    throw new RangeError(`Invalid userId UUID for RLS context: "${userId}"`);
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
    return fn(tx);
  });
}
