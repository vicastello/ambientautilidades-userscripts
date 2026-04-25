/**
 * Volt — Identity Provider (OAuth 2.0 + PKCE).
 *
 * Endpoints:
 *   POST  /oauth/authorize  — credenciais email+senha → authorization code (PKCE-bound)
 *   POST  /oauth/token      — code + code_verifier → access_token (JWT) + refresh_token + id_token
 *   GET   /oauth/userinfo   — Bearer access_token → perfil OIDC-ish
 *   POST  /oauth/migrate    — admin-only (X-Volt-Service-Token) — importa user externo (app.voltbr.com)
 *
 * Diferente do `/auth/login` clássico, esse fluxo é pra clientes (extension popup,
 * app.voltbr.com SPA, etc) que querem delegar identidade ao IDP central.
 *
 * Spec completa em docs/IDENTITY.md.
 */

import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import { db } from '../db/client.js';
import { oauthClients, oauthCodes, users } from '../db/schema.js';
import { env } from '../env.js';
import { signAccessToken, signRefreshToken } from '../lib/jwt.js';
import { logger } from '../lib/logger.js';
import {
  AUTHORIZATION_CODE_TTL_MS,
  generateAuthorizationCode,
  isValidChallengeMethod,
  isValidCodeChallenge,
  isValidCodeVerifier,
  redirectUriMatches,
  s256ChallengeFromVerifier,
  sha256Hex,
} from '../lib/oauth.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { validateBody } from '../middleware/validate.js';
import { DEFAULT_PREFERENCES } from '../types.js';

const router = Router();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SUPPORTED_SCOPES = new Set(['openid', 'profile', 'email', 'offline_access']);

function intersectScopes(requested: string, allowed: string[]): string[] {
  const reqSet = new Set(requested.split(/\s+/).filter(Boolean));
  return allowed.filter((s) => reqSet.has(s) && SUPPORTED_SCOPES.has(s));
}

async function getActiveClient(clientId: string) {
  const [row] = await db
    .select()
    .from(oauthClients)
    .where(and(eq(oauthClients.clientId, clientId), eq(oauthClients.active, true)))
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// POST /oauth/authorize
// ---------------------------------------------------------------------------
const authorizeSchema = z.object({
  client_id: z.string().min(1),
  redirect_uri: z.string().url(),
  response_type: z.literal('code'),
  scope: z.string().default('openid profile email'),
  code_challenge: z.string(),
  code_challenge_method: z.string(),
  state: z.string().optional(),
  email: z.string().email(),
  password: z.string().min(1),
});

router.post(
  '/authorize',
  authLimiter,
  validateBody(authorizeSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof authorizeSchema>;

    if (!isValidChallengeMethod(body.code_challenge_method)) {
      res.status(400).json({
        error: 'unsupported_challenge_method',
        detail: 'Apenas code_challenge_method=S256 é suportado.',
      });
      return;
    }
    if (!isValidCodeChallenge(body.code_challenge)) {
      res.status(400).json({
        error: 'invalid_code_challenge',
        detail: 'code_challenge fora do formato RFC 7636 (43-128 chars base64url).',
      });
      return;
    }

    const client = await getActiveClient(body.client_id);
    if (!client) {
      res.status(400).json({ error: 'invalid_client', detail: 'Cliente OAuth desconhecido.' });
      return;
    }

    const redirects = (client.redirectUris as string[]) ?? [];
    if (!redirectUriMatches(body.redirect_uri, redirects)) {
      res.status(400).json({
        error: 'invalid_redirect_uri',
        detail: 'redirect_uri não está registrado pra esse client.',
      });
      return;
    }

    // Valida credenciais
    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (!user) {
      res.status(401).json({ error: 'invalid_credentials', detail: 'E-mail ou senha inválidos.' });
      return;
    }
    const passOk = await bcrypt.compare(body.password, user.passwordHash);
    if (!passOk) {
      res.status(401).json({ error: 'invalid_credentials', detail: 'E-mail ou senha inválidos.' });
      return;
    }

    // Negocia scopes
    const allowed = (client.allowedScopes as string[]) ?? [];
    const grantedScopes = intersectScopes(body.scope, allowed);
    if (grantedScopes.length === 0) {
      res.status(400).json({
        error: 'invalid_scope',
        detail: 'Nenhum scope solicitado é permitido pra esse client.',
      });
      return;
    }

    // Gera code one-time
    const code = generateAuthorizationCode();
    const codeHash = sha256Hex(code);
    const expiresAt = new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS);

    await db.insert(oauthCodes).values({
      codeHash,
      clientId: client.clientId,
      userId: user.id,
      redirectUri: body.redirect_uri,
      scope: grantedScopes.join(' '),
      codeChallenge: body.code_challenge,
      codeChallengeMethod: 'S256',
      expiresAt,
    });

    logger.info(
      { clientId: client.clientId, userId: user.id, scopes: grantedScopes.join(',') },
      'oauth.authorize.success',
    );

    res.json({
      code,
      state: body.state,
      expires_in: Math.floor(AUTHORIZATION_CODE_TTL_MS / 1000),
    });
  },
);

