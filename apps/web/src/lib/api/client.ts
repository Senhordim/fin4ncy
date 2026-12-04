import { browser } from '$app/environment';
import { env } from '$env/dynamic/public';
import { generateUuidV7, type ProblemDetails } from '@fin4ncy/shared';
import type {
  Account,
  AnalyticsSummary,
  AuthResponse,
  BudgetWithProgress,
  CategorizationRule,
  Category,
  CreateTransactionInput,
  CursorPage,
  RecategorizeResponse,
  Transaction,
  UserProfile
} from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly problem: ProblemDetails;

  constructor(problem: ProblemDetails) {
    super(problem.detail || problem.title || 'Erro na requisição');
    this.name = 'ApiError';
    this.status = problem.status;
    this.problem = problem;
  }
}

let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function getApiBaseUrl(): string {
  const configured =
    env.PUBLIC_API_BASE_URL ||
    (import.meta.env.VITE_API_BASE_URL as string | undefined) ||
    'http://localhost:3000/api/v1';
  return configured.replace(/\/+$/, '');
}

async function parseProblemDetails(res: Response): Promise<ProblemDetails> {
  try {
    const body = (await res.json()) as Partial<ProblemDetails>;
    return {
      type: body.type ?? 'about:blank',
      title: body.title ?? res.statusText ?? 'Erro',
      status: body.status ?? res.status,
      detail: body.detail ?? `Falha HTTP ${res.status}`,
      code: body.code ?? `HTTP_${res.status}`,
      ...(body.instance ? { instance: body.instance } : {}),
      ...(body.trace_id ? { trace_id: body.trace_id } : {}),
      ...(body.errors ? { errors: body.errors } : {})
    };
  } catch {
    return {
      type: 'about:blank',
      title: res.statusText || 'Erro de comunicação',
      status: res.status,
      detail: `Não foi possível processar a resposta (${res.status}).`,
      code: `HTTP_${res.status}`
    };
  }
}

