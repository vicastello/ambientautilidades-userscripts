import { Router, type Response } from 'express';
import { z } from 'zod';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { messages } from '../db/schema.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { createSuggestionFeedbackReview } from '../lib/feedbackReview.js';
import { createResponseMemory } from '../lib/responseMemory.js';
import { logger } from '../lib/logger.js';

const router = Router();
const SUGGESTION_CACHE_MODEL = 'volt-suggest-cache';

function normalizeFeedbackComparison(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

router.get('/:buyerId', requireAuth, async (req: AuthedRequest, res: Response) => {
  const buyerId = req.params.buyerId;
  const rawLimit = Number.parseInt(String(req.query.limit ?? '100'), 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 100;

  // Most-recent N (DESC), then reverse to oldest-first for the client.
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.userId, req.user!.id),
        eq(messages.buyerId, buyerId),
        sql`coalesce(${messages.model}, '') <> ${SUGGESTION_CACHE_MODEL}`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(limit);

  const ordered = rows.reverse();
  const out = ordered.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    model: row.model,
    createdAt: row.createdAt.toISOString(),
    wasEdited: row.wasEdited,
    finalText: row.finalText,
    feedbackAction: row.feedbackAction,
  }));

  res.json({ buyerId, messages: out });
});

const feedbackSchema = z.object({
  messageId: z.string().min(1, 'messageId obrigatório.'),
  action: z.enum(['accepted', 'edited', 'rejected']),
  finalText: z.string().optional().nullable(),
});

const suggestionFeedbackSchema = z.object({
  generatedText: z.string().min(1, 'generatedText obrigatório.').max(4000),
  action: z.enum(['accepted', 'rejected']),
  reason: z.string().max(80).optional().nullable(),
  finalText: z.string().max(4000).optional().nullable(),
  context: z
    .object({
      version: z.literal(1),
      source: z.literal('shopee_seller_extension'),
      conversationKey: z.string().max(1000).optional(),
      tone: z.string().max(40).optional(),
      length: z.string().max(40).optional(),
      useEmojis: z.boolean().optional(),
      customInstruction: z.string().max(500).nullable().optional(),
      intent: z.string().max(80).optional(),
      selectedStance: z.string().max(120).optional(),
      messages: z
        .array(
          z.object({
            role: z.enum(['user', 'assistant', 'system']),
            content: z.string().min(1).max(1000),
          }),
        )
        .max(10),
      product: z
        .object({
          title: z.string().max(240).optional(),
          desc: z.string().max(320).optional(),
        })
        .nullable()
        .optional(),
      order: z
        .object({
          status: z.string().max(80).optional(),
          item: z
            .object({
              title: z.string().max(240).optional(),
              variant: z.string().max(120).optional(),
              sku: z.string().max(80).optional(),
              quantity: z.number().int().positive().optional(),
              price: z.string().max(60).optional(),
            })
            .optional(),
          facts: z.array(z.string().max(220)).max(12).optional(),
        })
        .nullable()
        .optional(),
    })
    .nullable()
    .optional(),
});

router.post(
  '/:buyerId/feedback',
  requireAuth,
  validateBody(feedbackSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof feedbackSchema>;
    const buyerId = req.params.buyerId;

    const [row] = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.id, body.messageId),
          eq(messages.userId, req.user!.id),
          eq(messages.buyerId, buyerId),
        ),
      )
      .limit(1);

    if (!row) {
      res.status(404).json({
        error: 'message_not_found',
        detail: 'Mensagem não encontrada para este comprador.',
      });
      return;
    }

    const wasEdited = body.action === 'edited';
    const finalText = body.action === 'edited' ? body.finalText ?? null : null;

    await db
      .update(messages)
      .set({ feedbackAction: body.action, wasEdited, finalText })
      .where(eq(messages.id, row.id));

    res.json({ ok: true });
  },
);

router.post(
  '/:buyerId/suggestion-feedback',
  requireAuth,
  validateBody(suggestionFeedbackSchema),
  async (req: AuthedRequest, res: Response) => {
    const body = req.body as z.infer<typeof suggestionFeedbackSchema>;
    const buyerId = req.params.buyerId;
    const reason = body.reason?.trim();

    const [inserted] = await db
      .insert(messages)
      .values({
        userId: req.user!.id,
        buyerId,
        role: 'assistant',
        content: body.generatedText,
        model: reason
          ? `volt-suggestion-feedback:${reason.slice(0, 64)}`
          : 'volt-suggestion-feedback',
        wasEdited: Boolean(body.finalText && body.finalText !== body.generatedText),
        finalText: body.finalText ?? null,
        feedbackAction: body.action,
        metadataJson: body.context ? { suggestionContext: body.context } : null,
      })
      .returning({ id: messages.id });

    let reviewId: string | null = null;
    if (reason === 'custom_improvement' && body.finalText?.trim()) {
      try {
        const review = await createSuggestionFeedbackReview({
          userId: req.user!.id,
          sourceMessageId: inserted?.id ?? null,
          generatedText: body.generatedText,
          note: body.finalText,
          reason,
          context: body.context ?? null,
        });
        reviewId = review?.id ?? null;
      } catch (err) {
        logger.warn(
          { err, userId: req.user!.id, buyerId, messageId: inserted?.id },
          'suggestion feedback review capture failed',
        );
      }
    }

    const finalText = body.finalText?.trim() ?? '';
    const generatedText = body.generatedText.trim();
    const acceptedEditedFinal =
      body.action === 'accepted' &&
      finalText.length > 0 &&
      normalizeFeedbackComparison(finalText) !== normalizeFeedbackComparison(generatedText);
    const memoryNote =
      reason === 'custom_improvement'
        ? finalText
        : acceptedEditedFinal
          ? finalText
          : body.action === 'accepted'
            ? body.context?.customInstruction?.trim()
            : '';
    if (memoryNote) {
      try {
        await createResponseMemory({
          userId: req.user!.id,
          sourceMessageId: inserted?.id ?? null,
          sourceReviewId: reviewId,
          source:
            reason === 'custom_improvement'
              ? 'custom_improvement'
              : acceptedEditedFinal
                ? 'accepted_edited_final'
              : 'accepted_custom_instruction',
          note: memoryNote,
          context: body.context ?? null,
        });
      } catch (err) {
        logger.warn(
          { err, userId: req.user!.id, buyerId, messageId: inserted?.id },
          'contextual response memory capture failed',
        );
      }
    }

    res.json({ ok: true });
  },
);

// Silence unused-import warning.
void asc;

export { router as conversationsRouter };
