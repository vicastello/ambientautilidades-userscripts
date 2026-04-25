import { Router } from 'express';
import { z } from 'zod';
import { db, type MessageRow } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import type { AuthedRequest } from '../types.js';

const router = Router();

router.get('/:buyerId', requireAuth, (req: AuthedRequest, res) => {
  const buyerId = req.params.buyerId;
  const rawLimit = Number.parseInt(String(req.query.limit ?? '100'), 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 100;

  const rows = db
    .prepare<[string, string, number], MessageRow>(
      `SELECT * FROM messages
         WHERE user_id = ? AND buyer_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
    )
    .all(req.user!.id, buyerId, limit);

  // Reverse so the client gets oldest-first.
  const messages = rows.reverse().map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    model: row.model,
    createdAt: row.created_at,
    wasEdited: row.was_edited === 1,
    finalText: row.final_text,
    feedbackAction: row.feedback_action,
  }));

  res.json({ buyerId, messages });
});

const feedbackSchema = z.object({
  messageId: z.string().min(1, 'messageId obrigatório.'),
  action: z.enum(['accepted', 'edited', 'rejected']),
  finalText: z.string().optional().nullable(),
});

router.post(
  '/:buyerId/feedback',
  requireAuth,
  validateBody(feedbackSchema),
  (req: AuthedRequest, res) => {
    const body = req.body as z.infer<typeof feedbackSchema>;
    const buyerId = req.params.buyerId;

    const row = db
      .prepare<[string, string, string], MessageRow>(
        `SELECT * FROM messages
           WHERE id = ? AND user_id = ? AND buyer_id = ?`,
      )
      .get(body.messageId, req.user!.id, buyerId);

    if (!row) {
      res.status(404).json({
        error: 'message_not_found',
        detail: 'Mensagem não encontrada para este comprador.',
      });
      return;
    }

    const wasEdited = body.action === 'edited' ? 1 : 0;
    const finalText = body.action === 'edited' ? body.finalText ?? null : null;

    db.prepare(
      `UPDATE messages
         SET feedback_action = ?, was_edited = ?, final_text = ?
       WHERE id = ?`,
    ).run(body.action, wasEdited, finalText, row.id);

    res.json({ ok: true });
  },
);

export { router as conversationsRouter };
