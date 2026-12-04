import { createRoute, z } from '@hono/zod-openapi';
import { streamSSE } from 'hono/streaming';
import {
  aiConversations,
  aiMessages,
  and,
  asc,
  desc,
  eq,
  isNull,
  withUserContext,
} from '@fin4ncy/db';
import { generateUuidV7, type CopilotSseEvent } from '@fin4ncy/shared';
import { notFound } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { streamCopilotReply } from '../modules/ai/index.js';
import { createRouter } from '../types.js';
import {
  AiMessageRoleSchema,
  CopilotCitationSchema,
  ErrorResponses,
  UuidSchema,
} from './schemas.js';

const aiCopilotRoutes = createRouter();
aiCopilotRoutes.use('*', requireAuth);

const ConversationSchema = z
  .object({
    id: UuidSchema,
    title: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .openapi('AiConversation');

const MessageSchema = z
  .object({
    id: UuidSchema,
    conversation_id: UuidSchema,
    role: AiMessageRoleSchema,
    content: z.string(),
    citations: z.array(CopilotCitationSchema),
    model: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('AiMessage');

function serializeConversation(conv: typeof aiConversations.$inferSelect) {
  return {
    id: conv.id,
    title: conv.title,
    created_at: conv.createdAt.toISOString(),
    updated_at: conv.updatedAt.toISOString(),
  };
}

function serializeMessage(msg: typeof aiMessages.$inferSelect) {
  return {
    id: msg.id,
    conversation_id: msg.conversationId,
    role: msg.role,
    content: msg.content,
    citations: msg.citations ?? [],
    model: msg.model,
    created_at: msg.createdAt.toISOString(),
  };
}

// GET /ai/conversations
const listConversationsRoute = createRoute({
  method: 'get',
  path: '/conversations',
  tags: ['AI'],
  summary: 'List AI copilot conversations ordered by most recently updated',
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: 'Conversations list',
      content: {
        'application/json': { schema: z.object({ data: z.array(ConversationSchema) }) },
      },
    },
  },
});

aiCopilotRoutes.openapi(listConversationsRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');

  const rows = await withUserContext(db, userId, async (tx) => {
    return tx
      .select()
      .from(aiConversations)
      .where(and(eq(aiConversations.userId, userId), isNull(aiConversations.deletedAt)))
      .orderBy(desc(aiConversations.updatedAt))
      .limit(50);
  });

  return c.json({ data: rows.map(serializeConversation) }, 200);
});

// POST /ai/conversations
const createConversationRoute = createRoute({
  method: 'post',
  path: '/conversations',
  tags: ['AI'],
  summary: 'Create a new AI copilot conversation',
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      required: false,
      content: {
        'application/json': {
          schema: z.object({
            title: z.string().min(1).max(160).optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Conversation created',
      content: { 'application/json': { schema: z.object({ data: ConversationSchema }) } },
    },
    422: ErrorResponses[422],
  },
});

aiCopilotRoutes.openapi(createConversationRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const rawBody = await c.req.json().catch(() => ({}));
  const parsed = z.object({ title: z.string().min(1).max(160).optional() }).safeParse(rawBody);
  if (!parsed.success) {
    throw parsed.error;
  }

  const created = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .insert(aiConversations)
      .values({
        id: generateUuidV7(),
        userId,
        title: parsed.data.title?.trim() ?? 'Nova conversa',
      })
      .returning();
    return row;
  });

  if (!created) throw new Error('Failed to create conversation');
  return c.json({ data: serializeConversation(created) }, 201);
});

// GET /ai/conversations/:id/messages
const listMessagesRoute = createRoute({
  method: 'get',
  path: '/conversations/{id}/messages',
  tags: ['AI'],
  summary: 'List messages in a copilot conversation',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    200: {
      description: 'Conversation messages',
      content: {
        'application/json': { schema: z.object({ data: z.array(MessageSchema) }) },
      },
    },
    404: ErrorResponses[404],
  },
});

aiCopilotRoutes.openapi(listMessagesRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const messages = await withUserContext(db, userId, async (tx) => {
    const [conv] = await tx
      .select({ id: aiConversations.id })
      .from(aiConversations)
      .where(
        and(
          eq(aiConversations.id, id),
          eq(aiConversations.userId, userId),
          isNull(aiConversations.deletedAt),
        ),
      )
      .limit(1);

    if (!conv) return null;

    return tx
      .select()
      .from(aiMessages)
      .where(and(eq(aiMessages.conversationId, id), eq(aiMessages.userId, userId)))
      .orderBy(asc(aiMessages.createdAt))
      .limit(200);
  });

  if (!messages) throw notFound('Conversation not found.');
  return c.json({ data: messages.map(serializeMessage) }, 200);
});

