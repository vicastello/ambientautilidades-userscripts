import { randomBytes, randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { passwordResets, refreshTokens, users } from '../db/schema.js';
import { sha256Hex } from '../lib/crypto.js';
import {
  refreshTokenExpiry,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../lib/jwt.js';
import { sendEmail } from '../lib/email/resend.js';
import { logger } from '../lib/logger.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { DEFAULT_PREFERENCES, parsePreferences } from '../types.js';
import { env } from '../env.js';

const router = Router();
router.use(authLimiter);

const signupSchema = z.object({
  email: z.string().email('E-mail inválido.').transform((v) => v.toLowerCase().trim()),
  password: z.string().min(8, 'Senha deve ter pelo menos 8 caracteres.'),
  storeName: z.string().min(1, 'Nome da loja é obrigatório.').max(200),
});

const loginSchema = z.object({
  email: z.string().email('E-mail inválido.').transform((v) => v.toLowerCase().trim()),
  password: z.string().min(1, 'Senha obrigatória.'),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const resetRequestSchema = z.object({
  email: z.string().email('E-mail inválido.').transform((v) => v.toLowerCase().trim()),
});

const resetConfirmSchema = z.object({
  token: z.string().min(10),
  newPassword: z.string().min(8, 'Senha deve ter pelo menos 8 caracteres.'),
});

function publicUser(row: typeof users.$inferSelect) {
  return {
    id: row.id,
    email: row.email,
    storeName: row.storeName,
    credits: row.credits,
    plan: row.plan,
  };
}

async function issueTokens(
  userId: string,
  email: string,
  meta: { userAgent?: string; ip?: string },
): Promise<{ accessToken: string; refreshToken: string }> {
  const accessToken = signAccessToken({ sub: userId, email });
  const jti = randomUUID();
  const refreshToken = signRefreshToken({ sub: userId, jti });
  await db.insert(refreshTokens).values({
    userId,
    tokenHash: sha256Hex(jti),
    expiresAt: refreshTokenExpiry(),
    userAgent: meta.userAgent ?? null,
    ip: meta.ip ?? null,
  });
  return { accessToken, refreshToken };
}

function clientMeta(req: { headers: Record<string, unknown>; ip?: string }) {
  const ua = req.headers['user-agent'];
  return {
    userAgent: typeof ua === 'string' ? ua.slice(0, 500) : undefined,
    ip: req.ip,
  };
}

router.post('/signup', validateBody(signupSchema), async (req, res: Response) => {
  const body = req.body as z.infer<typeof signupSchema>;

  const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, body.email)).limit(1);
  if (existing.length > 0) {
    res.status(409).json({ error: 'email_already_exists', detail: 'Este e-mail já está cadastrado.' });
    return;
  }

  // bcrypt cost 12 — heavier than the stub's 10, intentional for prod.
  const passwordHash = await bcrypt.hash(body.password, 12);

  const [created] = await db
    .insert(users)
    .values({
      email: body.email,
      passwordHash,
      storeName: body.storeName,
      credits: env.SIGNUP_FREE_CREDITS,
      plan: 'free',
      preferences: { ...DEFAULT_PREFERENCES },
    })
    .returning();

  if (!created) {
    res.status(500).json({ error: 'internal_error', detail: 'Falha ao criar conta.' });
    return;
  }

  const meta = clientMeta(req);
  const { accessToken, refreshToken } = await issueTokens(created.id, created.email, meta);

  // Fire-and-forget welcome email — we don't block signup response on email delivery.
  void sendEmail({
    to: created.email,
    template: 'welcome',
    data: { name: created.storeName, storeName: created.storeName, appUrl: env.APP_URL },
    userId: created.id,
  }).catch((err) => logger.warn({ err }, 'welcome email failed'));

  res.status(201).json({ token: accessToken, refreshToken, user: publicUser(created) });
});

router.post('/login', validateBody(loginSchema), async (req, res: Response) => {
  const body = req.body as z.infer<typeof loginSchema>;
  const [row] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
  if (!row) {
    res.status(401).json({ error: 'invalid_credentials', detail: 'E-mail ou senha incorretos.' });
    return;
  }
  const ok = await bcrypt.compare(body.password, row.passwordHash);
  if (!ok) {
    res.status(401).json({ error: 'invalid_credentials', detail: 'E-mail ou senha incorretos.' });
    return;
  }

  const meta = clientMeta(req);
  const { accessToken, refreshToken } = await issueTokens(row.id, row.email, meta);
  res.json({ token: accessToken, refreshToken, user: publicUser(row) });
});

router.post('/refresh', validateBody(refreshSchema), async (req, res: Response) => {
  const body = req.body as z.infer<typeof refreshSchema>;
  let decoded;
  try {
    decoded = verifyRefreshToken(body.refreshToken);
  } catch {
    res.status(401).json({ error: 'invalid_token', detail: 'Refresh token inválido ou expirado.' });
    return;
  }

  const tokenHash = sha256Hex(decoded.jti);
  const now = new Date();

  // Look up the refresh row, ensure it isn't revoked or expired.
  const [stored] = await db
    .select()
    .from(refreshTokens)
    .where(
      and(
        eq(refreshTokens.tokenHash, tokenHash),
        isNull(refreshTokens.revokedAt),
        gt(refreshTokens.expiresAt, now),
      ),
    )
    .limit(1);

  if (!stored || stored.userId !== decoded.sub) {
    res.status(401).json({ error: 'invalid_token', detail: 'Refresh token inválido ou expirado.' });
    return;
  }

  // Rotation: revoke the old, issue a new pair.
  await db
    .update(refreshTokens)
    .set({ revokedAt: now })
    .where(eq(refreshTokens.id, stored.id));

  const [user] = await db.select().from(users).where(eq(users.id, decoded.sub)).limit(1);
  if (!user) {
    res.status(401).json({ error: 'invalid_token', detail: 'Conta não encontrada.' });
    return;
  }

  const meta = clientMeta(req);
  const { accessToken, refreshToken } = await issueTokens(user.id, user.email, meta);
  res.json({ token: accessToken, refreshToken });
});

router.post('/logout', validateBody(refreshSchema), async (req, res: Response) => {
  const body = req.body as z.infer<typeof refreshSchema>;
  try {
    const decoded = verifyRefreshToken(body.refreshToken);
    const tokenHash = sha256Hex(decoded.jti);
    await db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.tokenHash, tokenHash), isNull(refreshTokens.revokedAt)));
  } catch {
    // Always 200 — logout is best-effort.
  }
  res.json({ ok: true });
});

