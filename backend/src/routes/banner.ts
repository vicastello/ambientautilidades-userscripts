import { Router, type Response } from 'express';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { banners } from '../db/schema.js';

const router = Router();

router.get('/current', async (_req, res: Response) => {
  const [row] = await db
    .select()
    .from(banners)
    .where(eq(banners.active, true))
    .orderBy(desc(banners.createdAt))
    .limit(1);

  if (!row) {
    res.status(204).end();
    return;
  }

  res.json({
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    ctaText: row.ctaText,
    ctaUrl: row.ctaUrl,
    variant: row.variant,
    dismissible: row.dismissible,
    imageUrl: null,
  });
});

export { router as bannerRouter };
