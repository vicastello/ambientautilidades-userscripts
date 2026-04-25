import { Router } from 'express';
import { PLANS } from '../lib/plans.js';

const router = Router();

/**
 * Catálogo público de planos. Sem auth — o site marketing também consome.
 */
router.get('/', (_req, res) => {
  res.json({ plans: PLANS });
});

export { router as plansRouter };
