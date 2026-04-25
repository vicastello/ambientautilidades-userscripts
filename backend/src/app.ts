/**
 * Volt API — Express app factory.
 *
 * Exports the configured Express app **without** calling listen.
 * Two consumers:
 *   - src/index.ts (local dev): wraps with app.listen + graceful shutdown
 *   - api/index.ts (Vercel):   wraps with @vercel/node handler adapter
 */

import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import cors, { type CorsOptions } from 'cors';
import { pinoHttp } from 'pino-http';

// helmet via createRequire — alguns runtimes serverless (Vercel build) tropeçam
// no default-export resolution do helmet (CJS+ESM dual). Forçar CJS resolve isso.
const requireCjs = createRequire(import.meta.url);
const helmet = requireCjs('helmet') as typeof import('helmet').default;
import { env } from './env.js';
import { logger } from './lib/logger.js';
import { ping } from './db/client.js';
import { authRouter } from './routes/auth.js';
import { meRouter } from './routes/me.js';
import { chatRouter } from './routes/chat.js';
import { conversationsRouter } from './routes/conversations.js';
import { bannerRouter } from './routes/banner.js';
import { plansRouter } from './routes/plans.js';
import { legalRouter } from './routes/legal.js';
import { billingRouter } from './routes/billing.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { globalLimiter } from './middleware/rateLimit.js';

const SERVICE_VERSION = process.env.npm_package_version ?? '1.0.0';

function buildCors(): CorsOptions {
  const patterns = env.CORS_ORIGIN.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const matchers = patterns.map((pattern) => {
    if (pattern === '*') return () => true;
    if (pattern.includes('*')) {
      const escaped = pattern.replace(/[-/\\^$+?.()|[\]{}]/g, '\\$&').replace(/\*/g, '.*');
      const regex = new RegExp(`^${escaped}$`);
      return (origin: string) => regex.test(origin);
    }
    return (origin: string) => origin === pattern;
  });

  return {
    credentials: true,
    origin: (origin, cb) => {
      if (!origin) {
        cb(null, true);
        return;
      }
      const ok = matchers.some((m) => m(origin));
      if (ok) cb(null, true);
      else cb(new Error(`origin ${origin} not allowed by CORS`));
    },
  };
}

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind a proxy in both Render and Vercel — req.ip needs this for rate limit.
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  app.use(cors(buildCors()));

  // Request id + structured logger. Skip /health and /ready spam.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const headerId = req.headers['x-request-id'];
    const reqId = typeof headerId === 'string' && headerId.length > 0 ? headerId : randomUUID();
    (req as Request & { id: string }).id = reqId;
    next();
  });
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as Request & { id?: string }).id ?? randomUUID(),
      autoLogging: {
        ignore: (req) => req.url === '/health' || req.url === '/ready',
      },
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      serializers: {
        req(req) {
          return {
            id: (req as Request & { id?: string }).id,
            method: req.method,
            url: req.url,
            remoteAddress: req.socket?.remoteAddress,
          };
        },
      },
    }),
  );

  // CRITICAL: Stripe webhook needs the raw body for signature verification.
  // MUST be mounted BEFORE express.json() so the body parser doesn't consume it.
  // On Vercel: api/index.ts disables Vercel's bodyParser via config export so the
  // raw stream reaches this middleware.
  app.use('/billing/webhook', express.raw({ type: 'application/json', limit: '1mb' }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      version: SERVICE_VERSION,
      uptime: process.uptime(),
      env: env.NODE_ENV,
    });
  });

  app.get('/ready', async (_req: Request, res: Response) => {
    const dbOk = await ping();
    if (!dbOk) {
      res.status(503).json({ ok: false, db: false });
      return;
    }
    res.json({ ok: true, db: true });
  });

  app.use(globalLimiter);

  app.use('/auth', authRouter);
  app.use('/me', meRouter);
  app.use('/chat', chatRouter);
  app.use('/conversations', conversationsRouter);
  app.use('/banner', bannerRouter);
  app.use('/plans', plansRouter);
  app.use('/legal', legalRouter);
  app.use('/billing', billingRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
