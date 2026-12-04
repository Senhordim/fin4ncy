import { describe, expect, it } from 'vitest';
import type { DbClient } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { createApp } from './app.js';
import { decodeTransactionCursor, encodeTransactionCursor } from './lib/cursor.js';
import { signAccessToken, verifyAccessToken } from './lib/jwt.js';
import { hashPassword, verifyPassword } from './lib/password.js';
import { buildTransferPair } from './lib/transfers.js';

// Minimal mock DB client for route tests that do not require a live PostgreSQL instance
const mockDb = {} as unknown as DbClient;

describe('fin4ncy REST API (/api/v1)', () => {
  const app = createApp({ db: mockDb });

  it('GET /health/live returns 200 ok', async () => {
    const res = await app.request('/health/live');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; timestamp: string };
    expect(body.status).toBe('ok');
    expect(typeof body.timestamp).toBe('string');
  });

  it('GET /api/v1/openapi.json returns a valid OpenAPI 3.1.0 document', async () => {
    const res = await app.request('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as {
      openapi: string;
      info: { title: string };
      paths: Record<string, unknown>;
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBe('fin4ncy REST API');
    expect(spec.paths['/api/v1/auth/register']).toBeDefined();
    expect(spec.paths['/api/v1/transactions']).toBeDefined();
    expect(spec.paths['/api/v1/transactions/{id}/category']).toBeDefined();
    expect(spec.paths['/api/v1/analytics/summary']).toBeDefined();
  });

  it('returns RFC 7807 Problem Details on 404 unknown routes', async () => {
    const res = await app.request('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as {
      status: number;
      code: string;
      trace_id: string;
      title: string;
    };
    expect(body.status).toBe(404);
    expect(body.code).toBe('ROUTE_NOT_FOUND');
    expect(body.trace_id).toBeTruthy();
  });

  it('protects authenticated routes with 401 RFC 7807 when Bearer token is missing', async () => {
    const res = await app.request('/api/v1/transactions');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as { status: number; code: string };
    expect(body.status).toBe(401);
    expect(body.code).toBe('UNAUTHORIZED');
  });

  it('returns 422 RFC 7807 validation error on invalid /auth/register payload', async () => {
    const res = await app.request('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'not-an-email', password: '123' }),
    });
    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as {
      code: string;
      errors: Array<{ field: string; message: string }>;
    };
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.errors.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces X-Requested-With CSRF header on /auth/refresh', async () => {
    const res = await app.request('/api/v1/auth/refresh', { method: 'POST' });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('CSRF_HEADER_REQUIRED');
  });
});

describe('Security & domain helpers', () => {
  it('hashes and verifies passwords with scrypt', async () => {
    const hash = await hashPassword('super-secret-password');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('super-secret-password', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
  });

  it('signs and verifies Access JWTs', async () => {
    const userId = generateUuidV7();
    const { token, expiresIn } = await signAccessToken({
      sub: userId,
      email: 'alice@fin4ncy.app',
    });
    expect(expiresIn).toBe(900);
    const payload = await verifyAccessToken(token);
    expect(payload.sub).toBe(userId);
    expect(payload.email).toBe('alice@fin4ncy.app');
  });

  it('encodes and decodes opaque transaction pagination cursors', () => {
    const id = generateUuidV7();
    const occurredAt = '2026-12-03T18:00:00.000Z';
    const encoded = encodeTransactionCursor({ occurredAt, id });
    const decoded = decodeTransactionCursor(encoded);
    expect(decoded).toEqual({ occurredAt, id });
  });

  it('builds balanced atomic transfer pairs and rejects same-account transfers', () => {
    const accA = generateUuidV7();
    const accB = generateUuidV7();
    const pair = buildTransferPair({
      sourceAccountId: accA,
      destinationAccountId: accB,
      amountCents: 25000,
    });
    expect(pair.outSignedDelta).toBe(-25000);
    expect(pair.inSignedDelta).toBe(25000);
    expect(pair.outSignedDelta + pair.inSignedDelta).toBe(0);
    expect(pair.outTxId).not.toBe(pair.inTxId);

    expect(() =>
      buildTransferPair({
        sourceAccountId: accA,
        destinationAccountId: accA,
        amountCents: 25000,
      }),
    ).toThrow(/different/);
  });
});
