import { createRoute, z } from '@hono/zod-openapi';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  and,
  eq,
  isNull,
  refreshTokens,
  seedDefaultCategoriesForUser,
  sql,
  users,
} from '@fin4ncy/db';
import { DEFAULT_AI_CONFIDENCE_THRESHOLD, generateUuidV7 } from '@fin4ncy/shared';
import { getEnv, isCookieSecure } from '../config/env.js';
import { conflict, notFound, unauthorized } from '../lib/errors.js';
import {
  generateOpaqueRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from '../lib/jwt.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import {
  REFRESH_COOKIE_NAME,
  requireAllowedOrigin,
  requireAuth,
  requireCsrfHeader,
} from '../middleware/auth.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { createRouter } from '../types.js';
import { CurrencySchema, ErrorResponses, UuidSchema } from './schemas.js';

const authRoutes = createRouter();

const UserProfileSchema = z
  .object({
    id: UuidSchema,
    name: z.string(),
    email: z.string().email(),
    default_currency: CurrencySchema,
    ai_confidence_threshold: z.number(),
    created_at: z.string(),
  })
  .openapi('UserProfile');

const AuthResponseSchema = z
  .object({
    access_token: z.string(),
    expires_in: z.number().int(),
    user: UserProfileSchema,
  })
  .openapi('AuthResponse');

function serializeUser(u: typeof users.$inferSelect) {
  return {
    id: u.id,
    name: u.fullName,
    email: u.email,
    default_currency: u.defaultCurrency.trim(),
    ai_confidence_threshold: Number(u.aiConfidenceThreshold ?? DEFAULT_AI_CONFIDENCE_THRESHOLD),
    created_at: u.createdAt.toISOString(),
  };
}

function setRefreshCookie(c: Parameters<typeof setCookie>[0], rawToken: string) {
  const env = getEnv();
  const maxAge = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60;
  setCookie(c, REFRESH_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isCookieSecure(env),
    sameSite: 'Lax',
    path: '/api/v1/auth',
    maxAge,
    ...(env.COOKIE_DOMAIN && env.COOKIE_DOMAIN !== 'localhost'
      ? { domain: env.COOKIE_DOMAIN }
      : {}),
  });
}

function clearRefreshCookie(c: Parameters<typeof deleteCookie>[0]) {
  const env = getEnv();
  deleteCookie(c, REFRESH_COOKIE_NAME, {
    path: '/api/v1/auth',
    ...(env.COOKIE_DOMAIN && env.COOKIE_DOMAIN !== 'localhost'
      ? { domain: env.COOKIE_DOMAIN }
      : {}),
  });
}

const authRateLimit = rateLimit({ windowMs: 60_000, max: 15, keyPrefix: 'auth' });

// Pre-computed scrypt hash used for constant-time dummy password verification when user is not found
const DUMMY_PASSWORD_HASH =
  'scrypt$0123456789abcdef0123456789abcdef$' + '0'.repeat(128);

// POST /auth/register
const registerRoute = createRoute({
  method: 'post',
  path: '/register',
  tags: ['Auth'],
  summary: 'Register a new user and seed default categories',
  middleware: [authRateLimit] as const,
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            name: z.string().min(2).max(120),
            email: z.string().email().max(320),
            password: z.string().min(8).max(128),
            default_currency: CurrencySchema.optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'User created',
      content: { 'application/json': { schema: AuthResponseSchema } },
    },
    409: ErrorResponses[409],
    422: ErrorResponses[422],
  },
});

