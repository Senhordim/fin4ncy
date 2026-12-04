import { createProblemDetails, type ProblemDetails, type ProblemValidationError } from '@fin4ncy/shared';

const ERROR_TYPE_BASE = 'https://api.fin4ncy.app/errors';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly type: string;
  readonly errors?: ProblemValidationError[];

  constructor(params: {
    status: number;
    code: string;
    title: string;
    detail: string;
    slug?: string;
    errors?: ProblemValidationError[];
  }) {
    super(params.detail);
    this.name = 'ApiError';
    this.status = params.status;
    this.code = params.code;
    this.title = params.title;
    this.type = `${ERROR_TYPE_BASE}/${params.slug ?? params.code.toLowerCase().replace(/_/g, '-')}`;
    this.errors = params.errors;
  }

  toProblemDetails(instance?: string, traceId?: string): ProblemDetails {
    return createProblemDetails({
      type: this.type,
      title: this.title,
      status: this.status,
      detail: this.message,
      instance,
      code: this.code,
      trace_id: traceId,
      errors: this.errors,
    });
  }
}

export function badRequest(detail: string, code = 'BAD_REQUEST'): ApiError {
  return new ApiError({ status: 400, code, title: 'Bad Request', detail });
}

export function unauthorized(detail = 'Authentication required', code = 'UNAUTHORIZED'): ApiError {
  return new ApiError({ status: 401, code, title: 'Unauthorized', detail });
}

export function forbidden(detail = 'Access denied', code = 'FORBIDDEN'): ApiError {
  return new ApiError({ status: 403, code, title: 'Forbidden', detail });
}

export function notFound(detail = 'Resource not found', code = 'NOT_FOUND'): ApiError {
  return new ApiError({ status: 404, code, title: 'Not Found', detail });
}

export function conflict(detail: string, code = 'CONFLICT'): ApiError {
  return new ApiError({ status: 409, code, title: 'Conflict', detail });
}

export function unprocessable(
  detail: string,
  errors?: ProblemValidationError[],
  code = 'VALIDATION_ERROR',
): ApiError {
  return new ApiError({
    status: 422,
    code,
    title: 'Validation Failed',
    detail,
    errors,
  });
}

export function tooManyRequests(detail = 'Rate limit exceeded'): ApiError {
  return new ApiError({
    status: 429,
    code: 'RATE_LIMIT_EXCEEDED',
    title: 'Too Many Requests',
    detail,
  });
}
