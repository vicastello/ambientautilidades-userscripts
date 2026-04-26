/**
 * Volt — Suggestion Deck v2.
 *
 * 3 cards INLINE direto abaixo da última mensagem do comprador, sem container
 * "caixote" — visual integrado ao fluxo do chat. Cada card representa uma
 * STANCE diferente (Sim / Não / Alternativa), não tons. Tom + tamanho são
 * controlados via Toolbar e aplicados igualmente nos 3 cards.
 *
 * Auto-gera quando:
 *   - chat tem buyer + última msg do comprador
 *   - signature da conversa mudou (dedupe via panelStore.suggestionsKey)
 *
 * Comportamento dos prompts:
 *   - Saudação automática (bom dia / boa tarde / boa noite) só na 1ª resposta
 *   - Não saúda novamente se já há mensagens da loja
 *   - Não menciona nome do comprador
 *   - Respeita gênero do atendente (masculino/feminino/neutro) das settings
 */

import { useEffect, useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import { Logo } from '@/popup/components/Logo';
import { sendMessage } from '@/shared/messages';
import type { SuggestionFeedbackReason, SuggestionTrainingContext } from '@/shared/types';
import { panelStore } from '../state/panelStore';
import * as shopee from '../dom/shopee';
import type { ScrapedMessage } from '../dom/shopee';
import { ArrowDownToLine, RefreshCw, Send } from '../components/Icons';
import {
  classifyIntent,
  conversationKey,
  getStancesForIntent,
} from './buildPrompt';
import { generateSuggestions } from './suggestionsGen';

/**
 * Module-level dedup state (survives React remounts when Shopee re-renders).
 * The key includes buyer + conversation signature, so returning to the same
 * buyer can restore cached suggestions instantly while a new buyer message
 * is still eligible for one automatic generation.
 */
const autoTriggeredKeys = new Map<string, number>();
let pendingDebounce: ReturnType<typeof setTimeout> | null = null;
const MAX_AUTO_TRIGGER_KEYS = 50;
const AUTO_TRIGGER_KEY_TTL_MS = 5 * 60 * 1000;

// 300ms is enough to coalesce React renders that fire in quick succession
// when Shopee re-renders during chat load. Lower than the previous 1200ms
// so the user sees skeletons + first generated card much sooner.
const AUTO_TRIGGER_DEBOUNCE_MS = 300;

function getAutoTriggerKey(buyerId: string, scraped: ScrapedMessage[]): string {
  return `${buyerId}|${conversationKey(scraped)}`;
}

function truncateText(value: string | undefined, max: number): string | undefined {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function buildTrainingContext(selectedStance: string): SuggestionTrainingContext {
  const state = panelStore.getState();
  const visibleFacts = (state.order?.facts ?? []).filter(
    (fact) => !/^ID do pedido visível:/i.test(fact),
  );

  return {
    version: 1,
    source: 'shopee_seller_extension',
    conversationKey: conversationKey(state.scraped),
    tone: state.tone,
    length: state.length,
    useEmojis: state.useEmojis,
    customInstruction: truncateText(state.customInstruction, 500) ?? null,
    intent: classifyIntent(state.scraped, !!state.product),
    selectedStance,
    messages: state.scraped.slice(-10).map((msg) => ({
      role: msg.role === 'buyer' ? ('user' as const) : ('assistant' as const),
      content: truncateText(msg.text, 1_000) ?? '',
    })).filter((msg) => msg.content.length > 0),
    product: state.product
      ? {
          title: truncateText(state.product.title, 240),
          desc: truncateText(state.product.desc, 320),
        }
      : null,
    order: state.order
      ? {
          ...(state.order.status ? { status: truncateText(state.order.status, 80) } : {}),
          item: state.order.item
            ? {
                ...(state.order.item.title ? { title: truncateText(state.order.item.title, 240) } : {}),
                ...(state.order.item.variant ? { variant: truncateText(state.order.item.variant, 120) } : {}),
                ...(state.order.item.sku ? { sku: truncateText(state.order.item.sku, 80) } : {}),
                ...(state.order.item.quantity ? { quantity: state.order.item.quantity } : {}),
                ...(state.order.item.price ? { price: truncateText(state.order.item.price, 60) } : {}),
              }
            : undefined,
          ...(visibleFacts.length
            ? { facts: visibleFacts.map((fact) => truncateText(fact, 220)).filter(Boolean) as string[] }
            : {}),
        }
      : null,
  };
}

function rememberAutoTriggerKey(key: string): void {
  if (autoTriggeredKeys.has(key)) return;
  autoTriggeredKeys.set(key, Date.now());
  if (autoTriggeredKeys.size > MAX_AUTO_TRIGGER_KEYS) {
    const oldest = autoTriggeredKeys.values().next().value;
    for (const [candidateKey, candidateAt] of autoTriggeredKeys) {
      if (candidateAt === oldest) {
        autoTriggeredKeys.delete(candidateKey);
        break;
      }
    }
  }
}

function hasFreshAutoTriggerKey(key: string): boolean {
  const at = autoTriggeredKeys.get(key);
  if (!at) return false;
  if (Date.now() - at > AUTO_TRIGGER_KEY_TTL_MS) {
    autoTriggeredKeys.delete(key);
    return false;
  }
  return true;
}

function openUpgrade(): void {
  const url = 'https://app.voltbr.com/billing';
  try {
    if (chrome?.tabs?.create) {
      chrome.tabs.create({ url });
      return;
    }
  } catch {
    /* fall through */
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

function openByokOptions(): void {
  try {
    if (chrome?.runtime?.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    }
  } catch {
    /* swallow */
  }
}

function NoCreditsCard() {
  return (
    <div className="vi-no-credits">
      <div className="vi-no-credits-icon">⚡</div>
      <div className="vi-no-credits-body">
        <div className="vi-no-credits-title">Você ficou sem créditos Volt</div>
        <div className="vi-no-credits-subtitle">
          Faça upgrade pra continuar gerando sugestões com a IA da Volt, ou
          configure sua própria chave OpenAI/Anthropic (BYOK) e gere ilimitado
          pagando direto no provedor.
        </div>
        <div className="vi-no-credits-actions">
          <button
            type="button"
            className="vi-btn-primary vi-btn-primary-lg"
            onClick={openUpgrade}
          >
            Fazer upgrade
          </button>
          <button
            type="button"
            className="vi-btn-secondary"
            onClick={openByokOptions}
          >
            Usar minha chave (BYOK)
          </button>
        </div>
      </div>
    </div>
  );
}

function insertIntoTextarea(text: string): boolean {
  const ta = shopee.getTextarea();
  if (!ta) return false;
  shopee.setTextareaValue(ta, text);
  return true;
}

function sendNow(text: string, triggerShopeeContact?: boolean): boolean {
  if (!insertIntoTextarea(text)) return false;
  setTimeout(() => {
    try {
      shopee.clickSend();
    } catch {
      /* swallow */
    }
    // After our message is sent, also trigger Shopee's "Falar com a Shopee"
    // helper so they auto-insert the support contact card. Best-effort.
    if (triggerShopeeContact) {
      setTimeout(() => {
        try {
          shopee.clickFalarComShopee();
        } catch {
          /* swallow */
        }
      }, 350);
    }
  }, 60);
  return true;
}

function stopShopeeKeyboardCapture(
  event: SyntheticEvent<HTMLElement>,
): void {
  event.stopPropagation();
}

export function SuggestionDeck() {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getState);
  const [collapsed, setCollapsed] = useState(false);
  const [feedbackByStance, setFeedbackByStance] = useState<Record<string, string>>({});
  const [improvementOpen, setImprovementOpen] = useState<Record<string, boolean>>({});
  const [improvementText, setImprovementText] = useState<Record<string, string>>({});

  useEffect(() => {
    setFeedbackByStance({});
    setImprovementOpen({});
    setImprovementText({});
  }, [state.buyerId, state.suggestionsKey]);

  function markFeedback(
    stance: string,
    text: string,
    action: 'accepted' | 'rejected',
    reason: SuggestionFeedbackReason,
    finalText?: string | null,
  ): void {
    if (!state.buyerId) return;
    setFeedbackByStance((prev) => ({ ...prev, [stance]: reason }));
    void sendMessage({
      type: 'conversation:suggestionFeedback',
      payload: {
        buyerId: state.buyerId,
        generatedText: text,
        action,
        reason,
        finalText,
        context: buildTrainingContext(stance),
      },
    }).catch(() => {
      setFeedbackByStance((prev) => ({ ...prev, [stance]: 'error' }));
    });
  }

  function submitImprovement(stance: string, text: string): void {
    const note = (improvementText[stance] ?? '').trim();
    if (!note) return;
    markFeedback(stance, text, 'rejected', 'custom_improvement', note);
    setImprovementOpen((prev) => ({ ...prev, [stance]: false }));
  }

  // Strict per-conversation auto-trigger. The dedupe key includes the buyer
  // and the latest conversation signature, preventing duplicate charges on
  // Shopee remounts while still allowing a fresh auto-run when the buyer sends
  // a new message in the same thread.
  useEffect(() => {
    if (pendingDebounce) {
      clearTimeout(pendingDebounce);
      pendingDebounce = null;
    }
    if (!state.authChecked) return;
    if (!state.user || !state.user.termsAcceptedAt) return;
    if (!state.buyerId) return;
    if (state.scraped.length === 0) return;
    const last = state.scraped[state.scraped.length - 1];
    if (last.role !== 'buyer') return;

    const targetAutoKey = getAutoTriggerKey(state.buyerId, state.scraped);
    const hasCurrentSuggestions =
      state.suggestionsBuyerId === state.buyerId &&
      state.suggestionsKey === conversationKey(state.scraped) &&
      (state.suggestions.length > 0 || state.suggestionsLoading);

    // Already auto-generated for this exact conversation. If suggestions were
    // reset by a remount/chat switch, try a cache-only restore; never spend
    // credits again from this branch.
    if (hasFreshAutoTriggerKey(targetAutoKey)) {
      if (!hasCurrentSuggestions) {
        void generateSuggestions({ cacheOnly: true });
      }
      return;
    }

    const targetBuyerId = state.buyerId;
    const targetConversationKey = conversationKey(state.scraped);
    pendingDebounce = setTimeout(() => {
      pendingDebounce = null;
      const current = panelStore.getState();
      if (!current.buyerId) return;
      // Buyer changed during debounce → don't fire for stale buyer
      if (current.buyerId !== targetBuyerId) return;
      if (conversationKey(current.scraped) !== targetConversationKey) return;
      const currentAutoKey = getAutoTriggerKey(current.buyerId, current.scraped);
      if (hasFreshAutoTriggerKey(currentAutoKey)) {
        void generateSuggestions({ cacheOnly: true });
        return;
      }
      rememberAutoTriggerKey(currentAutoKey);
      void generateSuggestions();
    }, AUTO_TRIGGER_DEBOUNCE_MS);

    return () => {
      if (pendingDebounce) {
        clearTimeout(pendingDebounce);
        pendingDebounce = null;
      }
    };
  }, [
    state.authChecked,
    state.user,
    state.buyerId,
    // CRITICAL: include scraped LENGTH + last buyer text in deps. Otherwise
    // when buyer is set BEFORE Shopee finishes loading messages (common —
    // setBuyer runs immediately on chat click but messages stream in), the
    // first render bails on `scraped.length === 0` and we never re-fire when
    // the messages eventually arrive.
    state.scraped.length,
    state.scraped[state.scraped.length - 1]?.text ?? '',
    state.suggestionsBuyerId,
    state.suggestionsKey,
    state.suggestions.length,
    state.suggestionsLoading,
  ]);

  if (!state.authChecked) return null;
  if (!state.user || !state.user.termsAcceptedAt) return null;
  if (!state.buyerId) return null;
  if (state.scraped.length === 0) return null;

  const lastIsBuyer = state.scraped[state.scraped.length - 1]?.role === 'buyer';
  if (!lastIsBuyer && state.suggestions.length === 0 && !state.suggestionsLoading) {
    return null;
  }

  const hasSuggestions = state.suggestions.length > 0;
  const hasRealSuggestions = state.suggestions.some((sug) =>
    Boolean(sug.text.trim()),
  );
  const visibleSuggestions = state.suggestions.filter(
    (sug) => sug.text.trim().length > 0,
  );
  const shouldRenderDeck =
    hasSuggestions ||
    state.suggestionsLoading ||
    !!state.suggestionsError ||
    state.suggestionsErrorCode === 'insufficient_credits';

  if (!shouldRenderDeck) return null;

  return (
    <div className="vi-deck-inline" data-collapsed={collapsed ? 'true' : 'false'}>
      {/* Floating control toolbar (top-right corner) — discreet, doesn't
          break the visual conversation flow. */}
      {(hasRealSuggestions ||
        !!state.suggestionsError ||
        state.suggestionsErrorCode === 'insufficient_credits') && (
        <div
          className="vi-deck-floating-controls"
          aria-label="Volt — controles"
        >
          {!collapsed && hasRealSuggestions && (
            <button
              type="button"
              className="vi-deck-iconbtn"
              onClick={() => {
                if (state.buyerId) {
                  rememberAutoTriggerKey(
                    getAutoTriggerKey(state.buyerId, state.scraped),
                  );
                }
                void generateSuggestions({ force: true });
              }}
              disabled={state.suggestionsLoading}
              title="Regenerar (3 créditos)"
              aria-label="Regenerar sugestões"
            >
              {state.suggestionsLoading ? (
                <span className="vi-spinner" />
              ) : (
                <RefreshCw size={12} />
              )}
            </button>
          )}
          <button
            type="button"
            className="vi-deck-iconbtn"
            onClick={() => setCollapsed((c) => !c)}
            title={
              collapsed
                ? 'Mostrar sugestões da Volt'
                : 'Esconder sugestões da Volt'
            }
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Mostrar Volt' : 'Esconder Volt'}
          >
            <Logo
              variant="mark"
              size={11}
              markColor="currentColor"
              title="Volt"
            />
          </button>
        </div>
      )}

      {!collapsed && state.suggestionsErrorCode === 'insufficient_credits' && (
        <NoCreditsCard />
      )}

      {!collapsed &&
        state.suggestionsError &&
        state.suggestionsErrorCode !== 'insufficient_credits' && (
          <div className="vi-error">{state.suggestionsError}</div>
        )}

      {!collapsed && state.suggestionsErrorCode !== 'insufficient_credits' && (
        <div className="vi-deck-inline-bubbles">
          {(state.suggestionsLoading
            ? getStancesForIntent(
                classifyIntent(state.scraped, !!state.product),
              ).map((st) => ({
                stance: st.value,
                label: st.label,
                subtitle: st.subtitle,
                emoji: st.emoji,
                text: '',
                creditsRemaining: 0,
                triggerShopeeContact: false,
              }))
            : visibleSuggestions
          ).map((sug) => {
            const isLoading = state.suggestionsLoading && !sug.text;
            return (
              <div
                key={sug.stance}
                className={
                  isLoading ? 'vi-bubble vi-bubble-loading' : 'vi-bubble'
                }
              >
                <div className="vi-bubble-body">
                  <div className="vi-bubble-tag">
                    <span className="vi-bubble-stance" title={sug.subtitle}>
                      {sug.emoji} {sug.label}
                    </span>
                  </div>
                  {isLoading ? (
                    <div className="vi-bubble-skel">
                      <div className="vi-skel" />
                      <div className="vi-skel" />
                      <div className="vi-skel vi-skel-short" />
                    </div>
                  ) : (
                    <>
                      <p className="vi-bubble-text">{sug.text}</p>
                      <div className="vi-bubble-actions">
                        <button
                          type="button"
                          className="vi-iconbtn vi-iconbtn-secondary"
                          onClick={() => {
                            if (insertIntoTextarea(sug.text)) {
                              markFeedback(sug.stance, sug.text, 'accepted', 'accepted');
                            }
                          }}
                          title="Inserir no campo de mensagem (você revisa antes de enviar)"
                          aria-label="Inserir no campo"
                        >
                          <ArrowDownToLine size={14} />
                        </button>
                        <button
                          type="button"
                          className="vi-iconbtn vi-iconbtn-primary"
                          onClick={() => {
                            if (sendNow(sug.text, sug.triggerShopeeContact)) {
                              markFeedback(sug.stance, sug.text, 'accepted', 'accepted');
                              setCollapsed(true);
                            }
                          }}
                          title={
                            sug.triggerShopeeContact
                              ? 'Enviar + abrir contato com Shopee automaticamente'
                              : 'Enviar agora pro comprador'
                          }
                          aria-label="Enviar agora"
                        >
                          <Send size={14} />
                        </button>
                      </div>
                      <div className="vi-feedback-actions" aria-label="Feedback da sugestão">
                        <button
                          type="button"
                          className="vi-feedback-btn"
                          data-active={feedbackByStance[sug.stance] === 'accepted' ? 'true' : 'false'}
                          onClick={() => markFeedback(sug.stance, sug.text, 'accepted', 'accepted')}
                          title="Marcar como boa para a Volt aprender este padrão"
                        >
                          ✓ Boa
                        </button>
                        <button
                          type="button"
                          className="vi-feedback-btn"
                          data-active={feedbackByStance[sug.stance] === 'ignored_order_context' ? 'true' : 'false'}
                          onClick={() =>
                            markFeedback(
                              sug.stance,
                              sug.text,
                              'rejected',
                              'ignored_order_context',
                            )
                          }
                          title="A sugestão ignorou dados visíveis do pedido"
                        >
                          Pedido
                        </button>
                        <button
                          type="button"
                          className="vi-feedback-btn"
                          data-active={feedbackByStance[sug.stance] === 'asked_unnecessary_confirmation' ? 'true' : 'false'}
                          onClick={() =>
                            markFeedback(
                              sug.stance,
                              sug.text,
                              'rejected',
                              'asked_unnecessary_confirmation',
                            )
                          }
                          title="A sugestão pediu confirmação de algo que já estava claro"
                        >
                          Confirmação
                        </button>
                        <button
                          type="button"
                          className="vi-feedback-btn"
                          data-active={improvementOpen[sug.stance] ? 'true' : 'false'}
                          onClick={() =>
                            setImprovementOpen((prev) => ({
                              ...prev,
                              [sug.stance]: !prev[sug.stance],
                            }))
                          }
                          title="Escrever uma orientação para a Volt aprender"
                        >
                          Melhorar
                        </button>
                      </div>
                      {improvementOpen[sug.stance] && (
                        <form
                          className="vi-feedback-input-row"
                          onClick={stopShopeeKeyboardCapture}
                          onKeyDown={stopShopeeKeyboardCapture}
                          onKeyUp={stopShopeeKeyboardCapture}
                          onInput={stopShopeeKeyboardCapture}
                          onSubmit={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            submitImprovement(sug.stance, sug.text);
                          }}
                        >
                          <input
                            className="vi-feedback-input"
                            value={improvementText[sug.stance] ?? ''}
                            onClick={stopShopeeKeyboardCapture}
                            onFocus={stopShopeeKeyboardCapture}
                            onKeyDown={stopShopeeKeyboardCapture}
                            onKeyUp={stopShopeeKeyboardCapture}
                            onInput={stopShopeeKeyboardCapture}
                            onChange={(e) =>
                              setImprovementText((prev) => ({
                                ...prev,
                                [sug.stance]: e.currentTarget.value,
                              }))
                            }
                            placeholder="Ex: não cumprimente de novo; ofereça medidas e link"
                            aria-label="Sugestão de melhoria para treinar a Volt"
                          />
                          <button
                            type="submit"
                            className="vi-feedback-submit"
                            disabled={!improvementText[sug.stance]?.trim()}
                          >
                            Treinar
                          </button>
                        </form>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
