import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { getEnv } from '../config/env.js';

export interface AccessTokenPayload {
  sub: string;
  email: string;
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(getEnv().JWT_ACCESS_SECRET);
}

export async function signAccessToken(payload: AccessTokenPayload): Promise<{
  token: string;
  expiresIn: number;
}> {
  const ttlSeconds = getEnv().JWT_ACCESS_TTL_SECONDS;
  const token = await new SignJWT({ email: payload.email })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(payload.sub)
    .setIssuer('fin4ncy-api')
    .setAudience('fin4ncy-client')
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(getSecretKey());

  return { token, expiresIn: ttlSeconds };
}

export async function verifyAccessToken(token: string): Promise<AccessTokenPayload> {
  const { payload } = await jwtVerify(token, getSecretKey(), {
    issuer: 'fin4ncy-api',
    audience: 'fin4ncy-client',
  });

  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
    throw new Error('Invalid JWT claims');
  }

  return {
    sub: payload.sub,
    email: payload.email,
  };
}

export function generateOpaqueRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashRefreshToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}
