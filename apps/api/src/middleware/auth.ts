import { createMiddleware } from 'hono/factory';
import { forbidden, unauthorized } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/jwt.js';
import type { AppEnv } from '../types.js';

export const REFRESH_COOKIE_NAME = 'fin4ncy_refresh';
export const CSRF_HEADER_NAME = 'X-Requested-With';
export const CSRF_HEADER_VALUE = 'fin4ncy-web';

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

  await next();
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
