import { createRoute, z } from '@hono/zod-openapi';
import { and, asc, categories, eq, isNull, withUserContext } from '@fin4ncy/db';
import { generateUuidV7, slugify } from '@fin4ncy/shared';
import { conflict, notFound, unprocessable } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';
import { createRouter } from '../types.js';
import { CategoryKindSchema, ErrorResponses, HexColorSchema, UuidSchema } from './schemas.js';

const categoryRoutes = createRouter();
categoryRoutes.use('*', requireAuth);

const BaseCategorySchema = z.object({
  id: UuidSchema,
  parent_id: UuidSchema.nullable(),
  level: z.number().int(),
  kind: CategoryKindSchema,
  name: z.string(),
  slug: z.string(),
  icon: z.string(),
  color: z.string(),
  sort_order: z.number().int(),
  is_system: z.boolean(),
  is_archived: z.boolean(),
});

const CategorySchema = BaseCategorySchema.extend({
  subcategories: z.array(BaseCategorySchema).optional(),
}).openapi('Category');

function serializeCategory(cat: typeof categories.$inferSelect) {
  return {
    id: cat.id,
    parent_id: cat.parentId,
    level: cat.level,
    kind: cat.kind,
    name: cat.name,
    slug: cat.slug,
    icon: cat.icon,
    color: cat.color.trim(),
    sort_order: cat.sortOrder,
    is_system: cat.isSystem,
    is_archived: cat.isArchived,
  };
}

// GET /categories
const listRoute = createRoute({
  method: 'get',
  path: '/',
  tags: ['Categories'],
  summary: 'List categories (tree or flat, max 2 levels)',
  security: [{ bearerAuth: [] }],
  request: {
    query: z.object({
      format: z.enum(['tree', 'flat']).default('tree'),
      kind: CategoryKindSchema.optional(),
      include_archived: z
        .enum(['true', 'false'])
        .optional()
        .transform((v) => v === 'true'),
    }),
  },
  responses: {
    200: {
      description: 'Categories list or tree',
      content: {
        'application/json': { schema: z.object({ data: z.array(CategorySchema) }) },
      },
    },
  },
});

categoryRoutes.openapi(listRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { format, kind, include_archived } = c.req.valid('query');

  const rows = await withUserContext(db, userId, async (tx) => {
    const conditions = [eq(categories.userId, userId), isNull(categories.deletedAt)];
    if (kind) conditions.push(eq(categories.kind, kind));
    if (!include_archived) conditions.push(eq(categories.isArchived, false));

    return tx
      .select()
      .from(categories)
      .where(and(...conditions))
      .orderBy(asc(categories.level), asc(categories.sortOrder), asc(categories.name));
  });

  if (format === 'flat') {
    return c.json({ data: rows.map(serializeCategory) }, 200);
  }

  const childrenByParent = new Map<string, ReturnType<typeof serializeCategory>[]>();
  const roots: Array<ReturnType<typeof serializeCategory> & { subcategories: ReturnType<typeof serializeCategory>[] }> = [];

  for (const row of rows) {
    const serialized = serializeCategory(row);
    if (row.parentId) {
      const list = childrenByParent.get(row.parentId) ?? [];
      list.push(serialized);
      childrenByParent.set(row.parentId, list);
    } else {
      roots.push({ ...serialized, subcategories: [] });
    }
  }

  for (const root of roots) {
    root.subcategories = childrenByParent.get(root.id) ?? [];
  }

  return c.json({ data: roots }, 200);
});

// POST /categories
const createCategoryRoute = createRoute({
  method: 'post',
  path: '/',
  tags: ['Categories'],
  summary: 'Create a root category (level 1) or subcategory (level 2)',
  security: [{ bearerAuth: [] }],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            parent_id: UuidSchema.nullable().optional(),
            kind: CategoryKindSchema,
            name: z.string().min(1).max(80),
            icon: z.string().max(48).optional(),
            color: HexColorSchema.optional(),
            sort_order: z.number().int().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Category created',
      content: { 'application/json': { schema: z.object({ data: CategorySchema }) } },
    },
    422: ErrorResponses[422],
  },
});