authRoutes.openapi(registerRoute, async (c) => {
  const body = c.req.valid('json');
  const db = c.get('db');
  const normalizedEmail = body.email.trim().toLowerCase();

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(and(sql`LOWER(${users.email}) = ${normalizedEmail}`, isNull(users.deletedAt)))
    .limit(1);

  if (existing.length > 0) {
    throw conflict('An account with this email already exists.', 'EMAIL_ALREADY_EXISTS');
  }

  const passwordHash = await hashPassword(body.password);
  const userId = generateUuidV7();
  const rawRefresh = generateOpaqueRefreshToken();
  const refreshHash = hashRefreshToken(rawRefresh);
  const refreshTtlMs = getEnv().REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

  const createdUser = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(users)
      .values({
        id: userId,
        email: normalizedEmail,
        fullName: body.name.trim(),
        passwordHash,
        defaultCurrency: body.default_currency ?? 'BRL',
      })
      .returning();

    if (!inserted) {
      throw new Error('Failed to insert user');
    }

    await tx.execute(sql`SELECT set_config('app.current_user_id', ${userId}, true)`);
    await seedDefaultCategoriesForUser(tx, userId);

    await tx.insert(refreshTokens).values({
      id: generateUuidV7(),
      userId,
      tokenHash: refreshHash,
      familyId: generateUuidV7(),
      userAgent: c.req.header('user-agent')?.slice(0, 255) ?? null,
      ipAddress: c.req.header('fly-client-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0] ?? null,
      expiresAt: new Date(Date.now() + refreshTtlMs),
    });

    return inserted;
  });

  const { token, expiresIn } = await signAccessToken({
    sub: createdUser.id,
    email: createdUser.email,
  });
  setRefreshCookie(c, rawRefresh);

  return c.json(
    {
      access_token: token,
      expires_in: expiresIn,
      user: serializeUser(createdUser),
    },
    201,
  );
});

// POST /auth/login
const loginRoute = createRoute({
  method: 'post',
  path: '/login',
  tags: ['Auth'],
  summary: 'Authenticate user and issue Access JWT + HttpOnly refresh cookie',
  middleware: [authRateLimit] as const,
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            email: z.string().email(),
            password: z.string().min(1),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Authenticated',
      content: { 'application/json': { schema: AuthResponseSchema } },
    },
    401: ErrorResponses[401],
    422: ErrorResponses[422],
  },
});

authRoutes.openapi(loginRoute, async (c) => {
  const body = c.req.valid('json');
  const db = c.get('db');
  const normalizedEmail = body.email.trim().toLowerCase();

  const [user] = await db
    .select()
    .from(users)
    .where(and(sql`LOWER(${users.email}) = ${normalizedEmail}`, isNull(users.deletedAt)))
    .limit(1);

  if (!user || !user.passwordHash) {
    // Anti timing-attack: execute scrypt verification even when user does not exist
    await verifyPassword(body.password, DUMMY_PASSWORD_HASH);
    throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
  }

  const valid = await verifyPassword(body.password, user.passwordHash);
  if (!valid) {
    throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
  }

  const rawRefresh = generateOpaqueRefreshToken();
  const refreshHash = hashRefreshToken(rawRefresh);
  const refreshTtlMs = getEnv().REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_user_id', ${user.id}, true)`);
    await tx.insert(refreshTokens).values({
      id: generateUuidV7(),
      userId: user.id,
      tokenHash: refreshHash,
      familyId: generateUuidV7(),
      userAgent: c.req.header('user-agent')?.slice(0, 255) ?? null,
      ipAddress: c.req.header('fly-client-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0] ?? null,
      expiresAt: new Date(Date.now() + refreshTtlMs),
    });
  });

  const { token, expiresIn } = await signAccessToken({ sub: user.id, email: user.email });
  setRefreshCookie(c, rawRefresh);

  return c.json(
    {
      access_token: token,
      expires_in: expiresIn,
      user: serializeUser(user),
    },
    200,
  );
});

// POST /auth/refresh
const refreshRoute = createRoute({
  method: 'post',
  path: '/refresh',
  tags: ['Auth'],
  summary: 'Rotate HttpOnly refresh token cookie and issue a new Access JWT',
  middleware: [requireCsrfHeader, requireAllowedOrigin, authRateLimit] as const,
  responses: {
    200: {
      description: 'Token rotated',
      content: { 'application/json': { schema: AuthResponseSchema } },
    },
    401: ErrorResponses[401],
  },
});

