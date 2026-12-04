import { eq } from 'drizzle-orm';
import { createDb, withUserContext } from './client.js';
import { users } from './schema.js';
import { seedDefaultCategoriesForUser } from './seed.js';

async function runSeed(): Promise<void> {
  const targetUserId = process.env.SEED_USER_ID;
  const { db, close } = createDb(process.env.DATABASE_URL, { max: 1 });

  try {
    const userIds = targetUserId
      ? [targetUserId]
      : (
          await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.aiAutoCategorize, true))
        ).map((u) => u.id);

    if (userIds.length === 0) {
      console.log('[db:seed] No users found. Set SEED_USER_ID or register a user first.');
      return;
    }

    for (const userId of userIds) {
      const result = await withUserContext(db, userId, (tx) =>
        seedDefaultCategoriesForUser(tx, userId),
      );
      console.log(
        `[db:seed] Seeded user ${userId}: ${result.parentsCreated} parent categories, ${result.subcategoriesCreated} subcategories.`,
      );
    }
  } finally {
    await close();
  }
}

runSeed().catch((err) => {
  console.error('[db:seed] Seed failed:', err);
  process.exit(1);
});
