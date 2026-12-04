import { createRoute, z } from '@hono/zod-openapi';
import { and, asc, eq, ilike, isNull, tags, withUserContext } from '@fin4ncy/db';
import { generateUuidV7, slugify } from '@fin4ncy/shared';
import { notFound } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { createRouter } from '../types.js';
import { ErrorResponses, HexColorSchema, UuidSchema } from './schemas.js';

const tagRoutes = createRouter();
tagRoutes.use('*', requireAuth);

const TagSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    slug: z.string(),
    color: z.string(),
  })
  .openapi('Tag');

function serializeTag(t: typeof tags.$inferSelect) {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    color: t.color.trim(),
  };
}

const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Tags'],
  summary: 'List user tags',
  security: [{ bearerAuth: [] }],
  request: {
    query: z.object({ q: z.string().max(48).optional() }),
  },
  responses: {
    200: {
      description: 'Tags list',
      content: { 'application/json': { schema: z.object({ data: z.array(TagSchema) }) } },
    },
  },
});

tagRoutes.openapi(listRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { q } = c.req.valid('query');

  const rows = await withUserContext(db, userId, async (tx) => {
    const conditions = [eq(tags.userId, userId), isNull(tags.deletedAt)];
    if (q) conditions.push(ilike(tags.name, `%${q}%`));
    return tx
      .select()
      .from(tags)
      .where(and(...conditions))
      .orderBy(asc(tags.name));
  });

  return c.json({ data: rows.map(serializeTag) }, 200);
});

const createTagRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Tags'],
  summary: 'Create a tag',
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(1).max(48),
            color: HexColorSchema.optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Tag created',
      content: { 'application/json': { schema: z.object({ data: TagSchema }) } },
    },
    409: ErrorResponses[409],
  },
});

tagRoutes.openapi(createTagRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');

  const created = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .insert(tags)
      .values({
        id: generateUuidV7(),
        userId,
        name: body.name.trim(),
        slug: slugify(body.name).slice(0, 56),
        color: body.color ?? '#6366F1',
      })
      .returning();
    return row;
  });

  if (!created) throw new Error('Failed to create tag');
  return c.json({ data: serializeTag(created) }, 201);
});

const updateTagRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Tags'],
  summary: 'Update tag name or color',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(1).max(48).optional(),
            color: HexColorSchema.optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Tag updated',
      content: { 'application/json': { schema: z.object({ data: TagSchema }) } },
    },
    404: ErrorResponses[404],
  },
});

tagRoutes.openapi(updateTagRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const body = c.req.valid('json');

  const updated = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .update(tags)
      .set({
        ...(body.name !== undefined
          ? { name: body.name.trim(), slug: slugify(body.name).slice(0, 56) }
          : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(tags.id, id), eq(tags.userId, userId), isNull(tags.deletedAt)))
      .returning();
    return row;
  });

  if (!updated) throw notFound('Tag not found.');
  return c.json({ data: serializeTag(updated) }, 200);
});

const deleteTagRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Tags'],
  summary: 'Soft-delete a tag',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    204: { description: 'Tag deleted' },
    404: ErrorResponses[404],
  },
});

tagRoutes.openapi(deleteTagRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const deleted = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .update(tags)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(tags.id, id), eq(tags.userId, userId), isNull(tags.deletedAt)))
      .returning({ id: tags.id });
    return row;
  });

  if (!deleted) throw notFound('Tag not found.');
  return c.body(null, 204);
});

export { tagRoutes };
