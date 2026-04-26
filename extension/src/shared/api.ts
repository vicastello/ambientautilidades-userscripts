/**
 * Volt — API client.
 * Contract: docs/API.md
 *
 * Base URL resolution order:
 *   1. chrome.storage.local.voltApiBaseUrl (user override)
 *   2. import.meta.env.VITE_VOLT_API_BASE_URL (build-time)
 *   3. 'http://localhost:8787' (last resort in dev)
 */

import {
  clearToken,
  getRefreshToken,
  getToken,
  setAuthTokens,
} from './auth';
import { storage } from './storage';
import type {
  AuthResponse,
  Banner,
  ByokKeyInfo,
  ByokProvider,
  ChatRequest,
  ChatResponse,
  CheckoutSession,
  Conversation,
  FeedbackAction,
  PlanInfo,
  Plan,
  PortalSession,
  Preferences,
  RefreshResponse,
  SuggestionFeedbackBody,
  TermsDoc,
  User,
} from './types';

const ENV_BASE_URL =
  (import.meta.env.VITE_VOLT_API_BASE_URL as string | undefined) ??
  'http://localhost:8787';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly detail?: unknown;
  public readonly fields?: Record<string, string>;

  constructor(opts: {
    status: number;
    code: string;
    message: string;
    detail?: unknown;
    fields?: Record<string, string>;
  }) {
    super(opts.message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.detail = opts.detail;
    this.fields = opts.fields;
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = 'Sessão expirada. Faça login novamente.') {
    super({ status: 401, code: 'unauthorized', message });
    this.name = 'UnauthorizedError';
  }
}

export class NetworkError extends Error {
  constructor(message = 'Falha de rede ao contactar o servidor Volt.') {
    super(message);
    this.name = 'NetworkError';
  }
}

function networkErrorFrom(err: unknown): NetworkError {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return new NetworkError('Tempo limite ao contactar a Volt. Tente gerar novamente.');
  }
  return new NetworkError(
    err instanceof Error ? err.message : 'Falha de rede desconhecida.',
  );
}

async function resolveBaseUrl(): Promise<string> {
  // Storage override wins (set via options page later)
  try {
    const override = await storage.get('voltApiBaseUrl');
    if (override && typeof override === 'string' && override.length > 0) {
      return stripTrailingSlash(override);
    }
  } catch {
    // storage unavailable (e.g. early boot) — fall through
  }
  return stripTrailingSlash(ENV_BASE_URL);
}

function stripTrailingSlash(u: string): string {
  return u.endsWith('/') ? u.slice(0, -1) : u;
}

type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

interface RequestOpts {
  method?: HttpMethod;
  body?: unknown;
  auth?: boolean; // default true
  signal?: AbortSignal;
}

const CHAT_SUGGEST_TIMEOUT_MS = 25_000;

async function withAbortTimeout<T>(
  ms: number,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Mutex pra dedupe refresh concorrente: se 3 chamadas falharem com 401
 * ao mesmo tempo, só a primeira faz refresh; as outras esperam a mesma promise.
 */
let inflightRefresh: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    const refreshToken = await getRefreshToken();
    if (!refreshToken) return null;
    const base = await resolveBaseUrl();
    try {
      const res = await fetch(`${base}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ refreshToken }),
        credentials: 'omit',
      });
      if (!res.ok) return null;
      const data = (await res.json()) as Partial<RefreshResponse> | null;
      if (!data?.token || !data?.refreshToken) return null;
      await setAuthTokens({ token: data.token, refreshToken: data.refreshToken });
      return data.token;
    } catch {
      return null;
    } finally {
      // Liberar o lock no próximo tick pra evitar race
      queueMicrotask(() => {
        inflightRefresh = null;
      });
    }
  })();

  return inflightRefresh;
}

async function rawRequest(
  base: string,
  path: string,
  method: HttpMethod,
  body: unknown,
  authToken: string | null,
  signal?: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
  return fetch(`${base}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
    credentials: 'omit',
  });
}

