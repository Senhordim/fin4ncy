import { OpenAPIHono } from '@hono/zod-openapi';
import type { DbClient } from '@fin4ncy/db';
import { createProblemDetails } from '@fin4ncy/shared';

export interface AppVariables {
  db: DbClient;
  traceId: string;
  userId: string;
  userEmail: string;
}

export interface AppEnv {
  Variables: AppVariables;
}

export function createRouter(): OpenAPIHono<AppEnv> {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const traceId = c.get('traceId');
        const problem = createProblemDetails({
          type: 'https://api.fin4ncy.app/errors/validation-error',
          title: 'Validation Failed',
          status: 422,
          detail: 'One or more fields failed validation.',
          instance: c.req.path,
          code: 'VALIDATION_ERROR',
          trace_id: traceId,
          errors: result.error.issues.map((issue) => ({
            field: issue.path.join('.') || 'body',
            message: issue.message,
          })),
        });
        return c.json(problem, 422, { 'Content-Type': 'application/problem+json' });
      }
      return undefined;
    },
  });
}
