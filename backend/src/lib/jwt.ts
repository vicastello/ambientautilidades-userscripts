import jwt, { type SignOptions } from 'jsonwebtoken';
import { env } from '../env.js';

export interface AccessTokenPayload {
  sub: string; // user id
  email: string;
  type: 'access';
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string; // unique id stored in refresh_tokens for rotation/revocation
  type: 'refresh';
}

function refreshTtlSeconds(): number {
  return env.JWT_REFRESH_TTL_DAYS * 24 * 60 * 60;
}

export function signAccessToken(payload: { sub: string; email: string }): string {
  const opts: SignOptions = { expiresIn: env.JWT_ACCESS_TTL as SignOptions['expiresIn'] };
  return jwt.sign({ ...payload, type: 'access' } satisfies AccessTokenPayload, env.JWT_SECRET, opts);
}

export function signRefreshToken(payload: { sub: string; jti: string }): string {
  return jwt.sign(
    { ...payload, type: 'refresh' } satisfies RefreshTokenPayload,
    env.JWT_REFRESH_SECRET,
    { expiresIn: refreshTtlSeconds() },
  );
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.JWT_SECRET);
  if (typeof decoded === 'string' || !decoded || typeof decoded !== 'object') {
    throw new Error('invalid token payload');
  }
  const claim = decoded as jwt.JwtPayload & { email?: unknown; type?: unknown };
  if (
    typeof claim.sub !== 'string' ||
    typeof claim.email !== 'string' ||
    claim.type !== 'access'
  ) {
    throw new Error('invalid access token shape');
  }
  return { sub: claim.sub, email: claim.email, type: 'access' };
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  const decoded = jwt.verify(token, env.JWT_REFRESH_SECRET);
  if (typeof decoded === 'string' || !decoded || typeof decoded !== 'object') {
    throw new Error('invalid refresh token payload');
  }
  const claim = decoded as jwt.JwtPayload & { jti?: unknown; type?: unknown };
  if (
    typeof claim.sub !== 'string' ||
    typeof claim.jti !== 'string' ||
    claim.type !== 'refresh'
  ) {
    throw new Error('invalid refresh token shape');
  }
  return { sub: claim.sub, jti: claim.jti, type: 'refresh' };
}

export function refreshTokenExpiry(): Date {
  return new Date(Date.now() + refreshTtlSeconds() * 1000);
}
