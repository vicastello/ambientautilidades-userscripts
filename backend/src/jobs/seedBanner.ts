import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { banners } from '../db/schema.js';
import { logger } from '../lib/logger.js';

/**
 * Idempotent banner seed. Inserts one default banner if none active.
 * Triggered on boot when SEED_ON_BOOT=true. Default off in prod.
 */
export async function seedBannerIfMissing(): Promise<void> {
  const existing = await db
    .select({ id: banners.id })
    .from(banners)
    .where(eq(banners.active, true))
    .limit(1);
  if (existing.length > 0) {
    logger.info('seedBanner: active banner already exists — skipping');
    return;
  }

  await db.insert(banners).values({
    title: 'Volt Pro — 2.000 respostas/mês',
    subtitle: 'Upgrade por R$ 79/mês e dispare no atendimento Shopee.',
    ctaText: 'Ver planos',
    ctaUrl: 'https://voltbr.com/precos',
    variant: 'upgrade',
    dismissible: true,
    active: true,
  });
  logger.info('seedBanner: inserted default banner');
}
