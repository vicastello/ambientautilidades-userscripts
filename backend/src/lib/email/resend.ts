import { Resend } from 'resend';
import { and, eq, gte } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { emailLog } from '../../db/schema.js';
import { env, isDev } from '../../env.js';
import { sha256Hex } from '../crypto.js';
import { logger } from '../logger.js';

import { welcomeTemplate, type WelcomeData } from './templates/welcome.js';
import {
  passwordResetTemplate,
  type PasswordResetData,
} from './templates/password-reset.js';
import { lowCreditsTemplate, type LowCreditsData } from './templates/low-credits.js';
import {
  subscriptionActiveTemplate,
  type SubscriptionActiveData,
} from './templates/subscription-active.js';
import {
  subscriptionCanceledTemplate,
  type SubscriptionCanceledData,
} from './templates/subscription-canceled.js';
import {
  paymentFailedTemplate,
  type PaymentFailedData,
} from './templates/payment-failed.js';
import {
  adminFeedbackReviewTemplate,
  type AdminFeedbackReviewData,
} from './templates/admin-feedback-review.js';

/**
 * Type-safe email dispatch keyed by template id.
 * Each template owns its data shape so the call site can't pass the wrong fields.
 */
type EmailMap = {
  welcome: WelcomeData;
  'password-reset': PasswordResetData;
  'low-credits': LowCreditsData;
  'subscription-active': SubscriptionActiveData;
  'subscription-canceled': SubscriptionCanceledData;
  'payment-failed': PaymentFailedData;
  'admin-feedback-review': AdminFeedbackReviewData;
};

export type TemplateId = keyof EmailMap;

const TEMPLATES = {
  welcome: welcomeTemplate,
  'password-reset': passwordResetTemplate,
  'low-credits': lowCreditsTemplate,
  'subscription-active': subscriptionActiveTemplate,
  'subscription-canceled': subscriptionCanceledTemplate,
  'payment-failed': paymentFailedTemplate,
  'admin-feedback-review': adminFeedbackReviewTemplate,
} as const;

let resendSingleton: Resend | null = null;
function getResend(): Resend | null {
  if (!env.RESEND_API_KEY) return null;
  if (!resendSingleton) resendSingleton = new Resend(env.RESEND_API_KEY);
  return resendSingleton;
}

export interface SendEmailOptions<T extends TemplateId> {
  to: string;
  template: T;
  data: EmailMap[T];
  userId?: string | null;
  /**
   * If true, skip the 24h dedupe and send anyway. Defaults to false.
   * Useful for password resets (every request must send).
   */
  skipDedupe?: boolean;
}

export interface SendEmailResult {
  sent: boolean;
  reason?: 'dedupe' | 'no-api-key' | 'sent' | 'logged-only' | 'error';
  error?: string;
}

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

async function isAlreadySentRecently(
  template: TemplateId,
  toEmailHash: string,
): Promise<boolean> {
  const since = new Date(Date.now() - ONE_DAY_MS);
  const rows = await db
    .select({ id: emailLog.id })
    .from(emailLog)
    .where(
      and(
        eq(emailLog.template, template),
        eq(emailLog.toEmailHash, toEmailHash),
        gte(emailLog.sentAt, since),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

async function logSend(params: {
  userId?: string | null;
  template: TemplateId;
  toEmail: string;
  toEmailHash: string;
  subject: string;
  error?: string;
}): Promise<void> {
  await db.insert(emailLog).values({
    userId: params.userId ?? null,
    template: params.template,
    toEmail: params.toEmail,
    toEmailHash: params.toEmailHash,
    subject: params.subject,
    error: params.error ?? null,
  });
}

export async function sendEmail<T extends TemplateId>(
  opts: SendEmailOptions<T>,
): Promise<SendEmailResult> {
  const tmpl = TEMPLATES[opts.template] as {
    subject: (d: EmailMap[T]) => string;
    text: (d: EmailMap[T]) => string;
    html: (d: EmailMap[T]) => string;
  };
  const subject = tmpl.subject(opts.data);
  const text = tmpl.text(opts.data);
  const html = tmpl.html(opts.data);
  const toEmailHash = sha256Hex(opts.to.toLowerCase().trim());

  if (!opts.skipDedupe) {
    try {
      const already = await isAlreadySentRecently(opts.template, toEmailHash);
      if (already) {
        logger.debug({ template: opts.template, to: opts.to }, 'email dedupe — skipping');
        return { sent: false, reason: 'dedupe' };
      }
    } catch (err) {
      logger.warn({ err }, 'email dedupe check failed; proceeding to send');
    }
  }

  const client = getResend();
  if (!client) {
    if (isDev) {
      logger.info(
        { template: opts.template, to: opts.to, subject },
        'email (dev / no Resend key) — logging only',
      );
      await logSend({
        userId: opts.userId,
        template: opts.template,
        toEmail: opts.to,
        toEmailHash,
        subject,
        error: 'no-api-key:dev',
      });
      return { sent: false, reason: 'logged-only' };
    }
    logger.error({ template: opts.template }, 'RESEND_API_KEY missing in non-dev env');
    return { sent: false, reason: 'no-api-key' };
  }

  try {
    const { error } = await client.emails.send({
      from: env.RESEND_FROM,
      to: opts.to,
      subject,
      text,
      html,
    });
    if (error) {
      const message = typeof error === 'string' ? error : (error.message ?? 'unknown');
      logger.error({ template: opts.template, err: error }, 'resend send failed');
      await logSend({
        userId: opts.userId,
        template: opts.template,
        toEmail: opts.to,
        toEmailHash,
        subject,
        error: message,
      });
      return { sent: false, reason: 'error', error: message };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown';
    logger.error({ err, template: opts.template }, 'resend send threw');
    await logSend({
      userId: opts.userId,
      template: opts.template,
      toEmail: opts.to,
      toEmailHash,
      subject,
      error: message,
    });
    return { sent: false, reason: 'error', error: message };
  }

  await logSend({
    userId: opts.userId,
    template: opts.template,
    toEmail: opts.to,
    toEmailHash,
    subject,
  });
  return { sent: true, reason: 'sent' };
}