categoryRoutes.openapi(createCategoryRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const body = c.req.valid('json');
  const parentId = body.parent_id ?? null;

  const created = await withUserContext(db, userId, async (tx) => {
    let level = 1;
    let slugBase = slugify(body.name);

    if (parentId) {
      const [parent] = await tx
        .select()
        .from(categories)
        .where(and(eq(categories.id, parentId), eq(categories.userId, userId), isNull(categories.deletedAt)))
        .limit(1);

      if (!parent) {
        throw unprocessable('Parent category does not exist.', [
          { field: 'parent_id', message: 'Parent category not found' },
        ]);
      }
      if (parent.level !== 1) {
        throw unprocessable('Maximum category hierarchy depth is 2 levels.', [
          { field: 'parent_id', message: 'Cannot nest a subcategory under another subcategory' },
        ]);
      }
      if (parent.kind !== body.kind) {
        throw unprocessable('Subcategory kind must match parent category kind.', [
          { field: 'kind', message: `Expected kind "${parent.kind}"` },
        ]);
      }
      level = 2;
      slugBase = `${parent.slug}-${slugBase}`;
    }

    const [row] = await tx
      .insert(categories)
      .values({
        id: generateUuidV7(),
        userId,
        parentId,
        level,
        kind: body.kind,
        name: body.name.trim(),
        slug: slugBase.slice(0, 96),
        icon: body.icon ?? 'tag',
        color: body.color ?? '#64748B',
        sortOrder: body.sort_order ?? 100,
        isSystem: false,
      })
      .returning();

    return row;
  });

  if (!created) throw new Error('Failed to create category');
  return c.json({ data: serializeCategory(created) }, 201);
});

// PATCH /categories/:id
const updateCategoryRoute = createRoute({
  method: 'patch',
  path: '/{id}',
  tags: ['Categories'],
  summary: 'Update category name, icon, color, sort_order, or archive status',
  security: [{ bearerAuth: [] }],
  request: {
    params: z.object({ id: UuidSchema }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(1).max(80).optional(),
            icon: z.string().max(48).optional(),
            color: HexColorSchema.optional(),
            sort_order: z.number().int().optional(),
            is_archived: z.boolean().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Category updated',
      content: { 'application/json': { schema: z.object({ data: CategorySchema }) } },
    },
    404: ErrorResponses[404],
  },
});

categoryRoutes.openapi(updateCategoryRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');
  const body = c.req.valid('json');

  const updated = await withUserContext(db, userId, async (tx) => {
    const [row] = await tx
      .update(categories)
      .set({
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.icon !== undefined ? { icon: body.icon } : {}),
        ...(body.color !== undefined ? { color: body.color } : {}),
        ...(body.sort_order !== undefined ? { sortOrder: body.sort_order } : {}),
        ...(body.is_archived !== undefined ? { isArchived: body.is_archived } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(categories.id, id), eq(categories.userId, userId), isNull(categories.deletedAt)))
      .returning();
    return row;
  });

  if (!updated) throw notFound('Category not found.');
  return c.json({ data: serializeCategory(updated) }, 200);
});

// DELETE /categories/:id
const deleteCategoryRoute = createRoute({
  method: 'delete',
  path: '/{id}',
  tags: ['Categories'],
  summary: 'Soft-delete a category',
  security: [{ bearerAuth: [] }],
  request: { params: z.object({ id: UuidSchema }) },
  responses: {
    204: { description: 'Category soft-deleted' },
    404: ErrorResponses[404],
    409: ErrorResponses[409],
  },
});

categoryRoutes.openapi(deleteCategoryRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');
  const { id } = c.req.valid('param');

  const deleted = await withUserContext(db, userId, async (tx) => {
    const activeChildren = await tx
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(
          eq(categories.parentId, id),
          eq(categories.userId, userId),
          isNull(categories.deletedAt),
        ),
      )
      .limit(1);

    if (activeChildren.length > 0) {
      throw conflict(
        'Cannot delete category with active subcategories.',
        'CATEGORY_HAS_CHILDREN',
      );
    }

    const [row] = await tx
      .update(categories)
      .set({ deletedAt: new Date(), isArchived: true, updatedAt: new Date() })
      .where(and(eq(categories.id, id), eq(categories.userId, userId), isNull(categories.deletedAt)))
      .returning({ id: categories.id });
    return row;
  });

  if (!deleted) throw notFound('Category not found.');
  return c.body(null, 204);
});

export { categoryRoutes };
