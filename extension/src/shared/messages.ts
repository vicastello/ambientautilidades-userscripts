/**
 * Volt — runtime message contract between content script and service worker.
 *
 * Conventions:
 *  - every request message has a `type` discriminator
 *  - every response is either { ok: true, data: T } or { ok: false, error: { code, message } }
 *  - use `sendMessage<Req>(msg)` to call and get a typed response
 */

import type {
  Banner,
  ByokKeyInfo,
  ByokProvider,
  ChatRequest,
  ChatResponse,
  Conversation,
  FeedbackAction,
  Preferences,
  SuggestionFeedbackBody,
  TermsDoc,
  User,
} from './types';

export type VoltRequest =
  | { type: 'chat:complete'; payload: ChatRequest }
  | { type: 'chat:suggest'; payload: ChatRequest }
  | { type: 'conversation:get'; payload: { buyerId: string } }
  | {
      type: 'conversation:feedback';
      payload: {
        buyerId: string;
        messageId: string;
        action: FeedbackAction;
        finalText?: string | null;
      };
    }
  | {
      type: 'conversation:suggestionFeedback';
      payload: { buyerId: string } & SuggestionFeedbackBody;
    }
  | { type: 'auth:getUser' }
  | { type: 'auth:refresh' }
  | { type: 'auth:logout' }
  | {
      type: 'me:patch';
      payload: { storeName?: string; preferences?: Partial<Preferences> };
    }
  | { type: 'me:putByokKey'; payload: { provider: NonNullable<ByokProvider>; apiKey: string } }
  | { type: 'me:deleteByokKey' }
  | { type: 'banner:get' }
  | { type: 'terms:get' }
  | { type: 'terms:accept'; payload: { version: string } }
  | { type: 'ui:openPopup'; payload?: { view?: 'plans' | 'dashboard' } }
  | { type: 'ui:reloadShopeeTabs' }
  | { type: 'ping' };

export type VoltResponseFor<R extends VoltRequest> =
  R extends { type: 'chat:complete' } ? ChatResponse :
  R extends { type: 'chat:suggest' } ? ChatResponse :
  R extends { type: 'conversation:get' } ? Conversation :
  R extends { type: 'conversation:feedback' } ? { ok: true } :
  R extends { type: 'conversation:suggestionFeedback' } ? { ok: true } :
  R extends { type: 'auth:getUser' } ? { user: User | null; authenticated: boolean } :
  R extends { type: 'auth:refresh' } ? { user: User | null } :
  R extends { type: 'auth:logout' } ? { ok: true } :
  R extends { type: 'me:patch' } ? User :
  R extends { type: 'me:putByokKey' } ? ByokKeyInfo :
  R extends { type: 'me:deleteByokKey' } ? { ok: true } :
  R extends { type: 'banner:get' } ? Banner | null :
  R extends { type: 'terms:get' } ? TermsDoc :
  R extends { type: 'terms:accept' } ? { ok: true; termsAcceptedAt: string } :
  R extends { type: 'ui:openPopup' } ? { ok: true; method: 'popup' | 'tab' } :
  R extends { type: 'ui:reloadShopeeTabs' } ? { ok: true; count: number } :
  R extends { type: 'ping' } ? { pong: true; ts: number } :
  never;

export interface VoltErrorEnvelope {
  ok: false;
  error: { code: string; message: string; status?: number };
}

export interface VoltOkEnvelope<T> {
  ok: true;
  data: T;
}

export type VoltEnvelope<T> = VoltOkEnvelope<T> | VoltErrorEnvelope;

const MESSAGE_TIMEOUT_MS = 30_000;

/**
 * Send a typed message to the service worker and await the response.
 * Throws if the background replied with an error envelope.
 */
export async function sendMessage<R extends VoltRequest>(
  req: R
): Promise<VoltResponseFor<R>> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      const err = new Error('Tempo limite ao falar com a Volt. Tente gerar novamente.');
      (err as Error & { code?: string }).code = 'timeout';
      reject(err);
    }, MESSAGE_TIMEOUT_MS);
  });

  const envelope = (await Promise.race([
    chrome.runtime.sendMessage(req),
    timeout,
  ]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId);
  })) as VoltEnvelope<VoltResponseFor<R>> | undefined;

  if (!envelope) {
    throw new Error('Background não respondeu.');
  }
  if (envelope.ok === false) {
    const err = new Error(envelope.error.message);
    (err as Error & { code?: string; status?: number }).code =
      envelope.error.code;
    (err as Error & { code?: string; status?: number }).status =
      envelope.error.status;
    throw err;
  }
  return envelope.data;
}
