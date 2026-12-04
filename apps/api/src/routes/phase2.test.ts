import { describe, expect, it, vi } from 'vitest';
import type { DbClient } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { createApp } from '../app.js';
import { signAccessToken } from '../lib/jwt.js';

const mockDb = {} as unknown as DbClient;

describe('Phase 2 REST API & SSE endpoints', () => {
  const app = createApp({ db: mockDb });

  it('exposes all Phase 2 paths in /api/v1/openapi.json', async () => {
    const res = await app.request('/api/v1/openapi.json');
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { paths: Record<string, unknown> };

    expect(spec.paths['/api/v1/transactions/parse']).toBeDefined();
    expect(spec.paths['/api/v1/transactions/quick']).toBeDefined();
    expect(spec.paths['/api/v1/imports/receipts']).toBeDefined();
    expect(spec.paths['/api/v1/imports/{id}']).toBeDefined();
    expect(spec.paths['/api/v1/imports/{id}/confirm']).toBeDefined();
    expect(spec.paths['/api/v1/ai/conversations']).toBeDefined();
    expect(spec.paths['/api/v1/ai/conversations/{id}/messages']).toBeDefined();
  });

  it('requires authentication on all Phase 2 routes', async () => {
    const convId = generateUuidV7();
    const checks = [
      app.request('/api/v1/transactions/parse', { method: 'POST' }),
      app.request('/api/v1/transactions/quick', { method: 'POST' }),
      app.request('/api/v1/imports/receipts', { method: 'POST' }),
      app.request('/api/v1/ai/conversations'),
      app.request(`/api/v1/ai/conversations/${convId}/messages`, { method: 'POST' }),
    ];

    const responses = await Promise.all(checks);
    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
    }
  });

  it('validates /transactions/quick payload with RFC 7807 422', async () => {
    const { token } = await signAccessToken({
      sub: generateUuidV7(),
      email: 'alice@fin4ncy.app',
    });

    const fakeTx = {
      execute: vi.fn().mockResolvedValue([]),
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockReturnThis(),
        onConflictDoNothing: vi.fn().mockReturnThis(),
        returning: vi.fn().mockResolvedValue([{ id: generateUuidV7() }]),
      }),
      update: vi.fn().mockReturnValue({
        set: vi.fn().mockReturnThis(),
        where: vi.fn().mockResolvedValue([]),
      }),
      delete: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([]),
      }),
    };
    const fakeDb = {
      transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
    } as unknown as DbClient;

    const quickApp = createApp({ db: fakeDb });
    const res = await quickApp.request('/api/v1/transactions/quick', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': generateUuidV7(),
      },
      body: JSON.stringify({ text: '' }),
    });

    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('VALIDATION_ERROR');
  });

  it('validates /transactions/parse empty JSON payload with RFC 7807 422', async () => {
    const { token } = await signAccessToken({
      sub: generateUuidV7(),
      email: 'alice@fin4ncy.app',
    });

    const res = await app.request('/api/v1/transactions/parse', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: '' }),
    });

    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
  });

  it('rejects non-image receipt upload in /imports/receipts with RFC 7807 422', async () => {
    const { token } = await signAccessToken({
      sub: generateUuidV7(),
      email: 'alice@fin4ncy.app',
    });

    const form = new FormData();
    form.append('file', new Blob(['not a valid image'], { type: 'image/jpeg' }), 'fake.jpg');

    const res = await app.request('/api/v1/imports/receipts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
    });

    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('INVALID_RECEIPT_FILE');
  });

  it('validates /ai/conversations/:id/messages empty content with 422', async () => {
    const { token } = await signAccessToken({
      sub: generateUuidV7(),
      email: 'alice@fin4ncy.app',
    });

    const res = await app.request(`/api/v1/ai/conversations/${generateUuidV7()}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: '' }),
    });

    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
  });

  it('streams SSE headers on POST /ai/conversations/:id/messages', async () => {
    const userId = generateUuidV7();
    const convId = generateUuidV7();
    const { token } = await signAccessToken({ sub: userId, email: 'alice@fin4ncy.app' });

    // Minimal transactional mock DB that resolves conversation lookup & inserts
    const chain = {
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([{ id: convId, userId, title: 'Chat' }]),
      values: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([]),
      set: vi.fn().mockReturnThis(),
    };
    const fakeTx = {
      execute: vi.fn().mockResolvedValue([]),
      select: vi.fn().mockReturnValue(chain),
      insert: vi.fn().mockReturnValue(chain),
      update: vi.fn().mockReturnValue(chain),
    };
    const fakeDb = {
      transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
    } as unknown as DbClient;

    const sseApp = createApp({ db: fakeDb });
    const res = await sseApp.request(`/api/v1/ai/conversations/${convId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: 'Quanto gastei este mês?' }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toContain('no-cache');
    expect(res.headers.get('cache-control')).toContain('no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');

    // Consume stream so interval cleans up cleanly
    const text = await res.text();
    expect(text).toContain('event:');
  });
});
