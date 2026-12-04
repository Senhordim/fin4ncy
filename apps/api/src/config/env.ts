import { z } from 'zod';

const DEV_DATABASE_URL = 'postgresql://fin4ncy:fin4ncy@localhost:5432/fin4ncy';
const DEV_JWT_ACCESS_SECRET = 'fin4ncy-dev-access-secret-key-change-in-production-32chars';
const DEV_REFRESH_TOKEN_SECRET = 'fin4ncy-dev-refresh-secret-key-change-in-production-32chars';

function isPlaceholderSecret(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    value === DEV_JWT_ACCESS_SECRET ||
    value === DEV_REFRESH_TOKEN_SECRET ||
    lower.includes('change-me') ||
    lower.includes('change-in-production')
  );
}

function isLocalhostDatabaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://localhost:3000'),

  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_SSL: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  REDIS_URL: z.string().optional(),
  REDIS_HOST: z.string().optional(),
  REDIS_PORT: z.coerce.number().int().optional(),
  REDIS_PASSWORD: z.string().optional(),

  JWT_ACCESS_SECRET: z.string().min(32).optional(),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).default(900),
  REFRESH_TOKEN_SECRET: z.string().min(32).optional(),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(30),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  COOKIE_DOMAIN: z.string().optional(),

  AI_MOCK_MODE: z.enum(['true', 'false']).optional(),
  AI_PROVIDER: z.enum(['deepseek', 'openai', 'gemini']).default('deepseek'),
  DEEPSEEK_API_KEY: z.string().optional(),
  DEEPSEEK_BASE_URL: z.string().url().default('https://api.deepseek.com/v1'),
  AI_FAST_MODEL: z.string().default('DeepSeek-V4.1-Flash-1017'),
  AI_BALANCED_MODEL: z.string().default('DeepSeek-V4.1-Flash-1017'),
  OPENAI_API_KEY: z.string().optional(),
});

const envSchema = rawEnvSchema.superRefine((data, ctx) => {
  if (data.NODE_ENV === 'production') {
    if (!data.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required in production.',
      });
    } else if (data.DATABASE_URL === DEV_DATABASE_URL || isLocalhostDatabaseUrl(data.DATABASE_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL cannot use localhost or development defaults in production.',
      });
    }

    if (!data.JWT_ACCESS_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_ACCESS_SECRET'],
        message: 'JWT_ACCESS_SECRET is required in production.',
      });
    } else if (isPlaceholderSecret(data.JWT_ACCESS_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_ACCESS_SECRET'],
        message: 'JWT_ACCESS_SECRET cannot use a default/placeholder value in production.',
      });
    }

    if (!data.REFRESH_TOKEN_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REFRESH_TOKEN_SECRET'],
        message: 'REFRESH_TOKEN_SECRET is required in production.',
      });
    } else if (isPlaceholderSecret(data.REFRESH_TOKEN_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['REFRESH_TOKEN_SECRET'],
        message: 'REFRESH_TOKEN_SECRET cannot use a default/placeholder value in production.',
      });
    }
  }
}).transform((data) => ({
  ...data,
  DATABASE_URL: data.DATABASE_URL ?? DEV_DATABASE_URL,
  JWT_ACCESS_SECRET: data.JWT_ACCESS_SECRET ?? DEV_JWT_ACCESS_SECRET,
  REFRESH_TOKEN_SECRET: data.REFRESH_TOKEN_SECRET ?? DEV_REFRESH_TOKEN_SECRET,
  AI_MOCK_MODE:
    data.AI_MOCK_MODE !== undefined
      ? data.AI_MOCK_MODE === 'true'
      : data.NODE_ENV !== 'production',
}));

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = envSchema.parse(process.env);
  }
  return cachedEnv;
}

export function getAllowedOrigins(env: Env = getEnv()): string[] {
  return env.CORS_ALLOWED_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export function isCookieSecure(env: Env = getEnv()): boolean {
  if (env.COOKIE_SECURE !== undefined) {
    return env.COOKIE_SECURE;
  }
  return env.NODE_ENV === 'production';
}