authRoutes.openapi(refreshRoute, async (c) => {
  const rawToken = getCookie(c, REFRESH_COOKIE_NAME);
  if (!rawToken) {
    throw unauthorized('Missing refresh token cookie.', 'REFRESH_TOKEN_MISSING');
  }

  const db = c.get('db');
  const tokenHash = hashRefreshToken(rawToken);

  const [stored] = await db
    .select()
    .from(refreshTokens)
    .where(eq(refreshTokens.tokenHash, tokenHash))
    .limit(1);

  if (!stored) {
    clearRefreshCookie(c);
    throw unauthorized('Invalid refresh token.', 'REFRESH_TOKEN_INVALID');
  }

  if (stored.expiresAt <= new Date()) {
    clearRefreshCookie(c);
    throw unauthorized('Refresh token expired.', 'REFRESH_TOKEN_EXPIRED');
  }

  const nextRawRefresh = generateOpaqueRefreshToken();
  const nextRefreshHash = hashRefreshToken(nextRawRefresh);
  const nextId = generateUuidV7();
  const refreshTtlMs = getEnv().REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

  const rotatedUser = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.current_user_id', ${stored.userId}, true)`);

    // Atomic single-use claim: only one concurrent request can revoke an unrevoked token
    const claimed = await tx
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.id, stored.id), isNull(refreshTokens.revokedAt)))
      .returning();

    if (claimed.length === 0) {
      // Reuse detected (already rotated or concurrent race lost): revoke entire session family
      await tx
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.familyId, stored.familyId), isNull(refreshTokens.revokedAt)));
      return { reuseDetected: true as const };
    }

    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.id, stored.userId), isNull(users.deletedAt)))
      .limit(1);

    if (!user) {
      return { reuseDetected: false as const, user: null };
    }

    await tx.insert(refreshTokens).values({
      id: nextId,
      userId: user.id,
      tokenHash: nextRefreshHash,
      familyId: stored.familyId,
      userAgent: c.req.header('user-agent')?.slice(0, 255) ?? null,
      ipAddress: c.req.header('fly-client-ip') ?? null,
      expiresAt: new Date(Date.now() + refreshTtlMs),
    });

    await tx
      .update(refreshTokens)
      .set({ replacedByTokenId: nextId })
      .where(eq(refreshTokens.id, stored.id));

    return { reuseDetected: false as const, user };
  });

  if (rotatedUser.reuseDetected) {
    clearRefreshCookie(c);
    throw unauthorized('Refresh token reuse detected; session family revoked.', 'TOKEN_REUSE_DETECTED');
  }

  if (!rotatedUser.user) {
    clearRefreshCookie(c);
    throw unauthorized('User not found.', 'USER_NOT_FOUND');
  }

  const { token, expiresIn } = await signAccessToken({
    sub: rotatedUser.user.id,
    email: rotatedUser.user.email,
  });
  setRefreshCookie(c, nextRawRefresh);

  return c.json(
    {
      access_token: token,
      expires_in: expiresIn,
      user: serializeUser(rotatedUser.user),
    },
    200,
  );
});

// POST /auth/logout
const logoutRoute = createRoute({
  method: 'post',
  path: '/logout',
  tags: ['Auth'],
  summary: 'Revoke current refresh token session family and clear cookie',
  middleware: [requireCsrfHeader, requireAllowedOrigin] as const,
  responses: {
    204: { description: 'Logged out' },
  },
});

authRoutes.openapi(logoutRoute, async (c) => {
  const rawToken = getCookie(c, REFRESH_COOKIE_NAME);
  if (rawToken) {
    const db = c.get('db');
    const tokenHash = hashRefreshToken(rawToken);
    const [stored] = await db
      .select({ familyId: refreshTokens.familyId })
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .limit(1);

    if (stored) {
      await db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.familyId, stored.familyId), isNull(refreshTokens.revokedAt)));
    }
  }
  clearRefreshCookie(c);
  return c.body(null, 204);
});

// GET /auth/me
const meRoute = createRoute({
  method: 'get',
  path: '/me',
  tags: ['Auth'],
  summary: 'Get authenticated user profile',
  security: [{ bearerAuth: [] }],
  middleware: [requireAuth] as const,
  responses: {
    200: {
      description: 'User profile',
      content: {
        'application/json': {
          schema: z.object({ data: UserProfileSchema }),
        },
      },
    },
    401: ErrorResponses[401],
    404: ErrorResponses[404],
  },
});

authRoutes.openapi(meRoute, async (c) => {
  const userId = c.get('userId');
  const db = c.get('db');

  const [user] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.deletedAt)))
    .limit(1);

  if (!user) {
    throw notFound('User not found.');
  }

  return c.json({ data: serializeUser(user) }, 200);
});

export { authRoutes };
