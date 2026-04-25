import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { logger } from '../lib/logger.js';

/**
 * Domain-level error wrapper. Throw from any route to produce a clean JSON
 * response without leaking internals. Use sparingly — most route errors are
 * better expressed as direct `res.status(...).json(...)` returns.
 */
export class ApiError extends Error {
  status: number;
  code: string;
  detail: string;
  constructor(status: number, code: string, detail: string) {
    super(detail);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

interface PgUniqueErr extends Error {
  code?: string;
  constraint?: string;
}

function isPgUniqueViolation(err: unknown): err is PgUniqueErr {
  return Boolean(err && typeof err === 'object' && (err as PgUniqueErr).code === '23505');
}

export const notFoundHandler = (_req: Request, res: Response): void => {
  res.status(404).json({ error: 'not_found', detail: 'Endpoint não encontrado.' });
};

export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  if (err instanceof ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of err.issues) {
      const path = issue.path.join('.') || '_';
      if (!fields[path]) fields[path] = issue.message;
    }
    res.status(400).json({
      error: 'validation_error',
      detail: 'Dados inválidos na requisição.',
      fields,
    });
    return;
  }

  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.code, detail: err.detail });
    return;
  }

  if (isPgUniqueViolation(err)) {
    res.status(409).json({
      error: 'conflict',
      detail: 'Registro duplicado.',
      constraint: err.constraint ?? null,
    });
    return;
  }

  // Unknown error: structured log, generic JSON. Never leak stack to client.
  const reqId = (req as { id?: string }).id;
  logger.error({ err, reqId, path: req.path, method: req.method }, 'unhandled route error');
  res.status(500).json({ error: 'internal_error', detail: 'Erro interno do servidor.' });
};
