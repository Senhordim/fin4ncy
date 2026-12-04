import { createMiddleware } from 'hono/factory';
import { getAllowedOrigins, getEnv } from '../config/env.js';
import { forbidden, unauthorized } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/jwt.js';
import { rateLimit } from './rate-limit.js';
import type { AppEnv } from '../types.js';

export const REFRESH_COOKIE_NAME = 'fin4ncy_refresh';
export const CSRF_HEADER_NAME = 'X-Requested-With';
export const CSRF_HEADER_VALUE = 'fin4ncy-web';

const authenticatedUserRateLimit = rateLimit({
  windowMs: 60_000,
  max: 120,
  keyPrefix: 'api',
});

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const authHeader = c.req.header('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw unauthorized('Missing or invalid Authorization Bearer token');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw unauthorized('Empty Bearer token');
  }

  try {
    const payload = await verifyAccessToken(token);
    c.set('userId', payload.sub);
    c.set('userEmail', payload.email);
  } catch {
    throw unauthorized('Invalid or expired access token', 'INVALID_TOKEN');
  }

  // Item 13: Apply per-userId rate limit AFTER authentication populates userId
  await authenticatedUserRateLimit(c, next);
});

export const requireCsrfHeader = createMiddleware<AppEnv>(async (c, next) => {
  const headerValue = c.req.header(CSRF_HEADER_NAME);
  if (headerValue !== CSRF_HEADER_VALUE) {
    throw forbidden(
      `Missing or invalid ${CSRF_HEADER_NAME} header`,
      'CSRF_HEADER_REQUIRED',
    );
  }
  await next();
});

export const requireAllowedOrigin = createMiddleware<AppEnv>(async (c, next) => {
  const env = getEnv();
  const allowedOrigins = getAllowedOrigins(env);
  const originHeader = c.req.header('Origin')?.trim();
  const refererHeader = c.req.header('Referer')?.trim();

  let requestOrigin: string | null = null;
  if (originHeader) {
    requestOrigin = originHeader;
  } else if (refererHeader) {
    try {
      requestOrigin = new URL(refererHeader).origin;
    } catch {
      throw forbidden('Invalid Referer header.', 'ORIGIN_NOT_ALLOWED');
    }
  }

  if (requestOrigin) {
    if (!allowedOrigins.includes(requestOrigin)) {
      throw forbidden('Request Origin/Referer is not allowed.', 'ORIGIN_NOT_ALLOWED');
    }
  } else if (env.NODE_ENV === 'production') {
    throw forbidden('Origin or Referer header is required.', 'ORIGIN_NOT_ALLOWED');
  }

  await next();
});
