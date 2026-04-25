/**
 * Volt API — local dev server.
 *
 * Em produção (Vercel) o entry point é `api/index.ts` que importa o app
 * direto sem fazer listen. Este arquivo serve só pra `npm run dev` rodando
 * em localhost:8788.
 */

import http from 'node:http';
import { assertProductionEnv, env, isProd } from './env.js';
import { logger } from './lib/logger.js';
import { pool } from './db/client.js';
import { seedBannerIfMissing } from './jobs/seedBanner.js';
import { createApp } from './app.js';

assertProductionEnv();

const SERVICE_VERSION = process.env.npm_package_version ?? '1.0.0';

async function start(): Promise<http.Server> {
  if (env.SEED_ON_BOOT) {
    try {
      await seedBannerIfMissing();
    } catch (err) {
      logger.warn({ err }, 'seedBannerIfMissing failed (continuing)');
    }
  }

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, env: env.NODE_ENV, version: SERVICE_VERSION },
      'volt-api listening (local dev)',
    );
  });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'received shutdown signal — closing');
    const killTimer = setTimeout(() => {
      logger.error('forced exit after 25s');
      process.exit(1);
    }, 25_000);
    killTimer.unref();
    server.close((err) => {
      if (err) logger.error({ err }, 'http server close errored');
      // pool.end is a no-op on Neon HTTP driver but matters for local pg.Pool.
      const maybeEnd = (pool as unknown as { end?: () => Promise<void> }).end;
      if (typeof maybeEnd === 'function') {
        maybeEnd
          .call(pool)
          .catch((perr: unknown) => logger.error({ err: perr }, 'pool end errored'));
      }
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
