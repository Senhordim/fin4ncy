import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { createDb, type DbClient } from '@fin4ncy/db';
import { generateUuidV7 } from '@fin4ncy/shared';
import { getAllowedOrigins, getEnv } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { rateLimit } from './middleware/rate-limit.js';
import { accountRoutes } from './routes/accounts.js';
import { aiCopilotRoutes } from './routes/ai-copilot.js';
import { analyticsRoutes } from './routes/analytics.js';
import { authRoutes } from './routes/auth.js';
import { budgetRoutes } from './routes/budgets.js';
import { ruleRoutes } from './routes/categorization-rules.js';
import { categoryRoutes } from './routes/categories.js';
import { healthRoutes } from './routes/health.js';
import { importRoutes } from './routes/imports.js';
import { tagRoutes } from './routes/tags.js';
import { transactionRoutes } from './routes/transactions.js';
import { createRouter } from './types.js';

export interface CreateAppOptions {
  db?: DbClient;
}

export function createApp(options: CreateAppOptions = {}) {
  const env = getEnv();
  const db = options.db ?? createDb(env.DATABASE_URL).db;
  const allowedOrigins = getAllowedOrigins(env);

  const app = createRouter();

  // Security headers & CORS
  app.use('*', secureHeaders());
  app.use(
    '/api/*',
    cors({
      origin: (origin) => {
        if (!origin) return allowedOrigins[0] ?? '*';
        return allowedOrigins.includes(origin) ? origin : '';
      },
      credentials: true,
      allowHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Requested-With'],
      allowMethods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      exposeHeaders: ['Idempotency-Replayed', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'],
      maxAge: 600,
    }),
  );

  // Inject DB client & sanitized traceId on every request
  const REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
  app.use('*', async (c, next) => {
    const incomingId = c.req.header('x-request-id')?.trim();
    const traceId = incomingId && REQUEST_ID_RE.test(incomingId) ? incomingId : generateUuidV7();
    c.set('db', db);
    c.set('traceId', traceId);
    c.header('X-Trace-Id', traceId);
    await next();
  });

  // Global rate limit for /api/v1
  app.use('/api/v1/*', rateLimit({ windowMs: 60_000, max: 120, keyPrefix: 'api' }));

  // Error & 404 handlers (RFC 7807)
  app.onError(errorHandler);
  app.notFound(notFoundHandler);

  // OpenAPI 3.1 Security Schemes
  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  });

  // Health probes (root)
  app.route('/', healthRoutes);

  // API v1 routes
  app.route('/api/v1/auth', authRoutes);
  app.route('/api/v1/accounts', accountRoutes);
  app.route('/api/v1/categories', categoryRoutes);
  app.route('/api/v1/tags', tagRoutes);
  app.route('/api/v1/categorization-rules', ruleRoutes);
  app.route('/api/v1/transactions', transactionRoutes);
  app.route('/api/v1/budgets', budgetRoutes);
  app.route('/api/v1/analytics', analyticsRoutes);
  app.route('/api/v1/imports', importRoutes);
  app.route('/api/v1/ai', aiCopilotRoutes);

  // OpenAPI 3.1 JSON document
  app.doc31('/api/v1/openapi.json', {
    openapi: '3.1.0',
    info: {
      title: 'fin4ncy REST API',
      version: '1.0.0',
      description:
        'AI-first, Mobile-first personal finance REST API. Monetary amounts in integer cents (amount_cents), ISO 4217 currency (default BRL), UUIDv7 IDs, RFC 7807 Problem Details.',
    },
    servers: [
      { url: '/api/v1', description: 'Relative API v1 base' },
    ],
  });

  return app;
}
