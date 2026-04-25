/**
 * Volt — Floating panel shell.
 *
 * Responsibilities:
 *  - Compose the auth/terms/generate/response screens from a single state
 *    tree (panelStore).
 *  - Observe Shopee DOM/URL changes and keep the store's buyer fresh.
 *  - Handle dragging the header, collapse/expand, Escape to collapse, and
 *    persisting position/collapsed state to chrome.storage.local.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ChatResponse, Plan, User } from '@/shared/types';
import { sendMessage } from '@/shared/messages';
import { storage } from '@/shared/storage';

import { panelStore } from './state/panelStore';
import {
  getSnapshot,
  watchChatChanges,
  type ChatSnapshot,
} from './dom/shopee';
import { AuthGate } from './screens/AuthGate';
import { TermsGate } from './screens/TermsGate';
import { GenerateView } from './screens/GenerateView';
import { ResponseView } from './screens/ResponseView';
import { VoltBanner } from '@/shared/components/VoltBanner';
import { Bolt, Minus, X } from './components/Icons';

// ---------------------------------------------------------------------------
// Layout constants

const PANEL_W = 420;
const PANEL_H = 560;

const PLAN_LABELS: Record<Plan, string> = {
  free: 'Free',
  starter: 'Starter',
  pro: 'Pro',
  scale: 'Scale',
  enterprise: 'Enterprise',
};

function planLabel(p: Plan | undefined | null): string {
  if (!p) return 'Free';
  return PLAN_LABELS[p] ?? 'Free';
}

/**
 * Label do badge de modelo no header. Em modo Volt-managed mostramos
 * "Volt AI" (esconde detalhe técnico do modelo). Em BYOK mostramos o
 * model id que o user explicitamente cadastrou (transparência: a chave
 * é dele, ele sabe o que está rodando).
 */
function planDefaultModel(user: User): string {
  const prefs = user.preferences;
  if (prefs?.provider === 'byok' && prefs.byokModel) {
    return prefs.byokModel;
  }
  return 'Volt AI';
}
const AVATAR_SIZE = 48;
const MARGIN = 16;

function defaultPosition(): { x: number; y: number } {
  // Bottom-right by default.
  return {
    x: Math.max(MARGIN, window.innerWidth - PANEL_W - MARGIN),
    y: Math.max(MARGIN, window.innerHeight - PANEL_H - MARGIN),
  };
}

function clampToViewport(
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number } {
  const maxX = Math.max(0, window.innerWidth - w - 4);
  const maxY = Math.max(0, window.innerHeight - h - 4);
  return {
    x: Math.min(Math.max(0, x), maxX),
    y: Math.min(Math.max(0, y), maxY),
  };
}

// ---------------------------------------------------------------------------
// Helpers

function buildChatMessages(customInstruction: string) {
  const trimmed = customInstruction.trim();
  if (trimmed) {
    return [{ role: 'user' as const, content: trimmed }];
  }
  return [{ role: 'user' as const, content: '(gerar resposta ao cliente)' }];
}

// ---------------------------------------------------------------------------
// Component

