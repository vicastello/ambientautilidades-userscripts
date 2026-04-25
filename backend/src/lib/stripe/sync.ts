import type Stripe from 'stripe';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { subscriptions, users, type User } from '../../db/schema.js';
import { creditsForPlan, type PlanId } from '../plans.js';
import { logger } from '../logger.js';
import { planFromSubscription } from './plans.js';

/**
 * Map Stripe subscription.status to our internal enum. Stripe statuses we
 * care about: active, past_due, canceled, trialing, incomplete, incomplete_expired,
 * unpaid, paused. We pass them through 1:1 — the table column is text.
 */
function normalizeStatus(status: Stripe.Subscription.Status): string {
  return status;
}

function dateFromTs(ts: number | null | undefined): Date | null {
  if (!ts) return null;
  return new Date(ts * 1000);
}

export interface SyncResult {
  user: User;
  plan: PlanId;
  resetCredits: boolean;
}

/**
 * Idempotent sync: upserts the subscription row keyed by stripe_subscription_id,
 * updates the user's plan, and (when `resetCredits` is true) refills credits
 * to the plan's monthly quota. Caller chooses when to reset (created + invoice.paid).
 */
export async function syncSubscription(
  userId: string,
  sub: Stripe.Subscription,
  options: { resetCredits: boolean },
): Promise<SyncResult | null> {
  const plan = await planFromSubscription(sub);
  if (!plan) {
    logger.warn({ subId: sub.id }, 'sync: could not resolve plan from subscription');
    return null;
  }

  const item = sub.items.data[0];
  if (!item) {
    logger.warn({ subId: sub.id }, 'sync: subscription has no line items');
    return null;
  }

  const status = normalizeStatus(sub.status);
  const now = new Date();
  const periodStart = dateFromTs(sub.current_period_start);
  const periodEnd = dateFromTs(sub.current_period_end);

  // Upsert subscription row by stripe_subscription_id.
  await db
    .insert(subscriptions)
    .values({
      userId,
      stripeSubscriptionId: sub.id,
      stripePriceId: item.price.id,
      plan,
      status,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: sub.cancel_at_period_end,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: subscriptions.stripeSubscriptionId,
      set: {
        userId,
        stripePriceId: item.price.id,
        plan,
        status,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: sub.cancel_at_period_end,
        updatedAt: now,
      },
    });

  // Update user.plan + (optionally) refill credits.
  const userPatch: Partial<typeof users.$inferInsert> = {
    plan: plan === 'enterprise' ? 'enterprise' : plan,
    updatedAt: now,
  };
  if (sub.customer && typeof sub.customer === 'string') {
    userPatch.stripeCustomerId = sub.customer;
  }
  if (options.resetCredits && (status === 'active' || status === 'trialing')) {
    userPatch.credits = creditsForPlan(plan);
  }

  const [updated] = await db
    .update(users)
    .set(userPatch)
    .where(eq(users.id, userId))
    .returning();

  if (!updated) return null;
  return { user: updated, plan, resetCredits: options.resetCredits };
}

/**
 * Mark subscription past_due without touching credits. Used on invoice.payment_failed.
 */
export async function markSubscriptionPastDue(stripeSubscriptionId: string): Promise<string | null> {
  const now = new Date();
  const [row] = await db
    .update(subscriptions)
    .set({ status: 'past_due', updatedAt: now })
    .where(eq(subscriptions.stripeSubscriptionId, stripeSubscriptionId))
    .returning();
  return row?.userId ?? null;
}

/**
 * Soft cancel: when a subscription is fully deleted by Stripe (after
 * cancel_at_period_end window expires), drop the user back to free.
 *
 * DECISION: keep remaining credits intact. Per docs/BILLING.md the default
 * is the more generous "let the user burn down what they paid for".
 */
export async function applySubscriptionDeleted(
  userId: string,
  sub: Stripe.Subscription,
): Promise<void> {
  const now = new Date();
  await db
    .update(subscriptions)
    .set({
      status: 'canceled',
      cancelAtPeriodEnd: false,
      updatedAt: now,
    })
    .where(eq(subscriptions.stripeSubscriptionId, sub.id));

  await db
    .update(users)
    .set({ plan: 'free', updatedAt: now })
    .where(eq(users.id, userId));
}
