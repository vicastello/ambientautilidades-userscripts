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
import { panelStore, type Suggestion } from '../state/panelStore';
import * as shopee from '../dom/shopee';
import type { ScrapedMessage, ScrapedOrder, ScrapedProduct } from '../dom/shopee';
import { ArrowDownToLine, RefreshCw, Send } from '../components/Icons';
import {
  classifyIntent,
  getStancesForIntent,
  suggestionKey,
} from './buildPrompt';
import { generateSuggestions } from './suggestionsGen';
import { buildSuggestionTrainingContext } from './trainingContext';
import { assessContextReadiness } from './contextReadiness';

/**
 * Module-level dedup state (survives React remounts when Shopee re-renders).
 * The key includes buyer + conversation signature, so returning to the same
 * buyer can restore cached suggestions instantly while a new buyer message
 * is still eligible for one automatic generation.
 */
const autoTriggeredKeys = new Map<string, number>();
const persistentImprovementOpen = new Map<string, boolean>();
const persistentImprovementText = new Map<string, string>();
let pendingDebounce: ReturnType<typeof setTimeout> | null = null;
let lastAutoAttemptBuyerId: string | null = null;
let pendingInsertedSuggestion: {
  buyerId: string;
  stance: string;
  generatedText: string;
  context?: SuggestionTrainingContext;
  insertedAt: number;
  initialHumanSellerCount: number;
  initialLastSellerFingerprint?: string;
} | null = null;
const MAX_AUTO_TRIGGER_KEYS = 50;
const AUTO_TRIGGER_KEY_TTL_MS = 5 * 60 * 1000;
const INSERTED_SUGGESTION_TRACK_TTL_MS = 10 * 60 * 1000;

// Shopee streams virtualized messages in small batches when switching chats.
// A short debounce can fire while the visible DOM is still missing the final
// buyer messages, producing suggestions for a partial conversation. Keep this
// long enough to let the DOM settle, then re-read the live snapshot before
// spending credits.
const AUTO_TRIGGER_DEBOUNCE_MS = 900;

function getAutoTriggerKey(state: {
  buyerId: string | null;
  scraped: ScrapedMessage[];
  product: ScrapedProduct | null;
  order: ScrapedOrder | null;
}): string {
  return `${state.buyerId ?? ''}|${suggestionKey(state.scraped, state.product, state.order)}`;
}

function syncLiveSnapshotBeforeAuto(targetBuyerId: string): boolean {
  const current = panelStore.getState();
  try {
    const live = shopee.getSnapshot();
    if (!live.buyerId || live.buyerId !== targetBuyerId) return false;
    const currentKey = suggestionKey(current.scraped, current.product, current.order);
    const liveKey = suggestionKey(live.messages, live.product, live.order);
    const changed =
      currentKey !== liveKey ||
      current.scraped.length !== live.messages.length ||
      (current.product?.title ?? '') !== (live.product?.title ?? '') ||
      (current.order?.status ?? '') !== (live.order?.status ?? '');
    if (!changed) return false;
    panelStore.setBuyer({
      buyerId: live.buyerId,
      buyerName: live.buyerName,
      scraped: live.messages,
      product: live.product,
      order: live.order,
    });
    return true;
  } catch {
    return false;
  }
}

