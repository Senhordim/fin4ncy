import { createHash } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { and, eq, gt, idempotencyKeys, withUserContext } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { conflict } from '../lib/errors.js';
import type { AppEnv } from '../types.js';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export const idempotencyMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const key = c.req.header('Idempotency-Key')?.trim();
  if (!key) {
    await next();
    return;
  }

  const userId = c.get('userId');
  const db = c.get('db');
  const method = c.req.method;
  const path = c.req.path;

  const rawBody = await c.req.raw.clone().text();
  const requestHash = createHash('sha256').update(rawBody).digest('hex');

  const existing = await withUserContext(db, userId, async (tx) => {
    const rows = await tx
      .select()
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.userId, userId),
          eq(idempotencyKeys.key, key),
          eq(idempotencyKeys.method, method),
          eq(idempotencyKeys.path, path),
          gt(idempotencyKeys.expiresAt, new Date()),
        ),
      )
      .limit(1);
    return rows[0];
  });

  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw conflict(
        'Idempotency-Key was already used with a different request payload.',
        'IDEMPOTENCY_PAYLOAD_MISMATCH',
      );
    }
    return c.json(existing.responseBody, existing.statusCode as 200, {
      'Idempotency-Replayed': 'true',
    });
  }

  await next();

  if (c.res.status >= 200 && c.res.status < 300) {
    try {
      const responseClone = c.res.clone();
      const responseBody = await responseClone.json();
      await withUserContext(db, userId, async (tx) => {
        await tx
          .insert(idempotencyKeys)
          .values({
            id: generateUuidV7(),
            userId,
            key,
            method,
            path,
            requestHash,
            statusCode: c.res.status,
            responseBody,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          })
          .onConflictDoNothing();
      });
    } catch {
      // Non-JSON response or duplicate concurrent insert: ignore safely
    }
  }
});