export function Panel() {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getState);
  const [position, setPosition] = useState<{ x: number; y: number }>(() => defaultPosition());
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [dragging, setDragging] = useState(false);

  // ------------------------------ Persisted UI -------------------------------

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await storage.get('voltUIState');
      if (cancelled || !saved) return;
      if (saved.panelPosition) {
        const { x, y } = clampToViewport(
          saved.panelPosition.x,
          saved.panelPosition.y,
          PANEL_W,
          PANEL_H,
        );
        setPosition({ x, y });
      }
      if (typeof saved.panelCollapsed === 'boolean') {
        setCollapsed(saved.panelCollapsed);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persistUi = useCallback(
    async (partial: Partial<{ panelPosition: { x: number; y: number }; panelCollapsed: boolean }>) => {
      const prev = (await storage.get('voltUIState')) ?? {};
      await storage.set('voltUIState', { ...prev, ...partial });
    },
    [],
  );

  // ------------------------------ Auth gating --------------------------------

  const refreshAuth = useCallback(async () => {
    try {
      const { user, authenticated } = await sendMessage({ type: 'auth:getUser' });
      panelStore.patch({
        user: authenticated ? (user as User) : null,
        authChecked: true,
      });
    } catch {
      panelStore.patch({ user: null, authChecked: true });
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
    // Poll every 5s + on focus so post-login the panel unlocks quickly.
    const id = window.setInterval(() => void refreshAuth(), 5000);
    const onFocus = () => void refreshAuth();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshAuth]);

  // ------------------------------ Shopee observers ---------------------------

  useEffect(() => {
    const apply = (snap: ChatSnapshot) => {
      panelStore.setBuyer({
        buyerId: snap.buyerId,
        buyerName: snap.buyerName,
        scraped: snap.messages,
        product: snap.product,
      });
    };
    const unsub = watchChatChanges(apply);
    // Also re-read when window regains focus — catches tab-swap cases.
    const onFocus = () => apply(getSnapshot());
    window.addEventListener('focus', onFocus);
    return () => {
      unsub();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // ------------------------------ Keyboard (Esc) -----------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !collapsed) {
        setCollapsed(true);
        void persistUi({ panelCollapsed: true });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [collapsed, persistUi]);

  // ------------------------------ Dragging -----------------------------------

  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const onHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: position.x,
      origY: position.y,
    };
    setDragging(true);
  };

  const onHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const nx = d.origX + (e.clientX - d.startX);
    const ny = d.origY + (e.clientY - d.startY);
    const w = collapsed ? AVATAR_SIZE : PANEL_W;
    const h = collapsed ? AVATAR_SIZE : PANEL_H;
    setPosition(clampToViewport(nx, ny, w, h));
  };

  const onHeaderPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
    dragRef.current = null;
    setDragging(false);
    const w = collapsed ? AVATAR_SIZE : PANEL_W;
    const h = collapsed ? AVATAR_SIZE : PANEL_H;
    const clamped = clampToViewport(position.x, position.y, w, h);
    void persistUi({ panelPosition: clamped });
  };

  // Keep panel on screen on window resize.
  useEffect(() => {
    const onResize = () => {
      const w = collapsed ? AVATAR_SIZE : PANEL_W;
      const h = collapsed ? AVATAR_SIZE : PANEL_H;
      setPosition((p) => clampToViewport(p.x, p.y, w, h));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [collapsed]);

  // ------------------------------ Generation ---------------------------------

  async function handleGenerate() {
    if (!state.buyerId) {
      panelStore.patch({
        error: 'Abra uma conversa no Shopee antes de gerar.',
        errorCode: 'no_buyer',
      });
      return;
    }
    panelStore.patch({
      generating: true,
      error: null,
      errorCode: null,
      feedbackSent: false,
    });
    try {
      const res = (await sendMessage({
        type: 'chat:complete',
        payload: {
          buyerId: state.buyerId,
          messages: buildChatMessages(state.customInstruction),
          tone: state.tone,
          length: state.length,
          fidelity: state.fidelity,
        },
      })) as ChatResponse;
      panelStore.patch({
        lastResponse: res,
        responseDraft: res.content,
        generating: false,
      });
      // Best-effort sync: update cached user credits so the popup dashboard
      // reflects the new count next time it opens.
      if (state.user) {
        panelStore.set('user', {
          ...state.user,
          credits: res.creditsRemaining,
        });
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Falha ao gerar resposta.';
      const code =
        (err as Error & { code?: string }).code ?? null;
      panelStore.patch({ generating: false, error: message, errorCode: code });
    }
  }

  function handleDiscard() {
    panelStore.patch({
      lastResponse: null,
      responseDraft: '',
      error: null,
      errorCode: null,
      feedbackSent: false,
    });
  }

  // ------------------------------ Render -------------------------------------

  const toggleCollapse = () => {
    const next = !collapsed;
    setCollapsed(next);
    void persistUi({ panelCollapsed: next });
  };

  if (collapsed) {
    return (
      <div
        className="volt-root"
        style={{ left: position.x, top: position.y }}
      >
        <button
          type="button"
          className="volt-avatar"
          onClick={toggleCollapse}
          aria-label="Abrir Volt"
          title="Abrir Volt"
        >
          <Bolt size={22} />
        </button>
      </div>
    );
  }

  const blockedByAuth = state.authChecked && !state.user;
  const blockedByTerms =
    state.user && !state.user.termsAcceptedAt ? true : false;
  const showResponse = Boolean(state.lastResponse);

  return (
    <div
      className="volt-root"
      style={{ left: position.x, top: position.y }}
    >
      <div className="volt-panel" role="dialog" aria-label="Volt — assistente Shopee">
        <div
          className="volt-header"
          data-dragging={dragging ? 'true' : 'false'}
          onPointerDown={onHeaderPointerDown}
          onPointerMove={onHeaderPointerMove}
          onPointerUp={onHeaderPointerUp}
          onPointerCancel={onHeaderPointerUp}
        >
          <Bolt size={20} />
          <div className="volt-header-title">
            <span className="volt-header-eyebrow">
              Volt
              {state.user && (
                <>
                  <span
                    className={`volt-plan-badge volt-plan-${state.user.plan}`}
                    title={`Plano ${state.user.plan}`}
                  >
                    {planLabel(state.user.plan)}
                  </span>
                  <span
                    className="volt-model-badge"
                    title="Modelo padrão do seu plano"
                  >
                    {planDefaultModel(state.user)}
                  </span>
                </>
              )}
            </span>
            <span className="volt-header-buyer">
              {state.buyerId ? state.buyerName : 'Nenhuma conversa aberta'}
            </span>
          </div>
          <div className="volt-header-actions">
            <button
              type="button"
              className="volt-iconbtn"
              onClick={toggleCollapse}
              aria-label="Minimizar"
              title="Minimizar"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="volt-iconbtn"
              onClick={toggleCollapse}
              aria-label="Fechar painel"
              title="Fechar (Esc)"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="volt-body">
          {!state.authChecked ? (
            <div className="volt-stack">
              <div className="volt-skeleton" style={{ height: 24 }} />
              <div className="volt-skeleton" style={{ height: 80 }} />
              <div className="volt-skeleton" style={{ height: 40 }} />
            </div>
          ) : blockedByAuth ? (
            <AuthGate onRefresh={() => void refreshAuth()} />
          ) : blockedByTerms ? (
            <TermsGate onAccepted={() => void refreshAuth()} />
          ) : showResponse && state.lastResponse ? (
            <ResponseView
              response={state.lastResponse}
              onRegenerate={() => void handleGenerate()}
              onDiscard={handleDiscard}
              regenerating={state.generating}
            />
          ) : (
            <>
              <VoltBanner compact className="mb-3" />
              <GenerateView
                onGenerate={() => void handleGenerate()}
                generating={state.generating}
                error={state.error}
                errorCode={state.errorCode}
                userPlan={state.user?.plan ?? null}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
