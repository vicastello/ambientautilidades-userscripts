import { randomUUID } from 'node:crypto';
import http from 'node:http';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import cors, { type CorsOptions } from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { assertProductionEnv, env, isProd } from './env.js';
import { logger } from './lib/logger.js';
import { pool, ping } from './db/client.js';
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
import { seedBannerIfMissing } from './jobs/seedBanner.js';

assertProductionEnv();

const SERVICE_VERSION = process.env.npm_package_version ?? '1.0.0';

// ---------------------------------------------------------------------------
// CORS — comma-separated origins, supports wildcard glob (e.g. chrome-extension://*).
// ---------------------------------------------------------------------------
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
      // Same-origin / curl / server-to-server requests have no Origin header.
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

// ---------------------------------------------------------------------------
// App bootstrap
// ---------------------------------------------------------------------------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Render is behind a proxy; rate limiter needs req.ip.

// helmet — security headers tuned for a JSON API. Disable contentSecurityPolicy
// (no HTML responses to constrain) and crossOriginEmbedderPolicy (we don't serve
// browsing contexts).
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);

app.use(cors(buildCors()));

// Request id + structured logger. Skip log spam from /health and /ready.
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
app.use('/billing/webhook', express.raw({ type: 'application/json', limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));

// Liveness — does NOT touch the database. Should always be cheap and green
// while the process is up.
app.get('/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    version: SERVICE_VERSION,
    uptime: process.uptime(),
    env: env.NODE_ENV,
  });
});

// Readiness — checks the DB. Render and other orchestrators can route traffic
// based on this.
app.get('/ready', async (_req: Request, res: Response) => {
  const dbOk = await ping();
  if (!dbOk) {
    res.status(503).json({ ok: false, db: false });
    return;
  }
  res.json({ ok: true, db: true });
});

// Global rate-limit for non-health routes.
app.use(globalLimiter);

// Routers
app.use('/auth', authRouter);
app.use('/me', meRouter);
app.use('/chat', chatRouter);
app.use('/conversations', conversationsRouter);
app.use('/banner', bannerRouter);
app.use('/plans', plansRouter);
app.use('/legal', legalRouter);
app.use('/billing', billingRouter);

// 404 + error handlers go last.
app.use(notFoundHandler);
app.use(errorHandler);

// ---------------------------------------------------------------------------
// Start + graceful shutdown
// ---------------------------------------------------------------------------
async function start(): Promise<http.Server> {
  if (env.SEED_ON_BOOT) {
    try {
      await seedBannerIfMissing();
    } catch (err) {
      logger.warn({ err }, 'seedBannerIfMissing failed (continuing)');
    }
  }

  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        env: env.NODE_ENV,
        version: SERVICE_VERSION,
      },
      'volt-api listening',
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'received shutdown signal — closing');
    // Give in-flight requests up to 25s, well under Render's 30s SIGKILL timer.
    const killTimer = setTimeout(() => {
      logger.error('forced exit after 25s');
      process.exit(1);
    }, 25_000);
    killTimer.unref();
    server.close((err) => {
      if (err) logger.error({ err }, 'http server close errored');
      pool.end().catch((perr) => logger.error({ err: perr }, 'pool end errored'));
      logger.info('clean exit');
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, 'unhandled rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught exception');
    if (isProd) process.exit(1);
  });

  return server;
}

start().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
