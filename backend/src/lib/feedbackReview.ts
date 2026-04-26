import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { aiFeedbackReviews, users } from '../db/schema.js';
import { env } from '../env.js';
import { logger } from './logger.js';
import { sendEmail } from './email/resend.js';

export type FeedbackReviewClassification =
  | 'store_only'
  | 'global_candidate'
  | 'unclear';

export type FeedbackReviewStatus =
  | 'pending'
  | 'store_only'
  | 'promoted'
  | 'rejected'
  | 'implemented';

export interface FeedbackReviewDecision {
  classification: FeedbackReviewClassification;
  status: FeedbackReviewStatus;
  signals: string[];
}

interface PatternSignal {
  key: string;
  pattern: RegExp;
}

const GLOBAL_SIGNALS: PatternSignal[] = [
  {
    key: 'visible_order_data',
    pattern:
      /\b(?:aba\s+(?:do\s+)?pedido|dados?\s+(?:do\s+)?pedido|pedido\s+(?:vis[ií]vel|mostra)|sidebar)\b/i,
  },
  {
    key: 'do_not_confirm_visible_data',
    pattern:
      /\bn[aã]o\s+pe[cç]a(?:r)?\s+(?:para\s+)?(?:confirmar|confirma[cç][aã]o).{0,80}\b(?:cor|quantidade|pedido|produto|varia[cç][aã]o|sku|cliente|comprador)\b/i,
  },
  {
    key: 'visible_color_or_variant',
    pattern:
      /\b(?:cor|varia[cç][aã]o)\b.{0,60}\b(?:aparece|vis[ií]vel|est[aá]\s+na|mostra|j[aá]\s+disse|j[aá]\s+informou)\b/i,
  },
  {
    key: 'product_card_without_text',
    pattern:
      /\b(?:s[oó]\s+)?(?:mandou|enviou|apenas|somente)\s+(?:o\s+)?(?:card|produto|an[uú]ncio)\b|\bsem\s+(?:texto|mensagem|pergunta)\b/i,
  },
  {
    key: 'avoid_card_word',
    pattern: /\bn[aã]o\s+(?:diga|use|fale|mencione).{0,60}\bcard\b|\bpalavra\s+card\b/i,
  },
  {
    key: 'do_not_invent',
    pattern:
      /\bn[aã]o\s+(?:invent[eê]|inventar|assuma|assumir).{0,80}\b(?:link|prazo|desconto|medida|pol[ií]tica|estoque|disponibilidade)\b/i,
  },
  {
    key: 'avoid_unnecessary_order_request',
    pattern:
      /\bn[aã]o\s+pe[cç]a(?:r)?.{0,80}\b(?:c[oó]digo|n[uú]mero|id)\s+(?:do\s+)?pedido\b/i,
  },
  {
    key: 'naturalness_or_duplication',
    pattern:
      /\b(?:respostas?|sugest(?:[aã]o|[oõ]es)).{0,80}\b(?:iguais|seca|secas|rob[oó]tica|gen[eé]rica|natural|naturais|repetida|repetidas)\b/i,
  },
  {
    key: 'should_use_visible_context',
    pattern:
      /\b(?:usar|considere|aproveite|leve em conta).{0,80}\b(?:dados?|contexto|pedido|produto|hist[oó]rico|aba)\b/i,
  },
];

const STORE_ONLY_SIGNALS: PatternSignal[] = [
  {
    key: 'store_tone_or_policy',
    pattern:
      /\b(?:minha\s+loja|nossa\s+loja|minha\s+marca|sempre\s+(?:diga|responda|ofere[cç]a|mande)|nunca\s+(?:diga|ofere[cç]a)|tom\s+da\s+loja)\b/i,
  },
  {
    key: 'specific_store_catalog',
    pattern:
      /\b(?:ambienta|temos|vendemos|vou\s+te\s+enviar\s+o\s+link|enviar\s+o\s+link|link\s+do\s+produto|pratinho|pe[cç]a\s+avulsa|reposto|reposi[cç][aã]o)\b/i,
  },
];

