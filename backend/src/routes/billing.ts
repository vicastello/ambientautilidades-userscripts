import { Router, type Request, type Response } from 'express';
import type Stripe from 'stripe';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { paymentEvents, subscriptions, users } from '../db/schema.js';
import { env } from '../env.js';
import { getStripe, isStripeConfigured } from '../lib/stripe/client.js';
import { planToPriceId, priceIdToPlan } from '../lib/stripe/plans.js';
import {
  applySubscriptionDeleted,
  markSubscriptionPastDue,
  syncSubscription,
} from '../lib/stripe/sync.js';
import { sendEmail } from '../lib/email/resend.js';
import { creditsForPlan, getPlan, type PlanId } from '../lib/plans.js';
import { logger } from '../lib/logger.js';
import { requireAuth, type AuthedRequest } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

/**
 * Aceita `{ plan }` (preferido — extensão não conhece price IDs)
 * OU `{ priceId }` (legado, em caso de QA direto via curl).
 */
const checkoutSchema = z
  .object({
    plan: z.enum(['starter', 'pro', 'scale']).optional(),
    priceId: z.string().min(3).optional(),
  })
  .refine((v) => Boolean(v.plan ?? v.priceId), {
    message: 'Informe `plan` ou `priceId`.',
  });

router.post(
  '/checkout-session',
  requireAuth,
  validateBody(checkoutSchema),
  async (req: AuthedRequest, res: Response) => {
    if (!isStripeConfigured()) {
      res.status(503).json({ error: 'billing_unavailable', detail: 'Cobrança indisponível.' });
      return;
    }
    const body = req.body as z.infer<typeof checkoutSchema>;

    const [user] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
    if (!user) {
      res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
      return;
    }

    // Resolve priceId from either input form.
    let priceId: string | null = null;
    let plan: PlanId | null = null;
    if (body.priceId) {
      priceId = body.priceId;
      plan = await priceIdToPlan(body.priceId);
    } else if (body.plan) {
      plan = body.plan as PlanId;
      priceId = await planToPriceId(plan);
    }
    if (!priceId || !plan) {
      res.status(400).json({
        error: 'invalid_plan',
        detail: 'Plano selecionado não está disponível.',
      });
      return;
    }

    const stripe = getStripe();
    try {
      const session = await stripe.checkout.sessions.create(
        {
          mode: 'subscription',
          line_items: [{ price: priceId, quantity: 1 }],
          customer: user.stripeCustomerId ?? undefined,
          customer_email: user.stripeCustomerId ? undefined : user.email,
          client_reference_id: user.id,
          metadata: { userId: user.id, plan },
          subscription_data: {
            metadata: { userId: user.id, plan },
          },
          success_url: `${env.APP_URL}/conta?status=ok&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${env.APP_URL}/conta?status=cancel`,
          allow_promotion_codes: true,
        },
        {
          // Per-user idempotency on the create call — prevents accidental
          // double-click / double-tab from creating two sessions.
          idempotencyKey: `checkout:${user.id}:${priceId}:${Math.floor(Date.now() / 60_000)}`,
        },
      );
      res.json({ url: session.url, sessionId: session.id });
    } catch (err) {
      logger.error({ err, userId: user.id }, 'failed to create Stripe checkout session');
      res.status(502).json({
        error: 'checkout_failed',
        detail: 'Não foi possível iniciar a cobrança. Tente novamente.',
      });
    }
  },
);

router.post('/portal-session', requireAuth, async (req: AuthedRequest, res: Response) => {
  if (!isStripeConfigured()) {
    res.status(503).json({ error: 'billing_unavailable', detail: 'Cobrança indisponível.' });
    return;
  }

  const [user] = await db.select().from(users).where(eq(users.id, req.user!.id)).limit(1);
  if (!user) {
    res.status(404).json({ error: 'user_not_found', detail: 'Usuário não encontrado.' });
    return;
  }
  if (!user.stripeCustomerId) {
    res.status(400).json({
      error: 'no_stripe_customer',
      detail: 'Você ainda não possui uma assinatura ativa.',
    });
    return;
  }

  try {
    const session = await getStripe().billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: `${env.APP_URL}/conta`,
    });
    res.json({ url: session.url });
  } catch (err) {
    logger.error({ err, userId: user.id }, 'failed to create Stripe portal session');
    res.status(502).json({ error: 'portal_failed', detail: 'Não foi possível abrir o portal.' });
  }
});

