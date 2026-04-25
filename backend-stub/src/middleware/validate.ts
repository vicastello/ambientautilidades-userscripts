import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny, z } from 'zod';

export function validateBody<Schema extends ZodTypeAny>(schema: Schema) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const fields: Record<string, string> = {};
      for (const issue of result.error.issues) {
        const path = issue.path.join('.') || '_';
        if (!fields[path]) {
          fields[path] = issue.message;
        }
      }
      res.status(400).json({
        error: 'validation_error',
        detail: 'Dados inválidos na requisição.',
        fields,
      });
      return;
    }
    req.body = result.data as z.infer<Schema>;
    next();
  };
}
