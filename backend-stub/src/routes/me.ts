import { Router } from 'express';
import { z } from 'zod';
import { db, type UserRow } from '../db.js';
import { encrypt, keyPreview } from '../lib/crypto.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  DEFAULT_PREFERENCES,
  type AuthedRequest,
  type UserPreferences,
} from '../types.js';

const router = Router();

function loadUser(id: string): UserRow | undefined {
  return db.prepare<[string], UserRow>('SELECT * FROM users WHERE id = ?').get(id);
}

function parsePreferences(raw: string | null): UserPreferences {
  if (!raw) return { ...DEFAULT_PREFERENCES };
  try {
    const parsed = JSON.parse(raw) as Partial<UserPreferences>;
    return { ...DEFAULT_PREFERENCES, ...parsed };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

function publicUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    storeName: row.store_name,
    credits: row.credits,
    plan: row.plan,
    preferences: parsePreferences(row.preferences_json),
    byok: row.byok_provider
      ? {
          provider: row.byok_provider,
          keyPreview: row.byok_key_preview,
        }
      : null,
    termsAcceptedAt: row.terms_accepted_at,
  };
}

router.get('/', requireAuth, (req: AuthedRequest, res) => {
  const row = loadUser(req.user!.id);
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

router.patch('/', requireAuth, validateBody(patchMeSchema), (req: AuthedRequest, res) => {
  const body = req.body as z.infer<typeof patchMeSchema>;
  const row = loadUser(req.user!.id);
  if (!row) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }

  const nextStoreName = body.storeName ?? row.store_name;
  const currentPrefs = parsePreferences(row.preferences_json);
  const nextPrefs: UserPreferences = body.preferences
    ? { ...currentPrefs, ...body.preferences }
    : currentPrefs;

  db.prepare(
    'UPDATE users SET store_name = ?, preferences_json = ? WHERE id = ?',
  ).run(nextStoreName, JSON.stringify(nextPrefs), row.id);

  const updated = loadUser(row.id)!;
  res.json(publicUser(updated));
});

const byokSchema = z.object({
  provider: z.enum(['openai', 'anthropic']),
  apiKey: z.string().min(8, 'Chave muito curta.'),
});

router.put('/byok-key', requireAuth, validateBody(byokSchema), (req: AuthedRequest, res) => {
  const body = req.body as z.infer<typeof byokSchema>;
  const row = loadUser(req.user!.id);
  if (!row) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }

  const encrypted = encrypt(body.apiKey);
  const preview = keyPreview(body.apiKey);

  db.prepare(
    `UPDATE users
       SET byok_provider = ?, byok_key_encrypted = ?, byok_key_iv = ?, byok_key_preview = ?
     WHERE id = ?`,
  ).run(body.provider, encrypted.ciphertext, encrypted.iv, preview, row.id);

  res.json({ ok: true, provider: body.provider, keyPreview: preview });
});

router.delete('/byok-key', requireAuth, (req: AuthedRequest, res) => {
  const row = loadUser(req.user!.id);
  if (!row) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }

  db.prepare(
    `UPDATE users
       SET byok_provider = NULL, byok_key_encrypted = NULL,
           byok_key_iv = NULL, byok_key_preview = NULL
     WHERE id = ?`,
  ).run(row.id);

  res.json({ ok: true });
});

export { router as meRouter };
