import { sql } from 'drizzle-orm';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import { isValidUuid } from '@fin4ncy/shared';
import { schema } from './schema.js';

export type DbClient = PostgresJsDatabase<typeof schema>;
export type DbTransaction = Parameters<Parameters<DbClient['transaction']>[0]>[0];
export type DbExecutor = DbClient | DbTransaction;

export interface CreateDbOptions {
  /**
   * Disable prepared statements by default for PgBouncer transaction pooling compatibility
   * (Fly Managed Postgres / PgBouncer).
   */
  prepare?: boolean;
  max?: number;
  idleTimeout?: number;
  connectTimeout?: number;
}

export interface DbConnection {
  db: DbClient;
  client: Sql;
  close: () => Promise<void>;
}

export function createDb(
  connectionString: string = process.env.DATABASE_URL ??
    'postgresql://fin4ncy:fin4ncy@localhost:5432/fin4ncy',
  options: CreateDbOptions = {},
): DbConnection {
  const client = postgres(connectionString, {
    prepare: options.prepare ?? false,
    max: options.max ?? 10,
    idle_timeout: options.idleTimeout ?? 20,
    connect_timeout: options.connectTimeout ?? 10,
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