router.post(
  '/password-reset/request',
  validateBody(resetRequestSchema),
  async (req, res: Response) => {
    const body = req.body as z.infer<typeof resetRequestSchema>;
    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    // Always 200 — never reveal whether the email exists.
    if (!user) {
      res.json({ ok: true });
      return;
    }

    const tokenPlain = randomBytes(32).toString('hex');
    const tokenHash = sha256Hex(tokenPlain);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000); // 30 minutes
    await db.insert(passwordResets).values({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    const resetUrl = `${env.APP_URL}/conta/redefinir-senha?token=${tokenPlain}`;
    void sendEmail({
      to: user.email,
      template: 'password-reset',
      data: { resetUrl, expiresInMinutes: 30 },
      userId: user.id,
      skipDedupe: true,
    }).catch((err) => logger.warn({ err }, 'password-reset email failed'));

    res.json({ ok: true });
  },
);

router.post(
  '/password-reset/confirm',
  validateBody(resetConfirmSchema),
  async (req, res: Response) => {
    const body = req.body as z.infer<typeof resetConfirmSchema>;
    const tokenHash = sha256Hex(body.token);
    const now = new Date();

    const [reset] = await db
      .select()
      .from(passwordResets)
      .where(
        and(
          eq(passwordResets.tokenHash, tokenHash),
          isNull(passwordResets.usedAt),
          gt(passwordResets.expiresAt, now),
        ),
      )
      .limit(1);

    if (!reset) {
      res.status(400).json({
        error: 'invalid_reset_token',
        detail: 'Token de redefinição inválido ou expirado.',
      });
      return;
    }

    const passwordHash = await bcrypt.hash(body.newPassword, 12);
    await db
      .update(users)
      .set({ passwordHash, updatedAt: now })
      .where(eq(users.id, reset.userId));

    await db
      .update(passwordResets)
      .set({ usedAt: now })
      .where(eq(passwordResets.id, reset.id));

    // Invalidate all refresh tokens — every device has to log in again.
    await db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, reset.userId), isNull(refreshTokens.revokedAt)));

    res.json({ ok: true });
  },
);

// Silence unused-import warnings for sql template tag.
void sql;

export { router as authRouter };
