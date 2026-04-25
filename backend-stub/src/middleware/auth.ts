import type { NextFunction, Response } from 'express';
import { verifyToken } from '../lib/jwt.js';
import type { AuthedRequest } from '../types.js';

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization ?? '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({
      error: 'unauthorized',
      detail: 'Token de autenticação ausente.',
    });
    return;
  }
  const token = match[1].trim();
  try {
    const payload = verifyToken(token);
    req.user = { id: payload.sub, email: payload.email };
    next();
  } catch {
    res.status(401).json({
      error: 'invalid_token',
      detail: 'Token inválido ou expirado. Faça login novamente.',
    });
  }
}
