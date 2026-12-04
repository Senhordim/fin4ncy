import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Resolves the database URL used for migrations, preferring a dedicated migrator/owner
 * credential (`DATABASE_MIGRATION_URL`) over the runtime least-privilege `DATABASE_URL`.
 */
export function resolveMigrationDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const migrationUrl = env.DATABASE_MIGRATION_URL?.trim();
  if (migrationUrl) {
    return migrationUrl;
  }
  const runtimeUrl = env.DATABASE_URL?.trim();
  return runtimeUrl || undefined;
}

export async function runMigrations(): Promise<void> {
  const migrationsFolder = path.resolve(__dirname, '../drizzle');
  const { db, close } = createDb(resolveMigrationDatabaseUrl(), { max: 1 });

  try {
    console.log(`[db:migrate] Running migrations from ${migrationsFolder}...`);
    await migrate(db, { migrationsFolder });
    console.log('[db:migrate] Migrations applied successfully.');
  } finally {
    await close();
  }
}

const isDirectEntry =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;

if (isDirectEntry) {
  runMigrations().catch((err) => {
    console.error('[db:migrate] Migration failed:', err);
    process.exit(1);
  });
}
