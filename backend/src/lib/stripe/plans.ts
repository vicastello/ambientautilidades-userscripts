import type Stripe from 'stripe';
import { env } from '../../env.js';
import type { PlanId } from '../plans.js';
import { getStripe } from './client.js';
import { logger } from '../logger.js';

/**
 * Maps Stripe price IDs ↔ Volt plans.
 *
 * Two layers:
 *  1. ENV lookup — fastest path, configured via STRIPE_PRICE_*.
 *  2. Lookup-key fallback — if a price ID arrives that isn't in env (e.g.
 *     dashboard regenerated the price), we resolve it via the Stripe API
 *     using the lookup keys configured for each plan and cache the result
 *     in-process. Configurable via STRIPE_LOOKUP_KEY_*.
 *
 * Plans `free` and `enterprise` are not Stripe-billed and return null
 * from `planToPriceId`.
 */

const PLAN_TO_LOOKUP_KEY: Record<Exclude<PlanId, 'free' | 'enterprise'>, string> = {
  starter: env.STRIPE_LOOKUP_KEY_STARTER,
  pro: env.STRIPE_LOOKUP_KEY_PRO,
  scale: env.STRIPE_LOOKUP_KEY_SCALE,
};

const PLAN_TO_ENV_PRICE: Record<Exclude<PlanId, 'free' | 'enterprise'>, string> = {
  starter: env.STRIPE_PRICE_STARTER,
  pro: env.STRIPE_PRICE_PRO,
  scale: env.STRIPE_PRICE_SCALE,
};

const priceIdToPlanCache = new Map<string, PlanId>();
const planToPriceIdCache = new Map<PlanId, string>();

function seedFromEnv(): void {
  for (const [plan, priceId] of Object.entries(PLAN_TO_ENV_PRICE) as Array<
    [Exclude<PlanId, 'free' | 'enterprise'>, string]
  >) {
    if (priceId) {
      priceIdToPlanCache.set(priceId, plan);
      planToPriceIdCache.set(plan, priceId);
    }
  }
}

seedFromEnv();

async function resolveByLookupKey(plan: Exclude<PlanId, 'free' | 'enterprise'>): Promise<string | null> {
  const lookupKey = PLAN_TO_LOOKUP_KEY[plan];
  if (!lookupKey) return null;
  try {
    const list = await getStripe().prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
    const price = list.data[0];
    if (!price) return null;
    priceIdToPlanCache.set(price.id, plan);
    planToPriceIdCache.set(plan, price.id);
    return price.id;
  } catch (err) {
    logger.warn({ err, plan, lookupKey }, 'failed to resolve Stripe price by lookup key');
    return null;
  }
}

async function resolvePlanByPriceFromStripe(priceId: string): Promise<PlanId | null> {
  try {
    const price = await getStripe().prices.retrieve(priceId);
    const lookupKey = price.lookup_key;
    if (!lookupKey) return null;
    const entry = (Object.entries(PLAN_TO_LOOKUP_KEY) as Array<
      [Exclude<PlanId, 'free' | 'enterprise'>, string]
    >).find(([, key]) => key === lookupKey);
    if (!entry) return null;
    const [plan] = entry;
    priceIdToPlanCache.set(priceId, plan);
    planToPriceIdCache.set(plan, priceId);
    return plan;
  } catch (err) {
    logger.warn({ err, priceId }, 'failed to resolve Stripe price -> plan');
    return null;
  }
}

/**
 * priceId -> Volt plan. Synchronous fast-path via env/cache; falls back to
 * Stripe API on miss (returns Promise).
 */
export async function priceIdToPlan(priceId: string): Promise<PlanId | null> {
  const cached = priceIdToPlanCache.get(priceId);
  if (cached) return cached;
  return resolvePlanByPriceFromStripe(priceId);
}

export function priceIdToPlanSync(priceId: string): PlanId | null {
  return priceIdToPlanCache.get(priceId) ?? null;
}

/**
 * plan -> Stripe priceId. Returns null for free/enterprise. May resolve
 * via Stripe API on cold cache when env mapping is missing.
 */
export async function planToPriceId(plan: PlanId): Promise<string | null> {
  if (plan === 'free' || plan === 'enterprise') return null;
  const cached = planToPriceIdCache.get(plan);
  if (cached) return cached;
  return resolveByLookupKey(plan);
}

/** Lifts a plan id from a Subscription's first item (line item) — covers all webhook flows. */
export async function planFromSubscription(sub: Stripe.Subscription): Promise<PlanId | null> {
  const item = sub.items.data[0];
  if (!item) return null;
  const priceId = item.price.id;
  return priceIdToPlan(priceId);
}
