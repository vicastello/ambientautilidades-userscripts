/**
 * Volt — Suggestion generation orchestrator.
 *
 * Classifica o intent da última mensagem do comprador → escolhe stance
 * triplet adequado (greeting / product_inquiry / yes_no_question / specs /
 * image / complaint / confused / open_question / fallback) → dispara uma
 * chamada batch que retorna as 3 variações desse intent.
 *
 * Substitui o antigo "always positiva/negativa/alternativa" que alucinava
 * "infelizmente não temos" quando o comprador só compartilhava um card.
 */

import { sendMessage } from '@/shared/messages';
import { storage } from '@/shared/storage';
import type { ChatResponse } from '@/shared/types';
import { panelStore, type Suggestion } from '../state/panelStore';
import {
  buildBatchPromptMessages,
  classifyIntent,
  getStancesForIntent,
  parseBatchResponse,
  productShortMention,
  suggestionKey,
  type AttendantGender,
} from './buildPrompt';
import { buildSuggestionTrainingContext } from './trainingContext';

interface GenerateOptions {
  force?: boolean;
  cacheOnly?: boolean;
}

/**
 * In-memory cache: buyer turn + visible order/product context + UI prefs
 * → final suggestions.
 *
 * Hits when the seller switches tabs back to the same buyer, toggles the
 * panel collapsed, or re-opens the chat without the buyer having sent a new
 * message. Instant render, zero credits, zero network.
 *
 * TTL kept short (5min) because the seller might tweak length/emojis after
 * suggestions land — we want fresh outputs when prefs change. The cache
 * is intentionally per-tab (no persistence) so an unused suggestion never
 * "leaks" across browser sessions.
 */
const SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const SUGGEST_CACHE_MAX = 30;
interface CachedSuggestions {
  at: number;
  data: Suggestion[];
}
const suggestCache = new Map<string, CachedSuggestions>();
let suggestionRequestSeq = 0;
const activeRequestBySignature = new Map<string, number>();

function logSuggest(event: string, details?: Record<string, unknown>): void {
  try {
    // Avoid logging buyer ids or message text; timing/status is enough for diagnostics.
    console.info('[Volt] suggest', event, details ?? {});
  } catch {
    /* swallow */
  }
}

function cacheKey(
  buyerId: string,
  convKey: string,
  tone: string,
  length: string,
  useEmojis: boolean,
  gender: string,
  custom: string | undefined,
): string {
  return [buyerId, convKey, tone, length, useEmojis ? 'e1' : 'e0', gender, custom ?? ''].join('|');
}

function readCache(key: string): Suggestion[] | null {
  const hit = suggestCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > SUGGEST_CACHE_TTL_MS) {
    suggestCache.delete(key);
    return null;
  }
  return hit.data;
}

function writeCache(key: string, data: Suggestion[]): void {
  suggestCache.set(key, { at: Date.now(), data });
  if (suggestCache.size > SUGGEST_CACHE_MAX) {
    // Drop the oldest insert — Map preserves insertion order.
    const firstKey = suggestCache.keys().next().value;
    if (firstKey) suggestCache.delete(firstKey);
  }
}

function personalizeGenericProductReference(text: string, mention: string): string {
  if (!mention) return text;
  const deMention =
    mention.startsWith('os ')
      ? `dos ${mention.slice(3)}`
      : mention.startsWith('as ')
        ? `das ${mention.slice(3)}`
        : mention.startsWith('o ')
          ? `do ${mention.slice(2)}`
          : mention.startsWith('a ')
            ? `da ${mention.slice(2)}`
            : `de ${mention}`;
  return text
    .replace(/\bsobre esse produto\b/gi, `sobre ${mention}`)
    .replace(/\bsobre o produto\b/gi, `sobre ${mention}`)
    .replace(/\bdesse produto\b/gi, deMention)
    .replace(/\bdeste produto\b/gi, deMention);
}