async function tryRefreshAccessToken(): Promise<string | null> {
  if (!browser) return null;
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'fin4ncy-web'
        }
      });
      if (!res.ok) {
        accessToken = null;
        return null;
      }
      const data = (await res.json()) as { access_token?: string };
      accessToken = data.access_token ?? null;
      return accessToken;
    } catch {
      accessToken = null;
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

interface RequestOptions extends RequestInit {
  idempotent?: boolean;
  idempotencyKey?: string;
  skipAuthRefresh?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { idempotent, idempotencyKey, skipAuthRefresh, headers: rawHeaders, ...rest } = options;
  const headers = new Headers(rawHeaders);
  headers.set('Accept', 'application/json');

  if (rest.body && !(rest.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }
  if (path === '/auth/refresh' || path === '/auth/logout') {
    headers.set('X-Requested-With', 'fin4ncy-web');
  }
  if (idempotent || idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey ?? generateUuidV7());
  }

  const url = `${getApiBaseUrl()}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers,
      credentials: 'include'
    });
  } catch {
    throw new ApiError({
      type: 'https://fin4ncy.app/problems/network-error',
      title: 'Sem conexão com a API',
      status: 0,
      detail: 'Não foi possível alcançar o servidor da API. Você pode continuar no modo Demo.',
      code: 'NETWORK_ERROR'
    });
  }

  if (res.status === 401 && !skipAuthRefresh && path !== '/auth/login' && path !== '/auth/register') {
    const newToken = await tryRefreshAccessToken();
    if (newToken) {
      headers.set('Authorization', `Bearer ${newToken}`);
      res = await fetch(url, { ...rest, headers, credentials: 'include' });
    }
  }

  if (!res.ok) {
    throw new ApiError(await parseProblemDetails(res));
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const apiClient = {
  // Auth
  async register(input: { name: string; email: string; password: string }): Promise<AuthResponse> {
    const data = await request<AuthResponse>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
      skipAuthRefresh: true
    });
    setAccessToken(data.access_token);
    return data;
  },

  async login(input: { email: string; password: string }): Promise<AuthResponse> {
    const data = await request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
      skipAuthRefresh: true
    });
    setAccessToken(data.access_token);
    return data;
  },

  async logout(): Promise<void> {
    try {
      await request<void>('/auth/logout', { method: 'POST', skipAuthRefresh: true });
    } finally {
      setAccessToken(null);
    }
  },

  async me(): Promise<UserProfile> {
    return request<UserProfile>('/auth/me');
  },

  // Accounts
  async listAccounts(): Promise<Account[]> {
    const res = await request<{ data?: Account[] } | Account[]>('/accounts');
    return Array.isArray(res) ? res : (res.data ?? []);
  },

  // Categories
  async listCategories(): Promise<Category[]> {
    const res = await request<{ data?: Category[] } | Category[]>('/categories');
    return Array.isArray(res) ? res : (res.data ?? []);
  },

  async createCategory(input: {
    name: string;
    kind: 'expense' | 'income';
    parent_id?: string | null;
    icon: string;
    color: string;
  }): Promise<Category> {
    return request<Category>('/categories', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },

  // Transactions
  async listTransactions(params?: {
    cursor?: string;
    limit?: number;
    type?: string;
    needs_review?: boolean;
    q?: string;
  }): Promise<CursorPage<Transaction>> {
    const search = new URLSearchParams();
    if (params?.cursor) search.set('cursor', params.cursor);
    if (params?.limit) search.set('limit', String(params.limit));
    if (params?.type) search.set('type', params.type);
    if (params?.needs_review !== undefined) search.set('needs_review', String(params.needs_review));
    if (params?.q) search.set('q', params.q);
    const qs = search.toString() ? `?${search.toString()}` : '';
    const res = await request<CursorPage<Transaction> | Transaction[]>(`/transactions${qs}`);
    if (Array.isArray(res)) return { data: res, next_cursor: null };
    return res;
  },

  async createTransaction(
    input: CreateTransactionInput,
    idempotencyKey?: string
  ): Promise<Transaction> {
    return request<Transaction>('/transactions', {
      method: 'POST',
      body: JSON.stringify(input),
      idempotent: true,
      idempotencyKey
    });
  },

  async recategorizeTransaction(
    transactionId: string,
    categoryId: string
  ): Promise<RecategorizeResponse> {
    return request<RecategorizeResponse>(`/transactions/${transactionId}/category`, {
      method: 'PATCH',
      body: JSON.stringify({ category_id: categoryId })
    });
  },

  async deleteTransaction(transactionId: string): Promise<void> {
    await request<void>(`/transactions/${transactionId}`, { method: 'DELETE' });
  },

  // Categorization Rules
  async listRules(): Promise<CategorizationRule[]> {
    const res = await request<{ data?: CategorizationRule[] } | CategorizationRule[]>(
      '/categorization-rules'
    );
    return Array.isArray(res) ? res : (res.data ?? []);
  },

  async createRule(input: {
    name: string;
    category_id: string;
    match_field: 'description' | 'merchant_name' | 'any';
    match_operator: 'equals' | 'contains' | 'starts_with' | 'regex';
    match_value: string;
    priority?: number;
  }): Promise<CategorizationRule> {
    return request<CategorizationRule>('/categorization-rules', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },

  async deleteRule(ruleId: string): Promise<void> {
    await request<void>(`/categorization-rules/${ruleId}`, { method: 'DELETE' });
  },

  // Budgets
  async listBudgets(month?: string): Promise<BudgetWithProgress[]> {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    const res = await request<{ data?: BudgetWithProgress[] } | BudgetWithProgress[]>(
      `/budgets${qs}`
    );
    return Array.isArray(res) ? res : (res.data ?? []);
  },

  async createBudget(input: {
    name: string;
    category_id: string | null;
    period_type: 'monthly' | 'weekly' | 'yearly';
    limit_cents: number;
    currency?: string;
  }): Promise<BudgetWithProgress> {
    return request<BudgetWithProgress>('/budgets', {
      method: 'POST',
      body: JSON.stringify(input)
    });
  },

  // Analytics
  async getSummary(month?: string): Promise<AnalyticsSummary> {
    const qs = month ? `?month=${encodeURIComponent(month)}` : '';
    return request<AnalyticsSummary>(`/analytics/summary${qs}`);
  }
};