// ---------------------------------------------------------------------------
// /billing/webhook — Stripe pushes events here. Body must be the raw buffer
// (configured in src/index.ts) for signature verification.
// ---------------------------------------------------------------------------

async function alreadyProcessed(eventId: string): Promise<boolean> {
  const rows = await db
    .select({ id: paymentEvents.id })
    .from(paymentEvents)
    .where(eq(paymentEvents.stripeEventId, eventId))
    .limit(1);
  return rows.length > 0;
}

async function recordEvent(
  event: Stripe.Event,
  userId: string | null,
): Promise<void> {
  try {
    await db.insert(paymentEvents).values({
      stripeEventId: event.id,
      eventType: event.type,
      userId,
      payloadJson: event as unknown as Record<string, unknown>,
    });
  } catch (err) {
    // 23505 (unique_violation) means a parallel webhook delivery beat us to it.
    // Anything else is a real problem.
    const code = (err as { code?: string }).code;
    if (code !== '23505') throw err;
  }
}

async function findUserIdByCustomer(customerId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.stripeCustomerId, customerId))
    .limit(1);
  return row?.id ?? null;
}

async function findUserIdBySubscription(subId: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: subscriptions.userId })
    .from(subscriptions)
    .where(eq(subscriptions.stripeSubscriptionId, subId))
    .limit(1);
  return row?.userId ?? null;
}

async function resolveUserIdFromSubscription(
  sub: Stripe.Subscription,
): Promise<string | null> {
  const metaUserId =
    typeof sub.metadata?.userId === 'string' ? sub.metadata.userId : null;
  if (metaUserId) return metaUserId;
  if (typeof sub.customer === 'string') {
    const byCustomer = await findUserIdByCustomer(sub.customer);
    if (byCustomer) return byCustomer;
  }
  return findUserIdBySubscription(sub.id);
}

async function ensureCustomerLinked(userId: string, customerId: string): Promise<void> {
  await db
    .update(users)
    .set({ stripeCustomerId: customerId, updatedAt: new Date() })
    .where(eq(users.id, userId));
}

async function handleCheckoutCompleted(
  event: Stripe.Event,
  session: Stripe.Checkout.Session,
): Promise<string | null> {
  const userId =
    (typeof session.client_reference_id === 'string' && session.client_reference_id) ||
    (typeof session.metadata?.userId === 'string' && session.metadata.userId) ||
    null;
  if (!userId) {
    logger.warn({ eventId: event.id }, 'checkout.session.completed missing userId');
    return null;
  }
  if (typeof session.customer === 'string') {
    await ensureCustomerLinked(userId, session.customer);
  }
  if (typeof session.subscription === 'string') {
    const sub = await getStripe().subscriptions.retrieve(session.subscription);
    const result = await syncSubscription(userId, sub, { resetCredits: true });
    if (result) {
      await sendActiveEmail(result.user.email, result.plan, sub, userId);
    }
  }
  return userId;
}

async function handleSubscriptionEvent(
  event: Stripe.Event,
  sub: Stripe.Subscription,
  resetCredits: boolean,
): Promise<string | null> {
  const userId = await resolveUserIdFromSubscription(sub);
  if (!userId) {
    logger.warn({ eventId: event.id, subId: sub.id }, 'subscription event missing userId');
    return null;
  }
  if (typeof sub.customer === 'string') {
    await ensureCustomerLinked(userId, sub.customer);
  }
  await syncSubscription(userId, sub, { resetCredits });
  return userId;
}

async function handleSubscriptionDeleted(
  event: Stripe.Event,
  sub: Stripe.Subscription,
): Promise<string | null> {
  const userId = await resolveUserIdFromSubscription(sub);
  if (!userId) return null;
  // Capture user/plan info before mutating, so we can email outside of the txn.
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  await applySubscriptionDeleted(userId, sub);
  if (user) {
    void sendEmail({
      to: user.email,
      template: 'subscription-canceled',
      data: { plan: user.plan, appUrl: env.APP_URL },
      userId,
    }).catch((err) => logger.warn({ err }, 'subscription-canceled email failed'));
  }
  return userId;
}