export async function generateSuggestions(opts: GenerateOptions = {}): Promise<void> {
  const s = panelStore.getState();
  if (!s.buyerId) return;
  const startedAt = Date.now();

  const targetBuyerId = s.buyerId;
  const key = suggestionKey(s.scraped, s.product, s.order);
  const targetTone = s.tone;
  const targetLength = s.length;
  const targetFidelity = s.fidelity;
  const targetCustomInstruction = s.customInstruction;
  const targetUseEmojis = s.useEmojis;
  const targetSignature = [
    targetBuyerId,
    key,
    targetTone,
    targetLength,
    targetFidelity,
    targetCustomInstruction,
    targetUseEmojis ? 'e1' : 'e0',
  ].join('|');

  const isCurrentConversation = (requestId?: number): boolean => {
    const current = panelStore.getState();
    if (
      requestId !== undefined &&
      activeRequestBySignature.get(targetSignature) !== requestId
    ) {
      return false;
    }
    if (current.buyerId !== targetBuyerId) return false;
    return (
      suggestionKey(current.scraped, current.product, current.order) === key &&
      current.tone === targetTone &&
      current.length === targetLength &&
      current.fidelity === targetFidelity &&
      current.customInstruction === targetCustomInstruction &&
      current.useEmojis === targetUseEmojis
    );
  };

  if (!opts.force) {
    if (
      !s.suggestionsLoading &&
      s.suggestions.length > 0 &&
      s.suggestionsBuyerId === targetBuyerId &&
      s.suggestionsKey === key
    ) {
      return;
    }
    if (
      s.suggestionsLoading &&
      s.suggestionsBuyerId === targetBuyerId &&
      s.suggestionsKey === key
    ) {
      return;
    }
  }

  // Read attendant gender (settings page); useEmojis stays in panelStore (toolbar).
  let gender: AttendantGender = 'neutro';
  try {
    const stored = await storage.get('voltAttendantGender');
    if (stored === 'masculino' || stored === 'feminino') gender = stored;
  } catch {
    /* swallow */
  }
  if (!isCurrentConversation()) return;
  const useEmojis = targetUseEmojis;

  // Classify intent + pick stance triplet for this conversation type.
  const intent = classifyIntent(s.scraped, !!s.product);
  const stances = getStancesForIntent(intent);
  const shortProductName = productShortMention(s.product, s.order);

  // ---- Cache hit: instant render, zero network ----
  const ck = cacheKey(
    targetBuyerId,
    key,
    targetTone,
    targetLength,
    useEmojis,
    gender,
    targetCustomInstruction,
  );
  if (!opts.force) {
    const cached = readCache(ck);
    if (cached) {
      if (!isCurrentConversation()) return;
      logSuggest('cache_hit', { count: cached.length });
      panelStore.patch({
        suggestions: cached,
        suggestionsLoading: false,
        suggestionsError: null,
        suggestionsErrorCode: null,
        suggestionsBuyerId: targetBuyerId,
        suggestionsKey: key,
      });
      return;
    }
  }
  if (opts.cacheOnly) return;

  const requestId = ++suggestionRequestSeq;
  activeRequestBySignature.set(targetSignature, requestId);
  logSuggest('start', { requestId, force: Boolean(opts.force), intent });

  // Pre-allocate placeholder slots so the deck can render skeleton bubbles
  // with the correct labels for the detected intent — and fill them as
  // each generation lands (progressive UX).
  const placeholders: Suggestion[] = stances.map((st) => ({
    stance: st.value,
    label: st.label,
    subtitle: st.subtitle,
    emoji: st.emoji,
    text: '', // empty text → bubble renders skeletons
    creditsRemaining: panelStore.getState().user?.credits ?? 0,
  }));

  panelStore.patch({
    suggestionsLoading: true,
    suggestionsError: null,
    suggestionsErrorCode: null,
    suggestionsBuyerId: targetBuyerId,
    suggestionsKey: key,
    suggestions: placeholders,
  });

  const baseArgs = {
    scraped: s.scraped,
    product: s.product,
    order: s.order,
    buyerName: s.buyerName,
    customInstruction: targetCustomInstruction,
    gender,
    length: targetLength,
    useEmojis,
    intent,
  };

  // Stances that should also trigger Shopee's "Falar com a Shopee" button
  // after the user clicks "Enviar agora" — refunds + transport issues.
  const SHOPEE_TRIGGER_STANCES = new Set(['redirect_now', 'redirect_apologetic']);

  // SINGLE batched call: one prompt → JSON with 3 stances → ~3x faster +
  // ~3x cheaper than firing 3 parallel chat:complete requests.
  //
  // Uses the dedicated /chat/suggest endpoint which:
  //   - skips the backend's history/few-shot DB SELECTs (we already
  //     ship the full convo here, in `messages`)
  //   - defers credits debit to fire-and-forget (response returns
  //     immediately after OpenAI finishes)
  //   - forces OpenAI into JSON mode + capped output tokens
  // Falls back to /chat/completions automatically on older backend deploys.
  const suggestionContext = buildSuggestionTrainingContext('batch');
  const messages = buildBatchPromptMessages({ ...baseArgs, stances });
  try {
    const res = (await sendMessage({
      type: 'chat:suggest',
      payload: {
        buyerId: targetBuyerId,
        messages,
        tone: targetTone,
        length: targetLength,
        fidelity: targetFidelity,
        suggestionContext,
      },
    })) as ChatResponse;
    if (!isCurrentConversation(requestId)) return;

    const parsed = parseBatchResponse(res.content);
    const final: Suggestion[] = stances.map((stMeta) => {
      const text = parsed.get(stMeta.value);
      const rawText = text ?? (stMeta === stances[0] && parsed.size === 0 ? res.content : '');
      return {
        stance: stMeta.value,
        label: stMeta.label,
        subtitle: stMeta.subtitle,
        emoji: stMeta.emoji,
        // Fallback: if parsing failed for this stance, show raw content
        // (only first stance gets it) — better than empty bubble.
        text: personalizeGenericProductReference(rawText, shortProductName),
        creditsRemaining: res.creditsRemaining,
        context: { ...suggestionContext, selectedStance: stMeta.value },
        triggerShopeeContact: SHOPEE_TRIGGER_STANCES.has(stMeta.value),
      };
    }).filter((sug) => sug.text.trim().length > 0);

    if (final.length === 0) {
      throw new Error('A Volt recebeu uma resposta vazia da IA. Tente gerar novamente.');
    }

    panelStore.patch({
      suggestions: final,
      suggestionsLoading: false,
    });
    logSuggest('success', {
      requestId,
      count: final.length,
      latencyMs: Date.now() - startedAt,
      backendLatencyMs: (res as ChatResponse & { latencyMs?: number }).latencyMs,
    });

    // Cache the final triplet so re-opens / tab switches render instantly
    // until either the convo/order context changes (different suggestionKey)
    // or the seller toggles a UI knob (different cacheKey).
    if (final.some((sg) => sg.text)) {
      writeCache(ck, final);
    }

    const u = panelStore.getState().user;
    if (u) panelStore.set('user', { ...u, credits: res.creditsRemaining });
  } catch (err) {
    if (!isCurrentConversation(requestId)) return;
    const message = err instanceof Error ? err.message : 'Falha ao gerar sugestões.';
    const code = (err as Error & { code?: string })?.code ?? null;
    logSuggest('error', { requestId, code, latencyMs: Date.now() - startedAt, message });
    panelStore.patch({
      suggestions: [],
      suggestionsLoading: false,
      suggestionsError: message,
      suggestionsErrorCode: code,
    });
  } finally {
    if (activeRequestBySignature.get(targetSignature) === requestId) {
      activeRequestBySignature.delete(targetSignature);
    }
  }
}
