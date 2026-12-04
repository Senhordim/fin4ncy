import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDb } from '@fin4ncy/db';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function resolveMigrationDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  return env.DATABASE_MIGRATION_URL?.trim() || env.DATABASE_URL?.trim() || undefined;
}

export async function runMigrations(): Promise<void> {
  const candidates = [
    path.resolve(process.cwd(), 'drizzle'),
    path.resolve(__dirname, '../../../../../packages/db/drizzle'),
    path.resolve(__dirname, '../../../../packages/db/drizzle'),
  ];
  const migrationsFolder = candidates.find((p) => existsSync(p));
  if (!migrationsFolder) {
    throw new Error(`Could not locate Drizzle migrations folder. Checked: ${candidates.join(', ')}`);
  }

  const { db, close } = createDb(resolveMigrationDatabaseUrl(), { max: 1 });
  try {
    console.log(`[fin4ncy-api:migrate] Applying migrations from ${migrationsFolder}...`);
    await migrate(db, { migrationsFolder });
    console.log('[fin4ncy-api:migrate] Migrations applied successfully.');
  } finally {
    await close();
  }
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  runMigrations().catch((err) => {
    console.error('[fin4ncy-api:migrate] Migration failed:', err);
    process.exit(1);
  });
}