async function handleInvoicePaid(
  event: Stripe.Event,
  invoice: Stripe.Invoice,
): Promise<string | null> {
  const subscriptionId =
    typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
  if (!subscriptionId) return null;
  const sub = await getStripe().subscriptions.retrieve(subscriptionId);
  const userId = await resolveUserIdFromSubscription(sub);
  if (!userId) return null;
  if (typeof sub.customer === 'string') {
    await ensureCustomerLinked(userId, sub.customer);
  }
  // Credits reset on every paid invoice — this is the renewal path.
  const result = await syncSubscription(userId, sub, { resetCredits: true });
  if (result) {
    await sendActiveEmail(result.user.email, result.plan, sub, userId);
  }
  return userId;
}

async function handleInvoiceFailed(
  event: Stripe.Event,
  invoice: Stripe.Invoice,
): Promise<string | null> {
  const subscriptionId =
    typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id;
  if (!subscriptionId) return null;
  const userId = await markSubscriptionPastDue(subscriptionId);
  if (!userId) return null;
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return userId;
  void sendEmail({
    to: user.email,
    template: 'payment-failed',
    data: { plan: user.plan, manageUrl: `${env.APP_URL}/conta` },
    userId,
  }).catch((err) => logger.warn({ err }, 'payment-failed email failed'));
  return userId;
}

async function sendActiveEmail(
  to: string,
  plan: PlanId,
  sub: Stripe.Subscription,
  userId: string,
): Promise<void> {
  const planMeta = getPlan(plan);
  const periodEnd = sub.current_period_end
    ? new Date(sub.current_period_end * 1000).toLocaleDateString('pt-BR')
    : '—';
  void sendEmail({
    to,
    template: 'subscription-active',
    data: {
      plan: planMeta?.name ?? plan,
      creditsPerMonth: creditsForPlan(plan),
      periodEnd,
      manageUrl: `${env.APP_URL}/conta`,
    },
    userId,
  }).catch((err) => logger.warn({ err }, 'subscription-active email failed'));
}

router.post('/webhook', async (req: Request, res: Response) => {
  if (!isStripeConfigured() || !env.STRIPE_WEBHOOK_SECRET) {
    res.status(503).json({ error: 'billing_unavailable' });
    return;
  }

  const sig = req.headers['stripe-signature'];
  if (typeof sig !== 'string') {
    res.status(400).json({ error: 'missing_signature' });
    return;
  }

  // The body is a Buffer because index.ts mounts express.raw() before json().
  const body = req.body as Buffer;

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(body, sig, env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'invalid signature';
    logger.warn({ err: message }, 'stripe webhook signature verification failed');
    res.status(400).json({ error: 'invalid_signature' });
    return;
  }

  // Idempotency: if we already processed this event, ack 200 immediately.
  if (await alreadyProcessed(event.id)) {
    res.json({ received: true, duplicate: true });
    return;
  }

  // Stripe expects a 200 within ~5s. Do the work and ack at the end; long-running
  // tasks should be queued, but we keep things short here (a few DB writes + maybe
  // one Stripe.subscriptions.retrieve).
  let userId: string | null = null;
  try {
    switch (event.type) {
      case 'checkout.session.completed':
        userId = await handleCheckoutCompleted(event, event.data.object as Stripe.Checkout.Session);
        break;
      case 'customer.subscription.created':
        userId = await handleSubscriptionEvent(event, event.data.object as Stripe.Subscription, true);
        break;
      case 'customer.subscription.updated':
        userId = await handleSubscriptionEvent(event, event.data.object as Stripe.Subscription, false);
        break;
      case 'customer.subscription.deleted':
        userId = await handleSubscriptionDeleted(event, event.data.object as Stripe.Subscription);
        break;
      case 'invoice.paid':
        userId = await handleInvoicePaid(event, event.data.object as Stripe.Invoice);
        break;
      case 'invoice.payment_failed':
        userId = await handleInvoiceFailed(event, event.data.object as Stripe.Invoice);
        break;
      default:
        // Acknowledge unknown event types so Stripe stops retrying.
        logger.debug({ type: event.type, id: event.id }, 'unhandled stripe event');
    }
    await recordEvent(event, userId);
    res.json({ received: true });
  } catch (err) {
    logger.error({ err, eventId: event.id, eventType: event.type }, 'stripe webhook handler error');
    // Returning 500 makes Stripe retry — desired for transient failures.
    res.status(500).json({ error: 'webhook_handler_error' });
  }
});

export { router as billingRouter };