async function request<T>(path: string, opts: RequestOpts = {}): Promise<T> {
  const method = opts.method ?? 'GET';
  const auth = opts.auth ?? true;
  const base = await resolveBaseUrl();

  const initialToken = auth ? await getToken() : null;

  let res: Response;
  try {
    res = await rawRequest(base, path, method, opts.body, initialToken, opts.signal);
  } catch (err) {
    throw networkErrorFrom(err);
  }

  // Try refresh-once on 401 for authenticated requests.
  // Don't recurse on /auth/* itself to avoid infinite loops.
  if (
    res.status === 401 &&
    auth &&
    initialToken &&
    !path.startsWith('/auth/')
  ) {
    const newToken = await refreshAccessToken();
    if (newToken) {
      try {
        res = await rawRequest(base, path, method, opts.body, newToken, opts.signal);
      } catch (err) {
        throw networkErrorFrom(err);
      }
    } else {
      // Refresh failed — clear and force login.
      await clearToken();
      throw new UnauthorizedError();
    }
  }

  // 204 No Content
  if (res.status === 204) return undefined as T;

  const text = await res.text();
  const data = text ? safeJsonParse(text) : undefined;

  if (!res.ok) {
    if (res.status === 401) {
      await clearToken();
      throw new UnauthorizedError(
        readErrorMessage(data) ?? 'Sessão expirada. Faça login novamente.'
      );
    }
    const code =
      (isObject(data) && typeof data.error === 'string' && data.error) ||
      'http_error';
    const message =
      readErrorMessage(data) ??
      `Erro ${res.status} ao chamar ${method} ${path}`;
    throw new ApiError({
      status: res.status,
      code,
      message,
      detail: isObject(data) ? data.detail : undefined,
      fields:
        isObject(data) && isObject(data.fields)
          ? (data.fields as Record<string, string>)
          : undefined,
    });
  }

  return data as T;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function readErrorMessage(data: unknown): string | undefined {
  if (!isObject(data)) return undefined;
  if (typeof data.message === 'string') return data.message;
  if (typeof data.detail === 'string') return data.detail;
  if (typeof data.error === 'string') return errorCodeToPt(data.error);
  return undefined;
}

function errorCodeToPt(code: string): string {
  switch (code) {
    case 'invalid_credentials':
      return 'E-mail ou senha inválidos.';
    case 'email_already_exists':
      return 'Este e-mail já está cadastrado.';
    case 'validation_error':
      return 'Dados inválidos. Revise o formulário.';
    case 'insufficient_credits':
      return 'Créditos insuficientes. Ative o modo BYOK ou faça upgrade.';
    case 'model_not_allowed_for_plan':
      return 'Esse modelo não está disponível no seu plano. Faça upgrade ou troque o modelo.';
    case 'provider_error':
      return 'Erro do provedor de IA. Tente novamente.';
    case 'unauthorized':
      return 'Sessão expirada. Faça login novamente.';
    default:
      return code;
  }
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

export const api = {
  // Auth
  signup(email: string, password: string, storeName: string) {
    return request<AuthResponse>('/auth/signup', {
      method: 'POST',
      body: { email, password, storeName },
      auth: false,
    });
  },

  login(email: string, password: string) {
    return request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: { email, password },
      auth: false,
    });
  },

  /**
   * Server-side logout: revoga o refresh token na DB do backend.
   * Best-effort — se falhar, o cliente ainda limpa o storage local.
   */
  async logout(refreshToken: string): Promise<void> {
    try {
      await request<{ ok: true }>('/auth/logout', {
        method: 'POST',
        body: { refreshToken },
        auth: false,
      });
    } catch {
      /* swallow — local state will still be cleared */
    }
  },

  // Me / preferences / BYOK
  getMe() {
    return request<User>('/me');
  },

  patchMe(partial: Partial<Pick<User, 'storeName'>> & { preferences?: Partial<Preferences> }) {
    return request<User>('/me', { method: 'PATCH', body: partial });
  },

  putByokKey(provider: NonNullable<ByokProvider>, apiKey: string) {
    return request<ByokKeyInfo>('/me/byok-key', {
      method: 'PUT',
      body: { provider, apiKey },
    });
  },

  deleteByokKey() {
    return request<{ ok: true }>('/me/byok-key', { method: 'DELETE' });
  },

  // Chat
  chatComplete(req: ChatRequest) {
    return request<ChatResponse>('/chat/completions', {
      method: 'POST',
      body: req,
    });
  },

  /**
   * Fast batch-suggestions endpoint. Same request shape as chatComplete but
   * the backend skips DB history loads, defers credit debit, and forces
   * OpenAI into JSON mode + bounded low-reasoning output. ~1-2s warm vs
   * ~3-5s for chatComplete.
   *
   * Falls back to /chat/completions on 404 so the extension still works
   * against older backend deploys.
   */
  async chatSuggest(req: ChatRequest): Promise<ChatResponse> {
    try {
      return await withAbortTimeout(CHAT_SUGGEST_TIMEOUT_MS, (signal) =>
        request<ChatResponse>('/chat/suggest', {
          method: 'POST',
          body: req,
          signal,
        }),
      );
    } catch (err) {
      // Backend doesn't have the new endpoint yet — fall back transparently.
      if (err instanceof ApiError && err.status === 404) {
        return await request<ChatResponse>('/chat/completions', {
          method: 'POST',
          body: req,
        });
      }
      throw err;
    }
  },

  getConversation(buyerId: string) {
    return request<Conversation>(
      `/conversations/${encodeURIComponent(buyerId)}`
    );
  },

  postFeedback(
    buyerId: string,
    body: { messageId: string; action: FeedbackAction; finalText?: string | null }
  ) {
    return request<{ ok: true }>(
      `/conversations/${encodeURIComponent(buyerId)}/feedback`,
      { method: 'POST', body }
    );
  },

  postSuggestionFeedback(buyerId: string, body: SuggestionFeedbackBody) {
    return request<{ ok: true }>(
      `/conversations/${encodeURIComponent(buyerId)}/suggestion-feedback`,
      { method: 'POST', body },
    );
  },

  // Banner
  getBanner() {
    return request<Banner | null>('/banner/current');
  },

  // Plans (catálogo público)
  getPlans() {
    return request<{ plans: PlanInfo[] }>('/plans', { auth: false });
  },

  // Legal
  getTerms() {
    return request<TermsDoc>('/legal/terms', { auth: false });
  },

  acceptTerms(version: string) {
    return request<{ ok: true; termsAcceptedAt: string }>('/legal/accept', {
      method: 'POST',
      body: { termsVersion: version },
    });
  },

  // Billing
  /**
   * Cria uma Stripe Checkout Session pra o plano escolhido.
   * Cliente abre `url` em nova aba; Stripe processa pagamento;
   * webhook atualiza user.plan + créditos no backend.
   */
  createCheckoutSession(plan: Plan) {
    return request<CheckoutSession>('/billing/checkout-session', {
      method: 'POST',
      body: { plan },
    });
  },

  /**
   * Cria uma Customer Portal Session pra gerir cartão / cancelar / baixar invoices.
   * 400 se o usuário ainda não tem stripe_customer_id (precisa assinar antes).
   */
  createPortalSession() {
    return request<PortalSession>('/billing/portal-session', {
      method: 'POST',
    });
  },
};
