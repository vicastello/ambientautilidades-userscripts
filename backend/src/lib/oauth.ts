/**
 * Volt — OAuth 2.0 PKCE helpers (RFC 7636).
 *
 * Implementação minimalista pra ser IDP de 1ª parte: extension, app.voltbr.com,
 * outros futuros apps Volt. Suporta apenas PKCE S256 (sem code_challenge=plain
 * — sempre seguro). Sem implicit flow. Sem client secret pra public clients.
 */

import { createHash, randomBytes } from 'node:crypto';

/** SHA-256(input) → hex. Usado pra armazenar code_hash sem expor o code real. */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * SHA-256(code_verifier) → base64url. Comparar com `code_challenge` enviado em /authorize.
 * RFC 7636 §4.2.
 */
export function s256ChallengeFromVerifier(verifier: string): string {
  return createHash('sha256')
    .update(verifier)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/** Gera authorization code random (32 bytes base64url). */
export function generateAuthorizationCode(): string {
  return randomBytes(32).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Verifica se redirect_uri bate com algum dos URIs registrados.
 * Match exato (RFC 6749 §3.1.2.4) — nada de wildcard parcial.
 * Exceção: padrão `chrome-extension://*` (qualquer extension id) pra dev/staging.
 */
export function redirectUriMatches(uri: string, registered: string[]): boolean {
  if (registered.includes(uri)) return true;
  for (const pattern of registered) {
    if (!pattern.includes('*')) continue;
    // Escape TUDO que é especial em regex (incluindo `*`), depois trocar `\*` → `.*`.
    const escaped = pattern
      .replace(/[-/\\^$+?.()|[\]{}*]/g, '\\$&')
      .replace(/\\\*/g, '.*');
    if (new RegExp(`^${escaped}$`).test(uri)) return true;
  }
  return false;
}

/** Valida `code_challenge_method` — só aceitamos S256. */
export function isValidChallengeMethod(method: unknown): method is 'S256' {
  return method === 'S256';
}

/** Valida formato `code_challenge` (43-128 chars base64url, RFC 7636 §4.2). */
export function isValidCodeChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9\-_]{43,128}$/.test(challenge);
}

/** Valida formato `code_verifier` (43-128 chars unreserved, RFC 7636 §4.1). */
export function isValidCodeVerifier(verifier: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier);
}

export const AUTHORIZATION_CODE_TTL_MS = 60 * 1000; // 60s — RFC recomenda max ~10min, mas curto é mais seguro
