/**
 * Volt — Service Worker (MV3 background).
 *
 * Responsibilities:
 *  - Opens options page on first install.
 *  - Relays typed messages from content script to the backend API.
 *  - Centralizes auth state (content script never touches the token).
 *
 * All HTTP/auth logic lives in src/shared/api.ts — this module only routes.
 */

import { api, ApiError, NetworkError, UnauthorizedError } from '@/shared/api';
import {
  clearToken,
  getCachedUser,
  getRefreshToken,
  isAuthenticated,
  setCachedUser,
} from '@/shared/auth';
import { storage } from '@/shared/storage';
import type {
  VoltEnvelope,
  VoltRequest,
  VoltResponseFor,
} from '@/shared/messages';

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    // First install — open options page so the user configures the store.
    chrome.runtime.openOptionsPage().catch(() => {
      /* options page may be disabled in tests */
    });
    return;
  }
  if (details.reason === 'update') {
    void reloadShopeeTabs();
  }
});

async function reloadShopeeTabs(): Promise<{ ok: true; count: number }> {
  try {
    const tabs = await chrome.tabs.query({
      url: ['https://seller.shopee.com.br/*', 'https://*.shopee.com.br/*'],
    });
    await Promise.all(
      tabs.map((tab) =>
        typeof tab.id === 'number'
          ? chrome.tabs.reload(tab.id).catch(() => undefined)
          : Promise.resolve(),
      ),
    );
    return { ok: true, count: tabs.length };
  } catch {
    return { ok: true, count: 0 };
  }
}

/**
 * Serialize unknown errors into the standard envelope format.
 */
function errorEnvelope(err: unknown): VoltEnvelope<never> {
  if (err instanceof UnauthorizedError) {
    return {
      ok: false,
      error: { code: 'unauthorized', message: err.message, status: 401 },
    };
  }
  if (err instanceof ApiError) {
    return {
      ok: false,
      error: { code: err.code, message: err.message, status: err.status },
    };
  }
  if (err instanceof NetworkError) {
    return {
      ok: false,
      error: { code: 'network_error', message: err.message },
    };
  }
  return {
    ok: false,
    error: {
      code: 'unknown_error',
      message: err instanceof Error ? err.message : 'Erro desconhecido.',
    },
  };
}

async function handle<R extends VoltRequest>(req: R): Promise<VoltResponseFor<R>> {
  switch (req.type) {
    case 'ping':
      return { pong: true, ts: Date.now() } as VoltResponseFor<R>;

    case 'auth:getUser': {
      const authenticated = await isAuthenticated();
      if (!authenticated) {
        return { user: null, authenticated: false } as VoltResponseFor<R>;
      }
      let user = await getCachedUser();
      // Best-effort fresh fetch; fall back to cache if offline.
      try {
        user = await api.getMe();
        await setCachedUser(user);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          return { user: null, authenticated: false } as VoltResponseFor<R>;
        }
        // network error — keep cached user if any
      }
      return { user, authenticated: Boolean(user) } as VoltResponseFor<R>;
    }

    case 'auth:refresh': {
      const user = await api.getMe();
      await setCachedUser(user);
      return { user } as VoltResponseFor<R>;
    }

    case 'auth:logout': {
      // Tenta revogar o refresh token no backend antes de limpar localmente.
      const refreshToken = await getRefreshToken();
      if (refreshToken) {
        await api.logout(refreshToken);
      }
      await clearToken();
      return { ok: true } as VoltResponseFor<R>;
    }

    case 'chat:complete': {
      const res = await api.chatComplete(req.payload);
      return res as VoltResponseFor<R>;
    }

    case 'chat:suggest': {
      const res = await api.chatSuggest(req.payload);
      return res as VoltResponseFor<R>;
    }

    case 'conversation:get': {
      const conv = await api.getConversation(req.payload.buyerId);
      return conv as VoltResponseFor<R>;
    }

    case 'conversation:feedback': {
      const { buyerId, messageId, action, finalText } = req.payload;
      await api.postFeedback(buyerId, { messageId, action, finalText });
      return { ok: true } as VoltResponseFor<R>;
    }

    case 'conversation:suggestionFeedback': {
      const { buyerId, ...body } = req.payload;
      await api.postSuggestionFeedback(buyerId, body);
      return { ok: true } as VoltResponseFor<R>;
    }

    case 'banner:get': {
      const banner = await api.getBanner();
      return banner as VoltResponseFor<R>;
    }

    case 'me:patch': {
      const user = await api.patchMe(req.payload);
      await setCachedUser(user);
      return user as VoltResponseFor<R>;
    }

    case 'me:putByokKey': {
      const info = await api.putByokKey(req.payload.provider, req.payload.apiKey);
      return info as VoltResponseFor<R>;
    }

    case 'me:deleteByokKey': {
      const r = await api.deleteByokKey();
      return r as VoltResponseFor<R>;
    }

    case 'terms:get': {
      const terms = await api.getTerms();
      return terms as VoltResponseFor<R>;
    }

    case 'terms:accept': {
      const r = await api.acceptTerms(req.payload.version);
      // refresh user to get termsAcceptedAt
      try {
        const user = await api.getMe();
        await setCachedUser(user);
      } catch {
        /* non-fatal */
      }
      return r as VoltResponseFor<R>;
    }

    case 'ui:openPopup': {
      const view = req.payload?.view ?? 'dashboard';
      // Persist hint so the popup boots into the right view.
      try {
        const ui = (await storage.get('voltUIState')) ?? { collapsed: false, position: null };
        await storage.set('voltUIState', { ...ui, popupInitialView: view });
      } catch {
        /* non-fatal */
      }
      // Try the privileged API first; fall back to opening the popup as a tab.
      const action = chrome.action as typeof chrome.action & {
        openPopup?: () => Promise<void>;
      };
      if (typeof action?.openPopup === 'function') {
        try {
          await action.openPopup();
          return { ok: true, method: 'popup' } as VoltResponseFor<R>;
        } catch {
          /* fall through */
        }
      }
      try {
        const url = chrome.runtime.getURL('src/popup/index.html');
        await chrome.tabs.create({ url, active: true });
      } catch {
        /* last resort: nothing */
      }
      return { ok: true, method: 'tab' } as VoltResponseFor<R>;
    }

    case 'ui:reloadShopeeTabs': {
      return (await reloadShopeeTabs()) as VoltResponseFor<R>;
    }
  }
  // Exhaustiveness check
  const never: never = req;
  throw new Error(`Mensagem desconhecida: ${JSON.stringify(never)}`);
}

chrome.runtime.onMessage.addListener((rawMsg, _sender, sendResponse) => {
  // Validate shape (we can't trust the sender).
  const msg = rawMsg as VoltRequest | undefined;
  if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') {
    sendResponse({
      ok: false,
      error: { code: 'bad_request', message: 'Mensagem malformada.' },
    } satisfies VoltEnvelope<never>);
    return false;
  }

  (async () => {
    try {
      const data = await handle(msg);
      const ok: VoltEnvelope<typeof data> = { ok: true, data };
      sendResponse(ok);
    } catch (err) {
      sendResponse(errorEnvelope(err));
    }
  })();

  // Keep the message channel open for async sendResponse.
  return true;
});

// Helpful console breadcrumb in dev.
console.log('[Volt] service worker online');
