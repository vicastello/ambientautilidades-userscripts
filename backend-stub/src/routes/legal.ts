import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import type { AuthedRequest } from '../types.js';

const router = Router();

const TERMS_VERSION = 'v1';
const TERMS_CONTENT = [
  'Ao usar a extensão Volt, você autoriza o tratamento das mensagens trocadas com compradores da Shopee',
  'exclusivamente para gerar sugestões de resposta e aprimorar a qualidade das sugestões futuras da sua loja,',
  'em conformidade com a LGPD (Lei nº 13.709/2018). Os dados são armazenados de forma segura e vinculados apenas à sua conta.',
  '\n\n',
  'Você pode solicitar exclusão ou exportação dos seus dados a qualquer momento pelo painel da Volt.',
  'Chaves BYOK são armazenadas criptografadas e nunca são compartilhadas com terceiros.',
].join(' ');

router.get('/terms', (_req, res) => {
  res.json({ version: TERMS_VERSION, content: TERMS_CONTENT });
});

const acceptSchema = z.object({
  termsVersion: z.string().min(1),
});

router.post('/accept', requireAuth, validateBody(acceptSchema), (req: AuthedRequest, res) => {
  const body = req.body as z.infer<typeof acceptSchema>;
  if (body.termsVersion !== TERMS_VERSION) {
    res.status(400).json({
      error: 'terms_version_mismatch',
      detail: `Versão de termos inválida. Aceite a versão ${TERMS_VERSION}.`,
    });
    return;
  }

  const acceptedAt = new Date().toISOString();
  db.prepare('UPDATE users SET terms_accepted_at = ? WHERE id = ?').run(
    acceptedAt,
    req.user!.id,
  );

  res.json({ ok: true, acceptedAt, version: TERMS_VERSION });
});

export { router as legalRouter };
