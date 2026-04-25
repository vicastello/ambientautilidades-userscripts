import rateLimit from 'express-rate-limit';
import type { Request } from 'express';
import type { AuthedRequest } from './auth.js';

const minute = 60 * 1000;

/** Fallback IP extraction — express-rate-limit's ipKeyGenerator is not exported
 *  consistently across versions, so we use req.ip + a final default. */
function ipKey(req: Request): string {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

/** /auth/* — 5 req/min/IP. Tight enough to slow brute-force, loose enough for retries. */
export const authLimiter = rateLimit({
  windowMs: minute,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'rate_limited',
    detail: 'Muitas tentativas. Aguarde um minuto e tente novamente.',
  },
});

/** /chat/* — 30 req/min per authenticated user (falls back to IP if unauth). */
export const chatLimiter = rateLimit({
  windowMs: minute,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req: Request): string => {
    const userId = (req as AuthedRequest).user?.id;
    if (userId) return `user:${userId}`;
    return `ip:${ipKey(req)}`;
  },
  message: {
    error: 'rate_limited',
    detail: 'Muitas requisições de chat. Aguarde um pouco antes de tentar novamente.',
  },
});

/** Default catch-all — 120 req/min/IP. */
export const globalLimiter = rateLimit({
  windowMs: minute,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    error: 'rate_limited',
    detail: 'Limite de requisições atingido. Aguarde alguns instantes.',
  },
  // /health and /ready bypass to keep liveness/readiness probes clean.
  skip: (req) => req.path === '/health' || req.path === '/ready',
});