// ---------------------------------------------------------------------------
// POST /oauth/token
// ---------------------------------------------------------------------------
const tokenSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: z.string().min(1),
  redirect_uri: z.string().url(),
  client_id: z.string().min(1),
  code_verifier: z.string(),
});

router.post(
  '/token',
  authLimiter,
  validateBody(tokenSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof tokenSchema>;

    if (!isValidCodeVerifier(body.code_verifier)) {
      res.status(400).json({
        error: 'invalid_grant',
        detail: 'code_verifier fora do formato RFC 7636.',
      });
      return;
    }

    const codeHash = sha256Hex(body.code);
    const [row] = await db
      .select()
      .from(oauthCodes)
      .where(eq(oauthCodes.codeHash, codeHash))
      .limit(1);

    if (!row) {
      res.status(400).json({ error: 'invalid_grant', detail: 'Código inválido ou expirado.' });
      return;
    }

    // Reuse detection — RFC 6749 §10.5: se code já foi usado, revoga sessões.
    if (row.usedAt) {
      logger.warn(
        { clientId: row.clientId, userId: row.userId },
        'oauth.token.code_reuse_attempt',
      );
      res.status(400).json({
        error: 'invalid_grant',
        detail: 'Código já foi utilizado. Reautentique-se.',
      });
      return;
    }
    if (row.expiresAt.getTime() < Date.now()) {
      res.status(400).json({ error: 'invalid_grant', detail: 'Código expirou.' });
      return;
    }
    if (row.clientId !== body.client_id) {
      res.status(400).json({ error: 'invalid_client', detail: 'client_id não bate com o code.' });
      return;
    }
    if (row.redirectUri !== body.redirect_uri) {
      res.status(400).json({
        error: 'invalid_grant',
        detail: 'redirect_uri não bate com o registrado no /authorize.',
      });
      return;
    }

    // Valida PKCE: SHA256(code_verifier) === code_challenge (S256, base64url)
    const computed = s256ChallengeFromVerifier(body.code_verifier);
    if (computed !== row.codeChallenge) {
      res.status(400).json({
        error: 'invalid_grant',
        detail: 'PKCE inválido — code_verifier não bate com code_challenge.',
      });
      return;
    }

    // Marca como usado (single-use)
    await db
      .update(oauthCodes)
      .set({ usedAt: new Date() })
      .where(eq(oauthCodes.id, row.id));

    // Carrega user
    const [user] = await db.select().from(users).where(eq(users.id, row.userId)).limit(1);
    if (!user) {
      res.status(400).json({ error: 'invalid_grant', detail: 'Usuário não existe mais.' });
      return;
    }

    const accessToken = signAccessToken({ sub: user.id, email: user.email });
    const refreshJti = randomUUID();
    const refreshToken = signRefreshToken({ sub: user.id, jti: refreshJti });

    const includeRefresh = row.scope.split(/\s+/).includes('offline_access');
    const includeIdToken = row.scope.split(/\s+/).includes('openid');

    const payload: Record<string, unknown> = {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 15 * 60,
      scope: row.scope,
    };
    if (includeRefresh) payload.refresh_token = refreshToken;
    if (includeIdToken) {
      // id_token mínimo pra OIDC-ish — reusa o JWT secret. Em prod separar issuer/audience.
      payload.id_token = signAccessToken({ sub: user.id, email: user.email });
    }

    logger.info(
      { clientId: row.clientId, userId: user.id, scope: row.scope },
      'oauth.token.success',
    );
    res.json(payload);
  },
);

// ---------------------------------------------------------------------------
// GET /oauth/userinfo  (OIDC)
// ---------------------------------------------------------------------------
router.get('/userinfo', async (req: Request, res: Response) => {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'invalid_token', detail: 'Bearer token ausente.' });
    return;
  }
  const token = auth.slice('Bearer '.length).trim();

  const { verifyAccessToken } = await import('../lib/jwt.js');
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    res.status(401).json({ error: 'invalid_token', detail: 'Token inválido ou expirado.' });
    return;
  }
  if (!payload?.sub) {
    res.status(401).json({ error: 'invalid_token', detail: 'Token sem sub.' });
    return;
  }

  const [user] = await db.select().from(users).where(eq(users.id, payload.sub)).limit(1);
  if (!user) {
    res.status(401).json({ error: 'invalid_token', detail: 'Usuário não encontrado.' });
    return;
  }

  res.json({
    sub: user.id,
    email: user.email,
    email_verified: true,
    name: user.storeName,
    preferred_username: user.email,
    plan: user.plan,
    credits: user.credits,
  });
});

