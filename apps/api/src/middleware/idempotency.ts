import { createHash } from 'node:crypto';
import { createMiddleware } from 'hono/factory';
import { and, eq, gt, idempotencyKeys, lt, lte, or, withUserContext } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { badRequest, conflict, unprocessable } from '../lib/errors.js';
import type { AppEnv } from '../types.js';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const IN_PROGRESS_STALE_TTL_MS = 60 * 1000; // 60s crash-recovery TTL for in_progress reservations

export interface IdempotencyOptions {
  required?: boolean;
}

export function createIdempotencyMiddleware(options: IdempotencyOptions = {}) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const key = c.req.header('Idempotency-Key')?.trim();
    if (!key) {
      if (options.required) {
        throw badRequest(
          'Idempotency-Key header is required for this endpoint.',
          'IDEMPOTENCY_KEY_REQUIRED',
        );
      }
      await next();
      return;
    }

    const userId = c.get('userId');
    const db = c.get('db');
    const method = c.req.method;
    const path = c.req.path;

    const rawBody = await c.req.raw.clone().text();
    const requestHash = createHash('sha256').update(rawBody).digest('hex');
    const reservationId = generateUuidV7();

    // Atomic reservation: INSERT status='in_progress' ON CONFLICT DO NOTHING RETURNING id
    const now = new Date();
    const staleCutoff = new Date(now.getTime() - IN_PROGRESS_STALE_TTL_MS);
    const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS);

    const outcome = await withUserContext(db, userId, async (tx) => {
      const inserted = await tx
        .insert(idempotencyKeys)
        .values({
          id: reservationId,
          userId,
          key,
          method,
          path,
          requestHash,
          status: 'in_progress',
          statusCode: null,
          responseBody: null,
          expiresAt,
        })
        .onConflictDoNothing()
        .returning({ id: idempotencyKeys.id });

      if (inserted.length > 0) {
        return { reserved: true as const };
      }

      // A.8: Atomically reclaim expired keys or stale (>60s) in_progress reservations from crashed workers
      const reclaimed = await tx
        .update(idempotencyKeys)
        .set({
          id: reservationId,
          requestHash,
          status: 'in_progress',
          statusCode: null,
          responseBody: null,
          createdAt: now,
          expiresAt,
        })
        .where(
          and(
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.key, key),
            eq(idempotencyKeys.method, method),
            eq(idempotencyKeys.path, path),
            or(
              lte(idempotencyKeys.expiresAt, now),
              and(
                eq(idempotencyKeys.status, 'in_progress'),
                lt(idempotencyKeys.createdAt, staleCutoff),
              ),
            ),
          ),
        )
        .returning({ id: idempotencyKeys.id });

      if (reclaimed.length > 0) {
        return { reserved: true as const };
      }

      const [existing] = await tx
        .select()
        .from(idempotencyKeys)
        .where(
          and(
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.key, key),
            eq(idempotencyKeys.method, method),
            eq(idempotencyKeys.path, path),
            gt(idempotencyKeys.expiresAt, now),
          ),
        )
        .limit(1);

      return { reserved: false as const, existing };
    });

    if (!outcome.reserved) {
      const existing = outcome.existing;
      if (existing) {
        if (existing.status === 'in_progress') {
          throw conflict(
            'A request with this Idempotency-Key is currently in progress.',
            'IDEMPOTENCY_IN_PROGRESS',
          );
        }
        if (existing.requestHash !== requestHash) {
          throw unprocessable(
            'Idempotency-Key was already used with a different request payload.',
            undefined,
            'IDEMPOTENCY_PAYLOAD_MISMATCH',
          );
        }
        return c.json(existing.responseBody, (existing.statusCode ?? 200) as 200, {
          'Idempotency-Replayed': 'true',
        });
      }
      throw conflict(
        'A request with this Idempotency-Key is currently in progress.',
        'IDEMPOTENCY_IN_PROGRESS',
      );
    }

    const releaseReservation = async () => {
      try {
        await withUserContext(db, userId, async (tx) => {
          await tx
            .delete(idempotencyKeys)
            .where(and(eq(idempotencyKeys.id, reservationId), eq(idempotencyKeys.userId, userId)));
        });
      } catch {
        // Best-effort cleanup
      }
    };

    try {
      await next();
    } catch (err) {
      await releaseReservation();
      throw err;
    }

    if (c.res.status >= 500) {
      await releaseReservation();
      return;
    }

    try {
      const responseClone = c.res.clone();
      const responseBody = await responseClone.json().catch(() => null);
      await withUserContext(db, userId, async (tx) => {
        await tx
          .update(idempotencyKeys)
          .set({
            status: 'completed',
            statusCode: c.res.status,
            responseBody: responseBody ?? {},
          })
          .where(and(eq(idempotencyKeys.id, reservationId), eq(idempotencyKeys.userId, userId)));
      });
    } catch {
      await releaseReservation();
    }
  });
}

export const idempotencyMiddleware = createIdempotencyMiddleware({ required: false });
export const requireIdempotencyMiddleware = createIdempotencyMiddleware({ required: true });