function getImprovementKey(buyerId: string | null, suggestionsKey: string | null, stance: string): string {
  return `${buyerId ?? ''}|${suggestionsKey ?? ''}|${stance}`;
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

function normalizeForAutoTrigger(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isAutomatedSellerText(text: string): boolean {
  const normalized = normalizeForAutoTrigger(text);
  return (
    /resposta automatica/.test(normalized) ||
    /voce esta falando com a equipe/.test(normalized) ||
    /envie sua pergunta ou pedido/.test(normalized) ||
    /retornaremos o mais rapido possivel/.test(normalized)
  );
}

function humanSellerMessages(scraped: ScrapedMessage[]): ScrapedMessage[] {
  return scraped.filter(
    (message) => message.role === 'seller' && !isAutomatedSellerText(message.text ?? ''),
  );
}

function latestHumanSellerMessage(scraped: ScrapedMessage[]): ScrapedMessage | null {
  const messages = humanSellerMessages(scraped);
  return messages.length ? messages[messages.length - 1] : null;
}

function normalizeSentText(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isBuyerGreetingCoveredByAutoReply(text: string): boolean {
  const normalized = normalizeForAutoTrigger(text)
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized || normalized.length > 70) return false;
  return /^(?:oi+|oie+|ola+|opa|bom dia|boa tarde|boa noite|tudo bem|td bem|oi+ tudo bem|oie+ tudo bem|ola+ tudo bem|bom dia tudo bem|boa tarde tudo bem|boa noite tudo bem)$/.test(
    normalized,
  );
}

function latestBuyerTurnNeedingReply(scraped: ScrapedMessage[]): ScrapedMessage | null {
  let automatedSellerAfterBuyer = false;
  for (let i = scraped.length - 1; i >= 0; i -= 1) {
    const message = scraped[i];
    if (message.role === 'seller') {
      if (isAutomatedSellerText(message.text)) {
        automatedSellerAfterBuyer = true;
        continue;
      }
      return null;
    }
    if (message.role === 'buyer') {
      if (automatedSellerAfterBuyer && isBuyerGreetingCoveredByAutoReply(message.text)) {
        return null;
      }
      return message;
    }
  }
  return null;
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

function rememberInsertedSuggestion(params: {
  buyerId: string | null;
  suggestion: Suggestion;
  scraped: ScrapedMessage[];
}): void {
  if (!params.buyerId) return;
  const sellers = humanSellerMessages(params.scraped);
  const latest = sellers.length ? sellers[sellers.length - 1] : null;
  pendingInsertedSuggestion = {
    buyerId: params.buyerId,
    stance: params.suggestion.stance,
    generatedText: params.suggestion.text,
    context: params.suggestion.context,
    insertedAt: Date.now(),
    initialHumanSellerCount: sellers.length,
    initialLastSellerFingerprint: latest?.fingerprint,
  };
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
  }, 120);
  return true;
}

function stopShopeeKeyboardCapture(
  event: SyntheticEvent<HTMLElement>,
): void {
  event.stopPropagation();
}

function isVoltAdminEmail(email: string | undefined): boolean {
  return ['vihcastello@gmail.com', 'vitorcastello@gmail.com'].includes(
    (email ?? '').trim().toLowerCase(),
  );
}

function isAdminDebugEnabled(email: string | undefined): boolean {
  if (!isVoltAdminEmail(email)) return false;
  try {
    if (localStorage.getItem('volt:debug-ia') === '1') return true;
    if (new URLSearchParams(window.location.search).get('voltDebug') === '1') return true;
    return Boolean((window as typeof window & { __VOLT_DEBUG?: boolean }).__VOLT_DEBUG);
  } catch {
    return false;
  }
}

function getVoltRuntimeVersion(): string | null {
  try {
    return (
      window as typeof window & {
        __VOLT_VERSION?: string;
      }
    ).__VOLT_VERSION ?? null;
  } catch {
    return null;
  }
}

function hashDebugValue(value: string | undefined | null): string | null {
  if (!value) return null;
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function buildSupportDebugPayload(params: {
  suggestion: Suggestion;
  index: number;
  buyerId: string | null;
  activeSuggestionKey: string;
}): Record<string, unknown> {
  const { suggestion, index, buyerId, activeSuggestionKey } = params;
  const snapshot =
    suggestion.debug?.contextSnapshot ?? suggestion.context?.contextSnapshot;
  const quality = suggestion.debug?.quality;
  return {
    schemaVersion: 1,
    source: 'volt_shopee_extension_admin_debug',
    createdAt: new Date().toISOString(),
    extensionVersion: getVoltRuntimeVersion(),
    buyerHash: hashDebugValue(buyerId),
    suggestionKeyHash: hashDebugValue(activeSuggestionKey),
    suggestion: {
      index,
      stance: suggestion.stance,
      label: suggestion.label,
      textHash: hashDebugValue(suggestion.text),
      textLength: suggestion.text.length,
      triggerShopeeContact: Boolean(suggestion.triggerShopeeContact),
    },
    analysis: {
      action: suggestion.debug?.analysisPlan?.action ?? null,
      lastBuyerMeaning: suggestion.debug?.analysisPlan?.last_buyer_meaning ?? null,
      safeNextStep: suggestion.debug?.analysisPlan?.safe_next_step ?? null,
      confidence: suggestion.debug?.analysisPlan?.confidence ?? null,
      factsCount: suggestion.debug?.analysisPlan?.facts_to_use?.length ?? 0,
      forbiddenTopicsCount:
        suggestion.debug?.analysisPlan?.forbidden_topics?.length ?? 0,
    },
    quality: {
      ok: quality?.ok ?? null,
      repaired: quality?.repaired ?? null,
      deterministicFallback: quality?.deterministicFallback ?? null,
      issues: quality?.issues?.map((issue) => ({
        code: issue.code,
        severity: issue.severity,
        stanceKey: issue.stanceKey ?? null,
      })) ?? [],
      backendLatencyMs: suggestion.debug?.backendLatencyMs ?? null,
    },
    context: {
      id: snapshot?.id ?? null,
      createdAt: snapshot?.createdAt ?? null,
      messageCount: snapshot?.messageCount ?? null,
      buyerMessageCount: snapshot?.buyerMessageCount ?? null,
      sellerMessageCount: snapshot?.sellerMessageCount ?? null,
      lastMessageRole: snapshot?.lastMessageRole ?? null,
      lastBuyerKind: snapshot?.lastBuyerMessage?.kind ?? null,
      lastBuyerHash: hashDebugValue(snapshot?.lastBuyerMessage?.text),
      currentBuyerTurnHash: hashDebugValue(snapshot?.currentBuyerTurn?.text),
      currentBuyerTurnMessageCount:
        snapshot?.currentBuyerTurn?.messageCount ?? null,
      subjectSource: snapshot?.subject?.source ?? null,
      subjectHash: hashDebugValue(snapshot?.subject?.title),
      subjectConfidence: snapshot?.subject?.confidence ?? null,
      orderStatus: snapshot?.sources?.orderStatus ?? null,
      orderIdHash: hashDebugValue(snapshot?.sources?.orderId),
      readinessStatus: snapshot?.quality?.status ?? null,
      readinessScore: snapshot?.quality?.score ?? null,
      blockers: snapshot?.quality?.blockers ?? [],
      warnings: [
        ...(snapshot?.quality?.warnings ?? []),
        ...(snapshot?.warnings ?? []),
      ],
    },
  };
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    const copied = document.execCommand('copy');
    if (!copied) throw new Error('copy_failed');
  } finally {
    textarea.remove();
  }
}

function debugIssueSummary(sug: Suggestion): string {
  const issues = sug.debug?.quality?.issues ?? [];
  if (!issues.length) return 'sem issues';
  return issues.map((issue) => issue.code).slice(0, 3).join(', ');
}

function isSuggestionSnapshotFresh(suggestion: Suggestion): boolean {
  const expected = suggestion.context?.contextSnapshot?.id;
  if (!expected) return true;
  const current = buildSuggestionTrainingContext(suggestion.stance).contextSnapshot?.id;
  return current === expected;
}

export function SuggestionDeck() {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getState);
  const activeSuggestionKey = suggestionKey(state.scraped, state.product, state.order);
  const [collapsed, setCollapsed] = useState(false);
  const [feedbackByStance, setFeedbackByStance] = useState<Record<string, string>>({});
  const [improvementOpen, setImprovementOpen] = useState<Record<string, boolean>>({});
  const [improvementText, setImprovementText] = useState<Record<string, string>>({});
  const [debugCopyStatus, setDebugCopyStatus] = useState<
    Record<string, 'copied' | 'error'>
  >({});

  useEffect(() => {
    setFeedbackByStance({});
    setDebugCopyStatus({});
    setImprovementOpen(() => {
      const next: Record<string, boolean> = {};
      for (const [key, open] of persistentImprovementOpen) {
        const prefix = `${state.buyerId ?? ''}|${state.suggestionsKey ?? ''}|`;
        if (key.startsWith(prefix) && open) next[key.slice(prefix.length)] = true;
      }
      return next;
    });
    setImprovementText(() => {
      const next: Record<string, string> = {};
      for (const [key, text] of persistentImprovementText) {
        const prefix = `${state.buyerId ?? ''}|${state.suggestionsKey ?? ''}|`;
        if (key.startsWith(prefix) && text) next[key.slice(prefix.length)] = text;
      }
      return next;
    });
  }, [state.buyerId, state.suggestionsKey]);

  async function copySupportDebug(
    suggestion: Suggestion,
    index: number,
  ): Promise<void> {
    const payload = buildSupportDebugPayload({
      suggestion,
      index,
      buyerId: state.buyerId,
      activeSuggestionKey,
    });
    try {
      await copyTextToClipboard(JSON.stringify(payload, null, 2));
      setDebugCopyStatus((prev) => ({
        ...prev,
        [suggestion.stance]: 'copied',
      }));
      window.setTimeout(() => {
        setDebugCopyStatus((prev) => {
          const next = { ...prev };
          delete next[suggestion.stance];
          return next;
        });
      }, 1800);
    } catch {
      setDebugCopyStatus((prev) => ({
        ...prev,
        [suggestion.stance]: 'error',
      }));
    }
  }

  function markFeedback(
    stance: string,
    text: string,
    action: 'accepted' | 'rejected',
    reason: SuggestionFeedbackReason,
    finalText?: string | null,
    context?: SuggestionTrainingContext,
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
        context: context ?? buildSuggestionTrainingContext(stance),
      },
    }).catch(() => {
      setFeedbackByStance((prev) => ({ ...prev, [stance]: 'error' }));
    });
  }

  function submitImprovement(
    stance: string,
    text: string,
    context?: SuggestionTrainingContext,
  ): void {
    const note = (improvementText[stance] ?? '').trim();
    if (!note) return;
    markFeedback(stance, text, 'rejected', 'custom_improvement', note, context);
    persistentImprovementText.delete(getImprovementKey(state.buyerId, state.suggestionsKey, stance));
    persistentImprovementOpen.delete(getImprovementKey(state.buyerId, state.suggestionsKey, stance));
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
    const replyTarget = latestBuyerTurnNeedingReply(state.scraped);
    if (!replyTarget) return;
    const currentReadiness = assessContextReadiness(state, { allowSellerDraft: false });
    if (!currentReadiness.ready) return;

    const targetAutoKey = getAutoTriggerKey(state);
    const hasCurrentSuggestions =
      state.suggestionsBuyerId === state.buyerId &&
      state.suggestionsKey === activeSuggestionKey &&
      (state.suggestions.length > 0 || state.suggestionsLoading);
    const buyerChangedSinceLastAttempt = lastAutoAttemptBuyerId !== state.buyerId;
    const canAutoGenerateFromScrollState =
      shopee.isConversationNearBottom() || buyerChangedSinceLastAttempt || hasCurrentSuggestions;
    if (!canAutoGenerateFromScrollState) return;

    // Already auto-generated for this exact conversation. If suggestions were
    // reset by a remount/chat switch, try a cache-only restore; never spend
    // credits again from this branch.
    if (hasFreshAutoTriggerKey(targetAutoKey)) {
      lastAutoAttemptBuyerId = state.buyerId;
      if (!hasCurrentSuggestions) {
        void generateSuggestions({ cacheOnly: true });
      }
      return;
    }

    const targetBuyerId = state.buyerId;
    const targetSuggestionKey = activeSuggestionKey;
    pendingDebounce = setTimeout(() => {
      pendingDebounce = null;
      if (syncLiveSnapshotBeforeAuto(targetBuyerId)) return;
      const current = panelStore.getState();
      if (!current.buyerId) return;
      // Buyer changed during debounce → don't fire for stale buyer
      if (current.buyerId !== targetBuyerId) return;
      if (suggestionKey(current.scraped, current.product, current.order) !== targetSuggestionKey) return;
      const readiness = assessContextReadiness(current, { allowSellerDraft: false });
      if (!readiness.ready) return;
      const currentAutoKey = getAutoTriggerKey(current);
      if (hasFreshAutoTriggerKey(currentAutoKey)) {
        lastAutoAttemptBuyerId = current.buyerId;
        void generateSuggestions({ cacheOnly: true });
        return;
      }
      lastAutoAttemptBuyerId = current.buyerId;
      void generateSuggestions().finally(() => {
        const latest = panelStore.getState();
        if (!latest.buyerId || getAutoTriggerKey(latest) !== currentAutoKey) return;
        const latestSuggestionKey = suggestionKey(latest.scraped, latest.product, latest.order);
        const hasUsableSuggestions =
          latest.suggestionsBuyerId === latest.buyerId &&
          latest.suggestionsKey === latestSuggestionKey &&
          latest.suggestions.some((suggestion) => suggestion.text.trim().length > 0);
        if (hasUsableSuggestions) {
          rememberAutoTriggerKey(currentAutoKey);
        }
      });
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
    latestBuyerTurnNeedingReply(state.scraped)?.text ?? '',
    activeSuggestionKey,
    state.suggestionsBuyerId,
    state.suggestionsKey,
    state.suggestionsLoading,
  ]);

  useEffect(() => {
    const pending = pendingInsertedSuggestion;
    if (!pending) return;
    if (Date.now() - pending.insertedAt > INSERTED_SUGGESTION_TRACK_TTL_MS) {
      pendingInsertedSuggestion = null;
      return;
    }
    if (!state.buyerId || state.buyerId !== pending.buyerId) return;

    const sellers = humanSellerMessages(state.scraped);
    if (sellers.length <= pending.initialHumanSellerCount) return;
    const latestSeller = latestHumanSellerMessage(state.scraped);
    if (!latestSeller) return;
    if (
      pending.initialLastSellerFingerprint &&
      latestSeller.fingerprint === pending.initialLastSellerFingerprint
    ) {
      return;
    }

    const finalText = (latestSeller.text ?? '').replace(/\s+/g, ' ').trim();
    if (!finalText) return;

    pendingInsertedSuggestion = null;
    const edited =
      normalizeSentText(finalText) !== normalizeSentText(pending.generatedText);
    markFeedback(
      pending.stance,
      pending.generatedText,
      'accepted',
      'accepted',
      edited ? finalText : null,
      pending.context,
    );
  }, [
    state.buyerId,
    state.scraped.length,
    latestHumanSellerMessage(state.scraped)?.fingerprint ?? '',
    latestHumanSellerMessage(state.scraped)?.text ?? '',
  ]);

  if (!state.authChecked) return null;
  if (!state.user || !state.user.termsAcceptedAt) return null;
  if (!state.buyerId) return null;
  const suggestionsAreCurrent =
    state.suggestionsBuyerId === state.buyerId &&
    state.suggestionsKey === activeSuggestionKey;
  const currentSuggestions = suggestionsAreCurrent ? state.suggestions : [];
  const currentSuggestionsLoading = suggestionsAreCurrent
    ? state.suggestionsLoading
    : false;
  const currentSuggestionsError = suggestionsAreCurrent
    ? state.suggestionsError
    : null;
  const currentSuggestionsErrorCode = suggestionsAreCurrent
    ? state.suggestionsErrorCode
    : null;
  const hasSuggestionError =
    !!currentSuggestionsError ||
    currentSuggestionsErrorCode === 'insufficient_credits';
  if (
    state.scraped.length === 0 &&
    currentSuggestions.length === 0 &&
    !currentSuggestionsLoading &&
    !hasSuggestionError
  ) {
    return null;
  }

  const hasBuyerTurnNeedingReply = Boolean(latestBuyerTurnNeedingReply(state.scraped));
  if (
    !hasBuyerTurnNeedingReply &&
    currentSuggestions.length === 0 &&
    !currentSuggestionsLoading &&
    !hasSuggestionError
  ) {
    return null;
  }

  const hasSuggestions = currentSuggestions.length > 0;
  const hasRealSuggestions = currentSuggestions.some((sug) =>
    Boolean(sug.text.trim()),
  );
  const visibleSuggestions = currentSuggestions.filter(
    (sug) => sug.text.trim().length > 0,
  );
  const shouldRenderDeck =
    hasSuggestions ||
    currentSuggestionsLoading ||
    hasSuggestionError;
  const showAdminDebug = isAdminDebugEnabled(state.user?.email);

  if (!shouldRenderDeck) return null;

  return (
    <div className="vi-deck-inline" data-collapsed={collapsed ? 'true' : 'false'}>
      {/* Floating control toolbar (top-right corner) — discreet, doesn't
          break the visual conversation flow. */}
      {(hasRealSuggestions ||
        !!currentSuggestionsError ||
        currentSuggestionsErrorCode === 'insufficient_credits') && (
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
                  rememberAutoTriggerKey(getAutoTriggerKey(state));
                }
                void generateSuggestions({ force: true });
              }}
              disabled={currentSuggestionsLoading}
              title="Regenerar sugestões"
              aria-label="Regenerar sugestões"
            >
              {currentSuggestionsLoading ? (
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

      {!collapsed && currentSuggestionsErrorCode === 'insufficient_credits' && (
        <NoCreditsCard />
      )}

      {!collapsed &&
        currentSuggestionsError &&
        currentSuggestionsErrorCode !== 'insufficient_credits' && (
          <div className="vi-error">{currentSuggestionsError}</div>
        )}

      {!collapsed && currentSuggestionsErrorCode !== 'insufficient_credits' && (
        <div className="vi-deck-inline-bubbles">
          {(currentSuggestionsLoading
            ? getStancesForIntent(
                classifyIntent(state.scraped, !!state.product, state.order),
              ).map((st): Suggestion => ({
                stance: st.value,
                label: st.label,
                subtitle: st.subtitle,
                emoji: st.emoji,
                text: '',
                creditsRemaining: 0,
                triggerShopeeContact: false,
              }))
            : visibleSuggestions
          ).map((sug, index) => {
            const isLoading = currentSuggestionsLoading && !sug.text;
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
                            if (!isSuggestionSnapshotFresh(sug)) {
                              panelStore.patch({
                                suggestionsError:
                                  'A conversa mudou depois que esta sugestão foi gerada. Gere novamente antes de inserir.',
                                suggestionsErrorCode: 'stale_context',
                              });
                              return;
                            }
                            if (insertIntoTextarea(sug.text)) {
                              rememberInsertedSuggestion({
                                buyerId: state.buyerId,
                                suggestion: sug,
                                scraped: state.scraped,
                              });
                            }
                          }}
                          title="Inserir no campo de mensagem sem enviar"
                          aria-label="Inserir no campo"
                        >
                          <ArrowDownToLine size={14} />
                        </button>
                        <button
                          type="button"
                          className="vi-iconbtn vi-iconbtn-primary"
                          onClick={() => {
                            if (!isSuggestionSnapshotFresh(sug)) {
                              panelStore.patch({
                                suggestionsError:
                                  'A conversa mudou depois que esta sugestão foi gerada. Gere novamente antes de enviar.',
                                suggestionsErrorCode: 'stale_context',
                              });
                              return;
                            }
                            if (sendNow(sug.text, sug.triggerShopeeContact)) {
                              markFeedback(sug.stance, sug.text, 'accepted', 'accepted', null, sug.context);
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
                          onClick={() => markFeedback(sug.stance, sug.text, 'accepted', 'accepted', null, sug.context)}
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
                              null,
                              sug.context,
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
                              null,
                              sug.context,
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
                            setImprovementOpen((prev) => {
                              const nextValue = !prev[sug.stance];
                              persistentImprovementOpen.set(
                                getImprovementKey(state.buyerId, state.suggestionsKey, sug.stance),
                                nextValue,
                              );
                              return {
                                ...prev,
                                [sug.stance]: nextValue,
                              };
                            })
                          }
                          title="Escrever uma orientação para a Volt aprender"
                        >
                          Melhorar
                        </button>
                      </div>
                      {showAdminDebug && sug.debug && (
                        <details className="vi-admin-debug">
                          <summary>
                            Debug IA · {sug.debug.analysisPlan?.action ?? 'sem ação'} ·{' '}
                            {sug.debug.quality?.deterministicFallback
                              ? 'fallback'
                              : sug.debug.quality?.repaired
                                ? 'reparo'
                                : sug.debug.quality?.ok
                                  ? 'ok'
                                  : 'falhou'}
                          </summary>
                          <div className="vi-admin-debug-grid">
                            <span>snapshot</span>
                            <strong>{sug.debug.contextSnapshot?.id ?? 'n/a'}</strong>
                            <span>última</span>
                            <strong>{sug.debug.analysisPlan?.last_buyer_meaning ?? 'n/a'}</strong>
                            <span>assunto hash</span>
                            <strong>{hashDebugValue(sug.debug.contextSnapshot?.subject?.title) ?? 'n/a'}</strong>
                            <span>fonte</span>
                            <strong>{sug.debug.contextSnapshot?.subject?.source ?? 'n/a'}</strong>
                            <span>latência</span>
                            <strong>{sug.debug.backendLatencyMs ?? '?'}ms</strong>
                            <span>quality</span>
                            <strong>{debugIssueSummary(sug)}</strong>
                            {(sug.debug.contextSnapshot?.warnings ?? []).length > 0 && (
                              <>
                                <span>alertas</span>
                                <strong>
                                  {sug.debug.contextSnapshot?.warnings?.join(' | ')}
                                </strong>
                              </>
                            )}
                          </div>
                          <div className="vi-admin-debug-actions">
                            <button
                              type="button"
                              className="vi-admin-debug-copy"
                              onClick={(event) => {
                                event.preventDefault();
                                event.stopPropagation();
                                void copySupportDebug(sug, index);
                              }}
                            >
                              Copiar diagnóstico
                            </button>
                            {debugCopyStatus[sug.stance] === 'copied' && (
                              <span>copiado sem texto bruto</span>
                            )}
                            {debugCopyStatus[sug.stance] === 'error' && (
                              <span>não foi possível copiar</span>
                            )}
                          </div>
                        </details>
                      )}
                      {improvementOpen[sug.stance] && (
                        <form
                          className="vi-feedback-input-row"
                          onClick={stopShopeeKeyboardCapture}
                          onBeforeInput={stopShopeeKeyboardCapture}
                          onBeforeInputCapture={stopShopeeKeyboardCapture}
                          onPaste={stopShopeeKeyboardCapture}
                          onPasteCapture={stopShopeeKeyboardCapture}
                          onCompositionStart={stopShopeeKeyboardCapture}
                          onCompositionUpdate={stopShopeeKeyboardCapture}
                          onCompositionEnd={stopShopeeKeyboardCapture}
                          onKeyDown={stopShopeeKeyboardCapture}
                          onKeyDownCapture={stopShopeeKeyboardCapture}
                          onKeyUp={stopShopeeKeyboardCapture}
                          onKeyUpCapture={stopShopeeKeyboardCapture}
                          onInput={stopShopeeKeyboardCapture}
                          onInputCapture={stopShopeeKeyboardCapture}
                          onSubmit={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            submitImprovement(sug.stance, sug.text, sug.context);
                          }}
                        >
                          <input
                            className="vi-feedback-input"
                            value={improvementText[sug.stance] ?? ''}
                            onClick={stopShopeeKeyboardCapture}
                            onMouseDown={stopShopeeKeyboardCapture}
                            onPointerDown={stopShopeeKeyboardCapture}
                            onFocus={stopShopeeKeyboardCapture}
                            onBeforeInput={stopShopeeKeyboardCapture}
                            onBeforeInputCapture={stopShopeeKeyboardCapture}
                            onPaste={stopShopeeKeyboardCapture}
                            onPasteCapture={stopShopeeKeyboardCapture}
                            onCompositionStart={stopShopeeKeyboardCapture}
                            onCompositionUpdate={stopShopeeKeyboardCapture}
                            onCompositionEnd={stopShopeeKeyboardCapture}
                            onKeyDown={stopShopeeKeyboardCapture}
                            onKeyDownCapture={stopShopeeKeyboardCapture}
                            onKeyUp={stopShopeeKeyboardCapture}
                            onKeyUpCapture={stopShopeeKeyboardCapture}
                            onInput={stopShopeeKeyboardCapture}
                            onInputCapture={stopShopeeKeyboardCapture}
                            onChange={(e) =>
                              setImprovementText((prev) => {
                                persistentImprovementText.set(
                                  getImprovementKey(state.buyerId, state.suggestionsKey, sug.stance),
                                  e.currentTarget.value,
                                );
                                return {
                                  ...prev,
                                  [sug.stance]: e.currentTarget.value,
                                };
                              })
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
