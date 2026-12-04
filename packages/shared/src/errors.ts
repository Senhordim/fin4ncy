/**
 * RFC 7807 Problem Details contract shared by REST API responses and frontend clients.
 */

export interface ProblemValidationError {
  field: string;
  message: string;
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance?: string;
  code: string;
  trace_id?: string;
  errors?: ProblemValidationError[];
}

export function createProblemDetails(params: ProblemDetails): ProblemDetails {
  return {
    type: params.type,
    title: params.title,
    status: params.status,
    detail: params.detail,
    ...(params.instance !== undefined ? { instance: params.instance } : {}),
    code: params.code,
    ...(params.trace_id !== undefined ? { trace_id: params.trace_id } : {}),
    ...(params.errors !== undefined ? { errors: params.errors } : {}),
  };
}
