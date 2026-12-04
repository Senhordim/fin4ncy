import type { ErrorHandler, NotFoundHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';
import { createProblemDetails } from '@fin4ncy/shared';
import { ApiError } from '../lib/errors.js';
import type { AppEnv } from '../types.js';

function getPgErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null) {
    const rec = err as { code?: unknown; cause?: { code?: unknown } };
    if (typeof rec.code === 'string') return rec.code;
    if (typeof rec.cause?.code === 'string') return rec.cause.code;
  }
  return undefined;
}

export const errorHandler: ErrorHandler<AppEnv> = (err, c) => {
  const traceId = c.get('traceId');

  if (err instanceof ApiError) {
    return c.json(err.toProblemDetails(c.req.path, traceId), err.status as 400, {
      'Content-Type': 'application/problem+json',
    });
  }

  if (err instanceof ZodError) {
    const problem = createProblemDetails({
      type: 'https://api.fin4ncy.app/errors/validation-error',
      title: 'Validation Failed',
      status: 422,
      detail: 'One or more fields failed validation.',
      instance: c.req.path,
      code: 'VALIDATION_ERROR',
      trace_id: traceId,
      errors: err.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    });
    return c.json(problem, 422, { 'Content-Type': 'application/problem+json' });
  }

  if (err instanceof HTTPException) {
    const status = err.status;
    const problem = createProblemDetails({
      type: `https://api.fin4ncy.app/errors/http-${status}`,
      title: err.message || 'HTTP Error',
      status,
      detail: err.message || 'Request failed',
      instance: c.req.path,
      code: `HTTP_${status}`,
      trace_id: traceId,
    });
    return c.json(problem, status, { 'Content-Type': 'application/problem+json' });
  }

  const pgCode = getPgErrorCode(err);
  if (pgCode === '23505') {
    const problem = createProblemDetails({
      type: 'https://api.fin4ncy.app/errors/conflict',
      title: 'Conflict',
      status: 409,
      detail: 'A resource with the same unique attributes already exists.',
      instance: c.req.path,
      code: 'UNIQUE_CONFLICT',
      trace_id: traceId,
    });
    return c.json(problem, 409, { 'Content-Type': 'application/problem+json' });
  }
  if (pgCode === '23503' || pgCode === '23514') {
    const problem = createProblemDetails({
      type: 'https://api.fin4ncy.app/errors/constraint-violation',
      title: 'Constraint Violation',
      status: 422,
      detail: 'The operation violates a domain or referential integrity constraint.',
      instance: c.req.path,
      code: 'CONSTRAINT_VIOLATION',
      trace_id: traceId,
    });
    return c.json(problem, 422, { 'Content-Type': 'application/problem+json' });
  }
  if (pgCode === '22P02') {
    const problem = createProblemDetails({
      type: 'https://api.fin4ncy.app/errors/invalid-syntax',
      title: 'Invalid Input Syntax',
      status: 400,
      detail: 'Malformed identifier or input value.',
      instance: c.req.path,
      code: 'INVALID_SYNTAX',
      trace_id: traceId,
    });
    return c.json(problem, 400, { 'Content-Type': 'application/problem+json' });
  }

  if (process.env.NODE_ENV !== 'test') {
    console.error(`[${traceId}] Unhandled error:`, err);
  }

  const problem = createProblemDetails({
    type: 'https://api.fin4ncy.app/errors/internal-server-error',
    title: 'Internal Server Error',
    status: 500,
    detail: 'An unexpected error occurred.',
    instance: c.req.path,
    code: 'INTERNAL_SERVER_ERROR',
    trace_id: traceId,
  });
  return c.json(problem, 500, { 'Content-Type': 'application/problem+json' });
};

export const notFoundHandler: NotFoundHandler<AppEnv> = (c) => {
  const traceId = c.get('traceId');
  const problem = createProblemDetails({
    type: 'https://api.fin4ncy.app/errors/not-found',
    title: 'Not Found',
    status: 404,
    detail: `Route ${c.req.method} ${c.req.path} not found.`,
    instance: c.req.path,
    code: 'ROUTE_NOT_FOUND',
    trace_id: traceId,
  });
  return c.json(problem, 404, { 'Content-Type': 'application/problem+json' });
};
