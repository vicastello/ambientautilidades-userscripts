import 'dotenv/config';
import express, {
  type ErrorRequestHandler,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import cors from 'cors';

import './db.js';
import { authRouter } from './routes/auth.js';
import { bannerRouter } from './routes/banner.js';
import { chatRouter } from './routes/chat.js';
import { conversationsRouter } from './routes/conversations.js';
import { legalRouter } from './routes/legal.js';
import { meRouter } from './routes/me.js';
import { plansRouter } from './routes/plans.js';

const PORT = Number.parseInt(process.env.PORT ?? '8787', 10);

function parseCorsOrigins(): (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void) => void {
  const raw = process.env.CORS_ORIGIN ?? 'chrome-extension://*,http://localhost:5173';
  const patterns = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const matchers = patterns.map((pattern) => {
    if (pattern === '*') {
      return () => true;
    }
    if (pattern.includes('*')) {
      const escaped = pattern
        .replace(/[-/\\^$+?.()|[\]{}]/g, '\\$&')
        .replace(/\*/g, '.*');
      const regex = new RegExp(`^${escaped}$`);
      return (origin: string) => regex.test(origin);
    }
    return (origin: string) => origin === pattern;
  });

  return (origin, cb) => {
    // Allow non-browser clients / same-origin / curl where origin is undefined.
    if (!origin) {
      cb(null, true);
      return;
    }
    const allowed = matchers.some((m) => m(origin));
    if (allowed) {
      cb(null, true);
    } else {
      cb(new Error(`origin ${origin} not allowed by CORS`));
    }
  };
}

const app = express();

app.disable('x-powered-by');
app.use(
  cors({
    origin: parseCorsOrigins(),
    credentials: true,
  }),
);
app.use(express.json({ limit: '1mb' }));

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'volt-backend-stub' });
});

app.use('/auth', authRouter);
app.use('/me', meRouter);
app.use('/chat', chatRouter);
app.use('/conversations', conversationsRouter);
app.use('/banner', bannerRouter);
app.use('/legal', legalRouter);
app.use('/plans', plansRouter);

// 404 handler.
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: 'not_found',
    detail: 'Endpoint não encontrado.',
  });
});

// Error handler. Always JSON, never stack traces.
const errorHandler: ErrorRequestHandler = (err, _req, res, _next: NextFunction) => {
  const status = typeof err?.status === 'number' ? err.status : 500;
  const message = err instanceof Error ? err.message : 'internal error';
  // Log with sanitized details; never log request body (could contain BYOK keys).
  console.error(`[error] ${status} ${message}`);
  res.status(status).json({
    error: status >= 500 ? 'internal_error' : 'request_error',
    detail: status >= 500 ? 'Erro interno do servidor.' : message,
  });
};
app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`[volt-backend-stub] listening on http://localhost:${PORT}`);
});
