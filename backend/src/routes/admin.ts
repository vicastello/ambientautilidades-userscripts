import { Router, type NextFunction, type Request, type Response } from 'express';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { aiFeedbackReviews, aiResponseMemories, users } from '../db/schema.js';
import { env } from '../env.js';
import { validateBody } from '../middleware/validate.js';
import type {
  FeedbackReviewClassification,
  FeedbackReviewStatus,
} from '../lib/feedbackReview.js';

const router = Router();

const statusValues = [
  'pending',
  'store_only',
  'promoted',
  'rejected',
  'implemented',
] as const satisfies readonly FeedbackReviewStatus[];

const classificationValues = [
  'store_only',
  'global_candidate',
  'unclear',
] as const satisfies readonly FeedbackReviewClassification[];

function requireServiceToken(req: Request, res: Response, next: NextFunction): void {
  const serviceToken = req.headers['x-volt-service-token'];
  if (!env.VOLT_SERVICE_TOKEN || serviceToken !== env.VOLT_SERVICE_TOKEN) {
    res.status(401).json({ error: 'unauthorized', detail: 'Service token ausente ou inválido.' });
    return;
  }
  next();
}

const listQuerySchema = z.object({
  status: z.enum(statusValues).optional(),
  classification: z.enum(classificationValues).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const patchSchema = z.object({
  status: z.enum(statusValues),
  adminNotes: z.string().max(4_000).optional().nullable(),
});

const memoryListQuerySchema = z.object({
  status: z.enum(['active', 'disabled']).optional(),
  userId: z.string().uuid().optional(),
  intent: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const memoryPatchSchema = z.object({
  status: z.enum(['active', 'disabled']),
});

router.use(requireServiceToken);

router.get('/feedback-reviews', async (req: Request, res: Response) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: 'validation_error',
      fields: Object.fromEntries(
        parsed.error.issues.map((issue) => [
          issue.path.join('.') || '_',
          issue.message,
        ]),
      ),
    });
    return;
  }

  const conditions: SQL[] = [];
  if (parsed.data.status) conditions.push(eq(aiFeedbackReviews.status, parsed.data.status));
  if (parsed.data.classification) {
    conditions.push(eq(aiFeedbackReviews.classification, parsed.data.classification));
  }

  const query = db
    .select({
      id: aiFeedbackReviews.id,
      userId: aiFeedbackReviews.userId,
      userEmail: users.email,
      storeName: users.storeName,
      sourceMessageId: aiFeedbackReviews.sourceMessageId,
      source: aiFeedbackReviews.source,
      sanitizedNote: aiFeedbackReviews.sanitizedNote,
      sanitizedGeneratedText: aiFeedbackReviews.sanitizedGeneratedText,
      reason: aiFeedbackReviews.reason,
      classification: aiFeedbackReviews.classification,
      status: aiFeedbackReviews.status,
      contextJson: aiFeedbackReviews.contextJson,
      adminNotes: aiFeedbackReviews.adminNotes,
      reviewedAt: aiFeedbackReviews.reviewedAt,
      promotedAt: aiFeedbackReviews.promotedAt,
      createdAt: aiFeedbackReviews.createdAt,
    })
    .from(aiFeedbackReviews)
    .leftJoin(users, eq(aiFeedbackReviews.userId, users.id));

  const filtered = conditions.length ? query.where(and(...conditions)) : query;
  const rows = await filtered
    .orderBy(desc(aiFeedbackReviews.createdAt))
    .limit(parsed.data.limit);

  res.json({
    reviews: rows.map((row) => ({
      ...row,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      promotedAt: row.promotedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
  });
});

router.patch(
  '/feedback-reviews/:id',
  validateBody(patchSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof patchSchema>;
    const now = new Date();
    const reviewedAt = body.status === 'pending' ? null : now;
    const promotedAt =
      body.status === 'promoted' || body.status === 'implemented' ? now : null;

    const [updated] = await db
      .update(aiFeedbackReviews)
      .set({
        status: body.status,
        adminNotes: body.adminNotes ?? null,
        reviewedAt,
        promotedAt,
      })
      .where(eq(aiFeedbackReviews.id, req.params.id))
      .returning({
        id: aiFeedbackReviews.id,
        status: aiFeedbackReviews.status,
        reviewedAt: aiFeedbackReviews.reviewedAt,
        promotedAt: aiFeedbackReviews.promotedAt,
      });

    if (!updated) {
      res.status(404).json({ error: 'not_found', detail: 'Feedback não encontrado.' });
      return;
    }

    res.json({
      review: {
        id: updated.id,
        status: updated.status,
        reviewedAt: updated.reviewedAt?.toISOString() ?? null,
        promotedAt: updated.promotedAt?.toISOString() ?? null,
      },
    });
  },
);

router.get('/response-memories', async (req: Request, res: Response) => {
  const parsed = memoryListQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: 'validation_error',
      fields: Object.fromEntries(
        parsed.error.issues.map((issue) => [
          issue.path.join('.') || '_',
          issue.message,
        ]),
      ),
    });
    return;
  }

  const conditions: SQL[] = [];
  if (parsed.data.status) conditions.push(eq(aiResponseMemories.status, parsed.data.status));
  if (parsed.data.userId) conditions.push(eq(aiResponseMemories.userId, parsed.data.userId));
  if (parsed.data.intent) conditions.push(eq(aiResponseMemories.intent, parsed.data.intent));

  const query = db
    .select({
      id: aiResponseMemories.id,
      userId: aiResponseMemories.userId,
      userEmail: users.email,
      storeName: users.storeName,
      sourceMessageId: aiResponseMemories.sourceMessageId,
      sourceReviewId: aiResponseMemories.sourceReviewId,
      source: aiResponseMemories.source,
      memoryText: aiResponseMemories.memoryText,
      intent: aiResponseMemories.intent,
      productKey: aiResponseMemories.productKey,
      productTitle: aiResponseMemories.productTitle,
      keywordsJson: aiResponseMemories.keywordsJson,
      status: aiResponseMemories.status,
      weight: aiResponseMemories.weight,
      lastMatchedAt: aiResponseMemories.lastMatchedAt,
      createdAt: aiResponseMemories.createdAt,
      updatedAt: aiResponseMemories.updatedAt,
    })
    .from(aiResponseMemories)
    .leftJoin(users, eq(aiResponseMemories.userId, users.id));

  const filtered = conditions.length ? query.where(and(...conditions)) : query;
  const rows = await filtered
    .orderBy(desc(aiResponseMemories.updatedAt))
    .limit(parsed.data.limit);

  res.json({
    memories: rows.map((row) => ({
      ...row,
      lastMatchedAt: row.lastMatchedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    })),
  });
});

router.patch(
  '/response-memories/:id',
  validateBody(memoryPatchSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof memoryPatchSchema>;
    const [updated] = await db
      .update(aiResponseMemories)
      .set({ status: body.status, updatedAt: new Date() })
      .where(eq(aiResponseMemories.id, req.params.id))
      .returning({
        id: aiResponseMemories.id,
        status: aiResponseMemories.status,
        updatedAt: aiResponseMemories.updatedAt,
      });

    if (!updated) {
      res.status(404).json({ error: 'not_found', detail: 'Memória não encontrada.' });
      return;
    }

    res.json({
      memory: {
        id: updated.id,
        status: updated.status,
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  },
);

export { router as adminRouter };
