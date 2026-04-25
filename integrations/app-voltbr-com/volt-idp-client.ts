/**
 * Volt IDP Client — server-side helpers pra `app.voltbr.com` autenticar
 * usuários contra o IDP central (api.voltbr.com).
 *
 * Drop-in pra Next.js (App Router ou Pages). Zero deps externos.
 *
 * Como usar (app.voltbr.com):
 *
 * ```ts
 * // app/api/auth/sign-in/route.ts (App Router)
 * import { voltIdp } from '@/lib/volt-idp-client'
 *
 * export async function POST(req: Request) {
 *   const { email, password } = await req.json()
 *   const result = await voltIdp.loginBridge({ email, password })
 *   if (!result.ok) return Response.json({ error: result.error }, { status: 401 })
 *   // Setar cookie de sessão Next.js, etc.
 *   return Response.json({ user: result.user })
 * }
 * ```
 *
 * Pra MIGRAR um usuário existente do app.voltbr.com (que ainda não tem conta no IDP):
 *
 * ```ts
 * // Durante login no app.voltbr.com, ANTES de validar contra DB local:
 * await voltIdp.migrate({ email, password, storeName, externalId: supabaseId })
 * // Idempotente: se já existe, atualiza senha. Se não, cria.
 * // Em seguida loginBridge funcionará com a mesma senha.
 * ```
 *
 * Estratégia recomendada (transparente pro usuário):
 *   1. User submete email+senha no app.voltbr.com como sempre
 *   2. App valida contra DB local (Supabase ou whatever)
 *   3. Se OK, app chama `voltIdp.migrate(...)` em paralelo (fire-and-forget)
 *   4. Subsequent logins: app chama `voltIdp.loginBridge(...)` direto e
 *      desativa o caminho Supabase quando >95% dos users migrarem.
 */

interface VoltIdpConfig {
  /** Base URL do IDP. Default: https://api.voltbr.com */
  baseUrl?: string;
  /** Service token compartilhado. Obrigatório pra migrate/loginBridge. */
  serviceToken: string;
  /** Client id registrado no IDP. Default: 'app-voltbr-com'. */
  clientId?: string;
  /** Timeout em ms pra cada request. Default: 5000. */
  timeoutMs?: number;
}

export interface VoltUser {
  sub: string;
  email: string;
  name: string;
}

export interface LoginBridgeOk {
  ok: true;
  user: VoltUser;
  accessToken: string;
  refreshToken: string;
  idToken: string;
  expiresIn: number;
  scope: string;
}
export interface LoginBridgeErr {
  ok: false;
  error: 'invalid_credentials' | 'invalid_client' | 'unauthorized' | 'network_error' | 'unknown';
  detail?: string;
  status?: number;
}
export type LoginBridgeResult = LoginBridgeOk | LoginBridgeErr;

export interface MigrateOk {
  ok: true;
  action: 'created' | 'updated';
  userId: string;
}
export interface MigrateErr {
  ok: false;
  error: 'unauthorized' | 'validation_error' | 'network_error' | 'unknown';
  detail?: string;
  status?: number;
}
export type MigrateResult = MigrateOk | MigrateErr;

export interface UserInfo {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  preferred_username: string;
  plan: 'free' | 'starter' | 'pro' | 'scale' | 'enterprise';
  credits: number;
}

export class VoltIdpClient {
  private readonly baseUrl: string;
  private readonly serviceToken: string;
  private readonly clientId: string;
  private readonly timeoutMs: number;

  constructor(config: VoltIdpConfig) {
    this.baseUrl = (config.baseUrl ?? 'https://api.voltbr.com').replace(/\/$/, '');
    this.serviceToken = config.serviceToken;
    this.clientId = config.clientId ?? 'app-voltbr-com';
    this.timeoutMs = config.timeoutMs ?? 5_000;
  }

  /**
   * Login direto contra IDP (server-to-server). Use no handler de login do app.
   * Não use isso no browser — service token nunca pode vazar pro client.
   */
  async loginBridge(opts: {
    email: string;
    password: string;
    scope?: string;
  }): Promise<LoginBridgeResult> {
    try {
      const res = await this.fetch('/oauth/login-bridge', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          email: opts.email,
          password: opts.password,
          client_id: this.clientId,
          scope: opts.scope ?? 'openid profile email offline_access',
        }),
      });
      const data = await this.parseJson(res);
      if (!res.ok) {
        return {
          ok: false,
          error: this.normalizeError(data?.error),
          detail: data?.detail,
          status: res.status,
        };
      }
      return {
        ok: true,
        user: data.user,
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        idToken: data.id_token,
        expiresIn: data.expires_in,
        scope: data.scope,
      };
    } catch (err) {
      return { ok: false, error: 'network_error', detail: err instanceof Error ? err.message : '' };
    }
  }

  /**
   * Importa um user existente da DB do app.voltbr.com pra DB do IDP.
   * Idempotente: se email já existe, atualiza password (re-sync).
   *
   * Use isso DURANTE o login no app:
   *   1. Valide a senha contra Supabase/whatever local
   *   2. Se OK, chame `migrate` com a mesma senha em texto puro
   *   3. IDP re-hasha com bcrypt cost 12 e armazena
   *   4. Próximo login no IDP funciona com mesma senha
   */
  async migrate(opts: {
    email: string;
    password: string;
    storeName?: string;
    externalId?: string;
  }): Promise<MigrateResult> {
    try {
      const res = await this.fetch('/oauth/migrate', {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          email: opts.email,
          password: opts.password,
          storeName: opts.storeName ?? 'Loja Volt',
          externalId: opts.externalId,
        }),
      });
      const data = await this.parseJson(res);
      if (!res.ok) {
        return {
          ok: false,
          error: this.normalizeError(data?.error, 'unknown'),
          detail: data?.detail,
          status: res.status,
        };
      }
      return { ok: true, action: data.action, userId: data.userId };
    } catch (err) {
      return { ok: false, error: 'network_error', detail: err instanceof Error ? err.message : '' };
    }
  }

  /**
   * Valida um access_token e retorna perfil OIDC userinfo.
   * Use pra middleware Next.js que verifica sessão.
   */
  async userinfo(accessToken: string): Promise<UserInfo | null> {
    try {
      const res = await this.fetch('/oauth/userinfo', {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) return null;
      return (await res.json()) as UserInfo;
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // privates
  // -------------------------------------------------------------------------
  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Volt-Service-Token': this.serviceToken,
    };
  }

  private async fetch(path: string, init: RequestInit): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      return await fetch(`${this.baseUrl}${path}`, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(t);
    }
  }

  private async parseJson(res: Response): Promise<any> {
    try {
      return await res.json();
    } catch {
      return null;
    }
  }

  private normalizeError<T extends string>(code: unknown, fallback: T = 'unknown' as T): T {
    if (typeof code === 'string' && code.length > 0) return code as unknown as T;
    return fallback;
  }
}

/** Singleton instance — precisa env `VOLT_IDP_SERVICE_TOKEN` no app.voltbr.com. */
export const voltIdp = new VoltIdpClient({
  serviceToken: process.env.VOLT_IDP_SERVICE_TOKEN ?? '',
});