function normalizeText(value: string | null | undefined, max = 4_000): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function sanitizeFeedbackText(value: string | null | undefined): string {
  return normalizeText(value)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]')
    .replace(/\b(?:\+?55\s?)?(?:\(?\d{2}\)?\s?)?\d{4,5}[-\s]?\d{4}\b/g, '[telefone]')
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[cpf]')
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[cnpj]')
    .replace(/\b(pedido|order|sku|id)[\s:#-]*[0-9A-Z-]{8,}\b/gi, '$1 [id]')
    .replace(/\b[0-9A-Z]{12,}\b/g, '[id]');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sanitizeFeedbackJson(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (typeof value === 'string') return sanitizeFeedbackText(value);
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'undefined'
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeFeedbackJson(item, depth + 1));
  }
  if (!isRecord(value)) return '[unsupported]';

  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value)) {
    if (/^(buyerId|buyer_id|conversationKey|conversation_key|orderId|order_id)$/i.test(key)) {
      out[key] = '[redacted]';
      continue;
    }
    out[key] = sanitizeFeedbackJson(nested, depth + 1);
  }
  return out;
}

function signalsFor(text: string, patterns: PatternSignal[]): string[] {
  return patterns
    .filter((item) => item.pattern.test(text))
    .map((item) => item.key);
}

export function classifyFeedbackForReview(
  rawNote: string,
  context?: unknown,
): FeedbackReviewDecision {
  const note = normalizeText(rawNote);
  const contextText = sanitizeFeedbackText(JSON.stringify(context ?? {}));
  const joined = `${note}\n${contextText}`;

  const globalSignals = signalsFor(joined, GLOBAL_SIGNALS);
  const storeSignals = signalsFor(note, STORE_ONLY_SIGNALS);
  const signals = [...globalSignals, ...storeSignals.map((signal) => `store:${signal}`)];

  if (
    globalSignals.length >= 2 ||
    (globalSignals.length > 0 && globalSignals.length >= storeSignals.length)
  ) {
    return { classification: 'global_candidate', status: 'pending', signals };
  }

  if (storeSignals.length > 0) {
    return { classification: 'store_only', status: 'store_only', signals };
  }

  return { classification: 'unclear', status: 'pending', signals };
}

function adminRecipients(): string[] {
  return env.ADMIN_FEEDBACK_EMAILS.split(',')
    .map((email) => email.trim())
    .filter(Boolean);
}

async function notifyAdmins(params: {
  reviewId: string;
  userId: string;
  userEmail?: string;
  storeName?: string;
  decision: FeedbackReviewDecision;
  sanitizedNote: string;
  sanitizedGeneratedText: string;
}): Promise<void> {
  const recipients = adminRecipients();
  if (!recipients.length) return;

  await Promise.allSettled(
    recipients.map((to) =>
      sendEmail({
        to,
        template: 'admin-feedback-review',
        skipDedupe: true,
        userId: params.userId,
        data: {
          reviewId: params.reviewId,
          userEmail: params.userEmail,
          storeName: params.storeName,
          classification: params.decision.classification,
          status: params.decision.status,
          signals: params.decision.signals,
          sanitizedNote: params.sanitizedNote,
          sanitizedGeneratedText: params.sanitizedGeneratedText,
        },
      }),
    ),
  );
}

export async function createSuggestionFeedbackReview(params: {
  userId: string;
  sourceMessageId: string | null;
  generatedText: string;
  note: string;
  reason?: string | null;
  context?: unknown;
}): Promise<{ id: string; decision: FeedbackReviewDecision } | null> {
  const rawNote = normalizeText(params.note);
  if (!rawNote) return null;

  const sanitizedNote = sanitizeFeedbackText(rawNote);
  const sanitizedGeneratedText = sanitizeFeedbackText(params.generatedText);
  const sanitizedContext = sanitizeFeedbackJson(params.context);
  const decision = classifyFeedbackForReview(rawNote, params.context);

  const [review] = await db
    .insert(aiFeedbackReviews)
    .values({
      userId: params.userId,
      sourceMessageId: params.sourceMessageId,
      rawNote,
      sanitizedNote,
      generatedText: params.generatedText,
      sanitizedGeneratedText,
      reason: params.reason ?? null,
      classification: decision.classification,
      status: decision.status,
      contextJson: {
        suggestionContext: sanitizedContext,
        reviewSignals: decision.signals,
      },
    })
    .returning({ id: aiFeedbackReviews.id });

  if (review?.id && decision.classification !== 'store_only') {
    void (async () => {
      try {
        const [user] = await db
          .select({ email: users.email, storeName: users.storeName })
          .from(users)
          .where(eq(users.id, params.userId))
          .limit(1);

        await notifyAdmins({
          reviewId: review.id,
          userId: params.userId,
          userEmail: user?.email,
          storeName: user?.storeName,
          decision,
          sanitizedNote,
          sanitizedGeneratedText,
        });
      } catch (err) {
        logger.warn({ err, reviewId: review.id }, 'admin feedback notification failed');
      }
    })();
  }

  return review?.id ? { id: review.id, decision } : null;
}
