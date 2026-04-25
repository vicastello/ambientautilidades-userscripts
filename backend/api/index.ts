/**
 * Volt API — Vercel function entry point.
 *
 * Importa o Express app e exporta como handler default. Vercel rewrita
 * TUDO de `/(.*)` pra `/api/index` (config em vercel.json).
 *
 * `bodyParser: false` é OBRIGATÓRIO — Stripe precisa do raw body pra verificar
 * a signature do webhook, e o Express já tem seu próprio middleware (express.raw
 * pra /billing/webhook, express.json pro resto).
 */

import { createApp } from '../src/app.js';
import { assertProductionEnv } from '../src/env.js';

assertProductionEnv();

const app = createApp();

export const config = {
  api: {
    bodyParser: false,
  },
};

export default app;
