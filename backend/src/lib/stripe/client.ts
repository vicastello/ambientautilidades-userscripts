import Stripe from 'stripe';
import { env } from '../../env.js';

/**
 * Stripe SDK client. Pinned to a stable API version so behavior does not
 * shift if Stripe rolls out a new default. Bump deliberately on upgrade.
 */
export const STRIPE_API_VERSION: Stripe.LatestApiVersion = '2024-12-18.acacia' as Stripe.LatestApiVersion;

let stripeSingleton: Stripe | null = null;

export function getStripe(): Stripe {
  if (!stripeSingleton) {
    if (!env.STRIPE_SECRET_KEY) {
      throw new Error('STRIPE_SECRET_KEY is not configured');
    }
    stripeSingleton = new Stripe(env.STRIPE_SECRET_KEY, {
      apiVersion: STRIPE_API_VERSION,
      maxNetworkRetries: 2,
      timeout: 20_000,
      typescript: true,
    });
  }
  return stripeSingleton;
}

export function isStripeConfigured(): boolean {
  return Boolean(env.STRIPE_SECRET_KEY);
}
