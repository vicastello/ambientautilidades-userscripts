import { Router, type Response } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { users } from '../db/schema.js';
import { encrypt, keyPreview } from '../lib/crypto.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { parsePreferences } from '../types.js';

const router = Router();

function publicUser(row: typeof users.$inferSelect) {
  return {
    id: row.id,
    email: row.email,
    storeName: row.storeName,
    credits: row.credits,
    plan: row.plan,
    preferences: parsePreferences(row.preferences),
    byok: row.byokProvider
      ? {
          provider: row.byokProvider,
          keyPreview: row.byokKeyPreview,
        }
      : null,
    termsAcceptedAt: row.termsAcceptedAt ? row.termsAcceptedAt.toISOString() : null,
  };
}

router.get('/', requireAuth, async (req: AuthedRequest, res: Response) => {
  const [row] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
  if (!row) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }
  res.json(publicUser(row));
});

const preferencesSchema = z
  .object({
    defaultTone: z.string().min(1).optional(),
    defaultLength: z.string().min(1).optional(),
    fidelityLevel: z.number().min(0).max(1).optional(),
    provider: z.enum(['volt', 'byok']).optional(),
    byokProvider: z.enum(['openai', 'anthropic']).nullable().optional(),
    byokModel: z.string().nullable().optional(),
  })
  .strict();

const patchMeSchema = z
  .object({
    storeName: z.string().min(1).max(200).optional(),
    preferences: preferencesSchema.optional(),
  })
  .strict();

router.patch('/', requireAuth, validateBody(patchMeSchema), async (req: AuthedRequest, res: Response) => {
  const body = req.body as z.infer<typeof patchMeSchema>;
  const [row] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
  if (!row) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }

  const nextStoreName = body.storeName ?? row.storeName;
  const currentPrefs = parsePreferences(row.preferences);
  const nextPrefs = body.preferences
    ? { ...currentPrefs, ...body.preferences }
    : currentPrefs;

  const [updated] = await db
    .update(users)
    .set({
      storeName: nextStoreName,
      preferences: nextPrefs,
      updatedAt: new Date(),
    })
    .where(eq(users.id, row.id))
    .returning();

  if (!updated) {
    res.status(500).json({ error: 'internal_error', detail: 'Falha ao atualizar perfil.' });
    return;
  }
  res.json(publicUser(updated));
});

const byokSchema = z.object({
  provider: z.enum(['openai', 'anthropic']),
  apiKey: z.string().min(8, 'Chave muito curta.'),
});

router.put('/byok-key', requireAuth, validateBody(byokSchema), async (req: AuthedRequest, res: Response) => {
  const body = req.body as z.infer<typeof byokSchema>;
  const [row] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
  if (!row) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }

  const encrypted = encrypt(body.apiKey);
  const preview = keyPreview(body.apiKey);

  await db
    .update(users)
    .set({
      byokProvider: body.provider,
      byokKeyEncrypted: encrypted.ciphertext,
      byokKeyIv: encrypted.iv,
      byokKeyPreview: preview,
      updatedAt: new Date(),
    })
    .where(eq(users.id, row.id));

  res.json({ ok: true, provider: body.provider, keyPreview: preview });
});

router.delete('/byok-key', requireAuth, async (req: AuthedRequest, res: Response) => {
  const [row] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
  if (!row) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }

  await db
    .update(users)
    .set({
      byokProvider: null,
      byokKeyEncrypted: null,
      byokKeyIv: null,
      byokKeyPreview: null,
      updatedAt: new Date(),
    })
    .where(eq(users.id, row.id));

  res.json({ ok: true });
});

export { router as meRouter };
