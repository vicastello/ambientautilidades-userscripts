import { Router } from 'express';
import { db, type BannerRow } from '../db.js';

const router = Router();

router.get('/current', (_req, res) => {
  const row = db
    .prepare<unknown[], BannerRow>(
      `SELECT * FROM banners
         WHERE active = 1
         ORDER BY created_at DESC
         LIMIT 1`,
    )
    .get();

  if (!row) {
    res.status(204).end();
    return;
  }

  res.json({
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    ctaText: row.cta_text,
    ctaUrl: row.cta_url,
    variant: row.variant,
    dismissible: row.dismissible === 1,
    imageUrl: null,
  });
});

export { router as bannerRouter };