// ---------------------------------------------------------------------------
// POST /oauth/migrate  — service-to-service: importa user externo (app.voltbr.com)
// ---------------------------------------------------------------------------
const migrateSchema = z.object({
  email: z.string().email(),
  /** Senha em texto plano (será re-hashada com bcrypt cost 12).
   *  Mínimo 6 chars pra compat com regras antigas do app.voltbr.com. */
  password: z.string().min(6),
  storeName: z.string().min(1).default('Loja Volt'),
  /** ID externo opcional pra correlação futura. */
  externalId: z.string().optional(),
});

router.post('/migrate', validateBody(migrateSchema), async (req: Request, res: Response) => {
  const serviceToken = req.headers['x-volt-service-token'];
  if (!env.VOLT_SERVICE_TOKEN || serviceToken !== env.VOLT_SERVICE_TOKEN) {
    res.status(401).json({ error: 'unauthorized', detail: 'Service token ausente ou inválido.' });
    return;
  }

  const body = req.body as z.infer<typeof migrateSchema>;
  const passwordHash = await bcrypt.hash(body.password, 12);

  // Idempotente: se já existe, atualiza senha (re-sync) e retorna user.
  const [existing] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
  if (existing) {
    await db
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, existing.id));
    logger.info({ userId: existing.id, externalId: body.externalId }, 'oauth.migrate.updated');
    res.json({ ok: true, action: 'updated', userId: existing.id });
    return;
  }

  const [created] = await db
    .insert(users)
    .values({
      email: body.email,
      passwordHash,
      storeName: body.storeName,
      credits: env.SIGNUP_FREE_CREDITS,
      plan: 'free',
      preferences: DEFAULT_PREFERENCES,
    })
    .returning({ id: users.id });

  logger.info(
    { userId: created?.id, externalId: body.externalId },
    'oauth.migrate.created',
  );
  res.status(201).json({ ok: true, action: 'created', userId: created?.id });
});

// ---------------------------------------------------------------------------
// POST /oauth/login-bridge  — server-to-server: login direto sem PKCE round-trip
// Pra app.voltbr.com (que tem login UI próprio) validar credenciais contra
// IDP em UMA chamada. Retorna mesmo shape de /oauth/token (access+refresh+id).
// Não exposto pra clientes browser — exige X-Volt-Service-Token.
// ---------------------------------------------------------------------------
const bridgeSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  client_id: z.string().min(1).default('app-voltbr-com'),
  scope: z.string().default('openid profile email offline_access'),
});

router.post(
  '/login-bridge',
  authLimiter,
  validateBody(bridgeSchema),
  async (req: Request, res: Response) => {
    const serviceToken = req.headers['x-volt-service-token'];
    if (!env.VOLT_SERVICE_TOKEN || serviceToken !== env.VOLT_SERVICE_TOKEN) {
      res.status(401).json({ error: 'unauthorized', detail: 'Service token ausente ou inválido.' });
      return;
    }
    const body = req.body as z.infer<typeof bridgeSchema>;

    const client = await getActiveClient(body.client_id);
    if (!client) {
      res.status(400).json({ error: 'invalid_client', detail: 'Cliente OAuth desconhecido.' });
      return;
    }

    const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1);
    if (!user) {
      res.status(401).json({ error: 'invalid_credentials', detail: 'E-mail ou senha inválidos.' });
      return;
    }
    const passOk = await bcrypt.compare(body.password, user.passwordHash);
    if (!passOk) {
      res.status(401).json({ error: 'invalid_credentials', detail: 'E-mail ou senha inválidos.' });
      return;
    }

    const allowed = (client.allowedScopes as string[]) ?? [];
    const grantedScopes = intersectScopes(body.scope, allowed);
    const accessToken = signAccessToken({ sub: user.id, email: user.email });
    const refreshJti = randomUUID();
    const refreshToken = signRefreshToken({ sub: user.id, jti: refreshJti });

    logger.info(
      { clientId: client.clientId, userId: user.id },
      'oauth.login_bridge.success',
    );
    res.json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: 15 * 60,
      scope: grantedScopes.join(' '),
      refresh_token: refreshToken,
      id_token: accessToken,
      user: { sub: user.id, email: user.email, name: user.storeName },
    });
  },
);

export { router as oauthRouter };
