import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runMigrations(): Promise<void> {
  const migrationsFolder = path.resolve(__dirname, '../drizzle');
  const { db, close } = createDb(process.env.DATABASE_URL, { max: 1 });

  try {
    console.log(`[db:migrate] Running migrations from ${migrationsFolder}...`);
    await migrate(db, { migrationsFolder });
    console.log('[db:migrate] Migrations applied successfully.');
  } finally {
    await close();
  }
}

runMigrations().catch((err) => {
  console.error('[db:migrate] Migration failed:', err);
  process.exit(1);
});