// POST /ai/conversations/:id/messages (SSE streaming)
const sendMessageRoute = createRoute({
  method: 'post',
  path: '/conversations/{id}/messages',
  tags: ['AI'],
  summary: 'Send prompt and stream financial copilot reply via SSE',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            content: z.string().min(1).max(2000),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Server-Sent Events stream (tool_call, tool_result, token, citations, done, error)',
      content: {
        'text/event-stream': {
          schema: z.string(),
        },
      },
    },
    404: ErrorResponses[404],
    422: ErrorResponses[422],
  },
});

aiCopilotRoutes.openapi(sendMessageRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id: conversationId } = c.req.valid('param');
  const { content } = c.req.valid('json');
  const userContent = content.trim();

  // Verify conversation ownership, persist user message, and load the 20 MOST RECENT messages
  const history = await withUserContext(db, userId, async (tx) => {
    const [conv] = await tx
      .select()
      .from(aiConversations)
      .where(
        and(
          eq(aiConversations.id, conversationId),
          eq(aiConversations.userId, userId),
          isNull(aiConversations.deletedAt),
        ),
      )
      .limit(1);

    if (!conv) return null;

    const priorDesc = await tx
      .select({ role: aiMessages.role, content: aiMessages.content })
      .from(aiMessages)
      .where(and(eq(aiMessages.conversationId, conversationId), eq(aiMessages.userId, userId)))
      .orderBy(desc(aiMessages.createdAt))
      .limit(20);

    await tx.insert(aiMessages).values({
      id: generateUuidV7(),
      conversationId,
      userId,
      role: 'user',
      content: userContent,
      citations: [],
    });

    await tx
      .update(aiConversations)
      .set({ updatedAt: new Date() })
      .where(eq(aiConversations.id, conversationId));

    return priorDesc
      .reverse()
      .filter((m): m is { role: 'user' | 'assistant'; content: string } =>
        m.role === 'user' || m.role === 'assistant',
      );
  });

  if (!history) throw notFound('Conversation not found.');

  const assistantMessageId = generateUuidV7();
  const requestSignal = c.req.raw.signal;

  const sseResponse = streamSSE(c, async (stream) => {
    let closed = false;
    stream.onAbort(() => {
      closed = true;
    });

    // Heartbeat every 10s so Fly Proxy does not idle-timeout long tool-calling streams
    const heartbeat = setInterval(() => {
      if (!closed) {
        void stream.write(': ping\n\n');
      }
    }, 10_000);

    const emit = async (event: CopilotSseEvent) => {
      if (closed) return;
      await stream.writeSSE({
        event: event.event,
        data: JSON.stringify(event.data),
      });
    };

    try {
      // Item 22: Run LLM stream OUTSIDE db.transaction; tools use short transactions via runDb
      const reply = await streamCopilotReply(
        db,
        {
          userId,
          conversationId,
          message: userContent,
          history,
          signal: requestSignal,
          assistantMessageId,
          emitDone: false,
          runDb: (fn) => withUserContext(db, userId, fn),
        },
        emit,
      );

      // Item 25 + A.4: Do NOT persist or emit `done` on rate-limit, client abort, or empty content
      if (reply.rateLimited || reply.aborted || !reply.content.trim()) {
        return;
      }

      await withUserContext(db, userId, async (tx) => {
        await tx.insert(aiMessages).values({
          id: assistantMessageId,
          conversationId,
          userId,
          role: 'assistant',
          content: reply.content,
          citations: reply.citations,
          toolCalls: (reply.toolCalls as Record<string, unknown>[]) ?? null,
          model: reply.model,
        });

        await tx
          .update(aiConversations)
          .set({ updatedAt: new Date() })
          .where(eq(aiConversations.id, conversationId));
      });

      if (!closed) {
        await stream.writeSSE({
          event: 'done',
          data: JSON.stringify({
            message_id: assistantMessageId,
            conversation_id: conversationId,
            model: reply.model,
          }),
        });
      }
    } catch (err) {
      if (!closed) {
        await stream.writeSSE({
          event: 'error',
          data: JSON.stringify({
            code: 'COPILOT_STREAM_ERROR',
            message: err instanceof Error ? err.message : 'Unexpected copilot error',
            retryable: true,
          }),
        });
      }
    } finally {
      clearInterval(heartbeat);
    }
  });

  // Ensure Fly Proxy-friendly SSE headers (streamSSE sets c.header('Cache-Control', 'no-cache'))
  c.header('Content-Type', 'text/event-stream; charset=utf-8');
  c.header('Cache-Control', 'no-cache, no-transform');
  c.header('X-Accel-Buffering', 'no');
  sseResponse.headers.set('Content-Type', 'text/event-stream; charset=utf-8');
  sseResponse.headers.set('Cache-Control', 'no-cache, no-transform');
  sseResponse.headers.set('X-Accel-Buffering', 'no');

  return sseResponse;
});

export { aiCopilotRoutes };
