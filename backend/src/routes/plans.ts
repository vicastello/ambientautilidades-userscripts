import { Router, type Response } from 'express';
import { PLANS } from '../lib/plans.js';

const router = Router();

/**
 * Catálogo público de planos. Sem auth — site marketing também consome.
 */
router.get('/', (_req, res: Response) => {
  res.json({ plans: PLANS });
});

export { router as plansRouter };
