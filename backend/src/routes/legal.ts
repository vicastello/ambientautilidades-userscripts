import { Router, type Response } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { TERMS_CONTENT, TERMS_VERSION } from '../lib/legal.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.get('/terms', (_req, res: Response) => {
  res.json({ version: TERMS_VERSION, content: TERMS_CONTENT });
});

const acceptSchema = z.object({
  termsVersion: z.string().min(1),
});

router.post('/accept', requireAuth, validateBody(acceptSchema), async (req: AuthedRequest, res: Response) => {
  const body = req.body as z.infer<typeof acceptSchema>;
  if (body.termsVersion !== TERMS_VERSION) {
    res.status(400).json({
      error: 'terms_version_mismatch',
      detail: `Versão de termos inválida. Aceite a versão ${TERMS_VERSION}.`,
    });
    return;
  }

  const acceptedAt = new Date();
  await db
    .update(users)
    .set({ termsAcceptedAt: acceptedAt, termsVersion: TERMS_VERSION, updatedAt: acceptedAt })
    .where(eq(users.id, req.user!.id));

  res.json({ ok: true, acceptedAt: acceptedAt.toISOString(), version: TERMS_VERSION });
});

export { router as legalRouter };
