import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbClient } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { createApp } from './app.js';
import { signAccessToken } from './lib/jwt.js';

function authHeaders(token: string, extra: Record<string, string> = {}) {
  return {
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

describe('Lote 4 — IA Routes, SSE & Audio Validation (apps/api)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // --- Item 27: Audio MIME and size validation in POST /transactions/parse ---
  describe('Item 27: Audio MIME & size validation in POST /api/v1/transactions/parse', () => {
    it('rejects unsupported audio MIME type with 422 INVALID_AUDIO_TYPE', async () => {
      const { token } = await signAccessToken({ sub: generateUuidV7(), email: 'a@b.com' });
      const app = createApp({ db: {} as unknown as DbClient });

      const form = new FormData();
      form.append('audio', new Blob(['fake-binary'], { type: 'application/pdf' }), 'voice.pdf');

      const res = await app.request('/api/v1/transactions/parse', {
        method: 'POST',
        headers: authHeaders(token),
        body: form,
      });

      expect(res.status).toBe(422);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe('INVALID_AUDIO_TYPE');
    });

    it('rejects audio larger than 10 MB with 413 AUDIO_TOO_LARGE', async () => {
      const { token } = await signAccessToken({ sub: generateUuidV7(), email: 'a@b.com' });
      const app = createApp({ db: {} as unknown as DbClient });

      const oversized = new Uint8Array(10 * 1024 * 1024 + 1024);
      const form = new FormData();
      form.append('audio', new Blob([oversized], { type: 'audio/webm' }), 'long.webm');

      const res = await app.request('/api/v1/transactions/parse', {
        method: 'POST',
        headers: authHeaders(token),
        body: form,
      });

      expect(res.status).toBe(413);
    });
  });

  // --- Items 22, 23, 25: Copilot SSE outside db.transaction, recent history reversed, done after persist, skip rateLimited ---
  describe('Items 22, 23, 25: Copilot SSE transaction hygiene, recent history & done ordering', () => {
    it('loads recent messages in descending order and reverses them, runs streamCopilotReply outside db.transaction, persists before done, and uses same assistantMessageId', async () => {
      const userId = generateUuidV7();
      const convId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      const eventsOrder: string[] = [];
      let inTransaction = false;
      let capturedInput: Record<string, unknown> | null = null;
      let persistedAssistantId: string | null = null;

      vi.doMock('./modules/ai/index.js', async () => {
        const actual = await vi.importActual<typeof import('./modules/ai/index.js')>(
          './modules/ai/index.js',
        );
        return {
          ...actual,
          streamCopilotReply: vi.fn(
            async (
              _db: unknown,
              input: Record<string, unknown>,
              emit: (ev: { event: string; data: unknown }) => Promise<void> | void,
            ) => {
              capturedInput = input;
              expect(inTransaction).toBe(false); // Item 22: must NOT be inside db.transaction!
              eventsOrder.push('llm_stream');
              await emit({ event: 'token', data: { delta: 'Olá!' } });
              return {
                content: 'Olá!',
                citations: [],
                toolCalls: [],
                model: 'DeepSeek-V4.1-Flash-1017',
                rateLimited: false,
              };
            },
          ),
        };
      });

      let selectCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCall += 1;
            if (selectCall === 1) {
              return [{ id: convId, userId, title: 'Chat' }];
            }
            // Simulate DB returning newest-first (desc): msg2 (newer), msg1 (older)
            return [
              { role: 'assistant', content: 'msg2-newest' },
              { role: 'user', content: 'msg1-older' },
            ];
          }),
        })),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((vals: { id?: string; role?: string }) => {
            if (vals.role === 'assistant') {
              persistedAssistantId = vals.id ?? null;
              eventsOrder.push('persist_assistant');
            }
            return Promise.resolve([]);
          }),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        }),
      };

      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => {
          inTransaction = true;
          try {
            return await fn(fakeTx);
          } finally {
            inTransaction = false;
          }
        }),
      } as unknown as DbClient;

      const { createApp: createFreshApp } = await import('./app.js');
      const app = createFreshApp({ db: fakeDb });

      const res = await app.request(`/api/v1/ai/conversations/${convId}/messages`, {
        method: 'POST',
        headers: authHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ content: 'Qual meu saldo?' }),
      });

      expect(res.status).toBe(200);
      const sseText = await res.text();

      // Item 23: history reversed from desc -> chronological (older first, newer second)
      expect(capturedInput).not.toBeNull();
      const history = (capturedInput as unknown as { history: Array<{ content: string }> }).history;
      expect(history.map((m) => m.content)).toEqual(['msg1-older', 'msg2-newest']);

      // Item 25: signal, emitDone: false, assistantMessageId passed and persisted BEFORE done
      expect((capturedInput as unknown as { emitDone?: boolean }).emitDone).toBe(false);
      expect((capturedInput as unknown as { signal?: AbortSignal }).signal).toBeDefined();
      expect(persistedAssistantId).toBeTruthy();
      expect(sseText).toContain(`"message_id":"${persistedAssistantId}"`);
      expect(eventsOrder).toEqual(['llm_stream', 'persist_assistant']);
    });

    it('does NOT persist assistant message when streamCopilotReply returns rateLimited: true', async () => {
      const userId = generateUuidV7();
      const convId = generateUuidV7();
      const { token } = await signAccessToken({ sub: userId, email: 'a@b.com' });

      vi.doMock('./modules/ai/index.js', async () => {
        const actual = await vi.importActual<typeof import('./modules/ai/index.js')>(
          './modules/ai/index.js',
        );
        return {
          ...actual,
          streamCopilotReply: vi.fn(async () => ({
            content: 'Limite de requisições atingido.',
            citations: [],
            toolCalls: [],
            model: 'rate-limit',
            rateLimited: true,
          })),
        };
      });

      let assistantInserted = false;
      let selectCall = 0;
      const fakeTx = {
        execute: vi.fn().mockResolvedValue([]),
        select: vi.fn().mockImplementation(() => ({
          from: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          orderBy: vi.fn().mockReturnThis(),
          limit: vi.fn().mockImplementation(async () => {
            selectCall += 1;
            if (selectCall === 1) return [{ id: convId, userId, title: 'Chat' }];
            return [];
          }),
        })),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((vals: { role?: string }) => {
            if (vals.role === 'assistant') assistantInserted = true;
            return Promise.resolve([]);
          }),
        }),
        update: vi.fn().mockReturnValue({
          set: vi.fn().mockReturnThis(),
          where: vi.fn().mockResolvedValue([]),
        }),
      };

      const fakeDb = {
        transaction: vi.fn(async (fn: (tx: typeof fakeTx) => Promise<unknown>) => fn(fakeTx)),
      } as unknown as DbClient;

      const { createApp: createFreshApp } = await import('./app.js');
      const app = createFreshApp({ db: fakeDb });

      const res = await app.request(`/api/v1/ai/conversations/${convId}/messages`, {
        method: 'POST',
        headers: authHeaders(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ content: 'Oi' }),
      });

      expect(res.status).toBe(200);
      await res.text();
      expect(assistantInserted).toBe(false);
    });
  });
});
