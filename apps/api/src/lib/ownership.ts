import {
  accounts,
  and,
  categories,
  eq,
  inArray,
  isNull,
  tags,
  type DbExecutor,
} from '@fin4ncy/db';
import type { CategoryKind } from '@fin4ncy/shared';
import { notFound, unprocessable } from './errors.js';

export async function assertOwnedAccount(
  tx: DbExecutor,
  userId: string,
  accountId: string,
): Promise<typeof accounts.$inferSelect> {
  const [account] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.userId, userId), isNull(accounts.deletedAt)))
    .limit(1);

  if (!account) {
    throw notFound('Account not found.', 'ACCOUNT_NOT_FOUND');
  }
  return account;
}

export async function assertOwnedCategory(
  tx: DbExecutor,
  userId: string,
  categoryId: string,
  expectedKind?: CategoryKind,
): Promise<typeof categories.$inferSelect> {
  const [category] = await tx
    .select()
    .from(categories)
    .where(
      and(eq(categories.id, categoryId), eq(categories.userId, userId), isNull(categories.deletedAt)),
    )
    .limit(1);

  if (!category) {
    throw notFound('Category not found.', 'CATEGORY_NOT_FOUND');
  }

  if (expectedKind && category.kind !== expectedKind) {
    throw unprocessable(
      `Category kind "${category.kind}" is incompatible with transaction type "${expectedKind}".`,
      [
        {
          field: 'category_id',
          message: `Expected category kind "${expectedKind}", got "${category.kind}"`,
        },
      ],
      'CATEGORY_KIND_MISMATCH',
    );
  }

  return category;
}

export async function assertOwnedTags(
  tx: DbExecutor,
  userId: string,
  tagIds: string[],
): Promise<string[]> {
  const uniqueIds = Array.from(new Set(tagIds));
  if (uniqueIds.length === 0) return [];

  const found = await tx
    .select({ id: tags.id })
    .from(tags)
    .where(and(inArray(tags.id, uniqueIds), eq(tags.userId, userId), isNull(tags.deletedAt)));

  if (found.length !== uniqueIds.length) {
    throw notFound('One or more tags were not found.', 'TAG_NOT_FOUND');
  }

  return uniqueIds;
}
