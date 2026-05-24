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
import type {
  ChatMediaAttachment,
  ChatResponse,
  SuggestionTrainingContext,
} from '@/shared/types';
import { panelStore, type PanelState, type Suggestion } from '../state/panelStore';
import {
  buildBatchPromptMessages,
  classifyIntent,
  conversationSubjectShortMention,
  extractKnownBuyerFacts,
  getStancesForIntent,
  getSellerDraftStances,
  parseBatchResponse,
  SELLER_DRAFT_REWRITE_FIDELITY,
  suggestionKey,
  type AttendantGender,
  type Intent,
  type KnownBuyerFacts,
} from './buildPrompt';
import { buildSuggestionTrainingContext } from './trainingContext';
import { assessContextReadiness, type ContextReadiness } from './contextReadiness';
import * as shopee from '../dom/shopee';
import type { ChatSnapshot } from '../dom/shopee';
import { buildHighConfidenceLocalSuggestions } from './localSuggestions';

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
const SUGGEST_CACHE_SCHEMA = 'local-guardrails-v1';
const MAX_SUGGESTION_MEDIA_ATTACHMENTS = 2;
interface CachedSuggestions {
  at: number;
  data: Suggestion[];
}
const suggestCache = new Map<string, CachedSuggestions>();
let suggestionRequestSeq = 0;
const activeRequestBySignature = new Map<string, number>();

interface SuggestionDiagnosticEntry {
  version: 1;
  event: string;
  at: string;
  details: Record<string, unknown>;
}

type VoltDiagnosticsWindow = Window &
  typeof globalThis & {
    __VOLT_LAST_SUGGESTION_DEBUG?: SuggestionDiagnosticEntry;
    __VOLT_SUGGESTION_DEBUG_HISTORY?: SuggestionDiagnosticEntry[];
  };

function stateKey(state: PanelState): string {
  return suggestionKey(state.scraped, state.product, state.order);
}

function liveSnapshotKey(snapshot: ChatSnapshot): string {
  return suggestionKey(snapshot.messages, snapshot.product, snapshot.order);
}

export function buildMediaAttachmentsForSuggestion(
  scraped: PanelState['scraped'],
  now = new Date(),
): ChatMediaAttachment[] {
  const out: ChatMediaAttachment[] = [];
  const seen = new Set<string>();
  const capturedAt = now.toISOString();
  for (let i = scraped.length - 1; i >= 0; i -= 1) {
    const message = scraped[i];
    if (!message || message.role !== 'buyer' || !message.images?.length) continue;
    const noteText = message.text && !/^\[\d* ?imagens? enviadas?\]$/i.test(message.text)
      ? message.text
      : 'mídia enviada pelo comprador no chat Shopee';
    for (const rawUrl of message.images) {
      if (out.length >= MAX_SUGGESTION_MEDIA_ATTACHMENTS) return out;
      const url = rawUrl?.trim();
      if (!url || seen.has(url)) continue;
      if (!/^https?:\/\//i.test(url) && !/^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(url)) {
        continue;
      }
      seen.add(url);
      out.push({
        id: `${message.fingerprint ?? `msg_${i}`}_${out.length}`,
        kind: 'image',
        source: 'shopee_chat',
        ...(url.startsWith('data:image/') ? { dataUrl: url } : { url }),
        note: noteText.slice(0, 220),
        capturedAt,
      });
    }
  }
  return out;
}

function syncLiveSnapshotForBuyer(expectedBuyerId: string): {
  state: PanelState;
  changed: boolean;
} {
  let current = panelStore.getState();
  try {
    const live = shopee.getSnapshot();
    if (!live.buyerId || live.buyerId !== expectedBuyerId) {
      return { state: current, changed: false };
    }
    const currentKey = stateKey(current);
    const liveKey = liveSnapshotKey(live);
    const changed =
      currentKey !== liveKey ||
      current.scraped.length !== live.messages.length ||
      (current.product?.title ?? '') !== (live.product?.title ?? '') ||
      (current.order?.status ?? '') !== (live.order?.status ?? '');
    if (!changed) return { state: current, changed: false };
    panelStore.setBuyer({
      buyerId: live.buyerId,
      buyerName: live.buyerName,
      scraped: live.messages,
      product: live.product,
      order: live.order,
    });
    current = panelStore.getState();
    return { state: current, changed: true };
  } catch {
    return { state: current, changed: false };
  }
}

const VARIATION_PROFILES = [
  'mais consultiva: soe como atendente que orienta com calma, sem frase pronta',
  'mais conversacional: frases curtas, naturais e próximas, como chat real',
  'mais acolhedora: abertura calorosa e fechamento leve, sem ficar meloso',
  'mais objetiva-com-humano: direta, mas com contexto específico e sem secura',
  'mais prática: foco no próximo passo útil, com pergunta diferente das anteriores',
] as const;

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function hashDiagnosticValue(value: string | null | undefined): string | null {
  const normalized = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  return `h_${hashString(normalized).toString(36)}`;
}

function summarizeSuggestionContextForDiagnostics(
  context: SuggestionTrainingContext | null | undefined,
): Record<string, unknown> {
  const snapshot = context?.contextSnapshot;
  const quality = snapshot?.quality;
  return {
    contextSnapshotId: snapshot?.id ?? null,
    conversationKeyHash: hashDiagnosticValue(context?.conversationKey),
    intent: context?.intent ?? null,
    selectedStance: context?.selectedStance ?? null,
    subjectSource: snapshot?.subject?.source ?? null,
    subjectHash: hashDiagnosticValue(snapshot?.subject?.title),
    subjectConfidence: snapshot?.subject?.confidence ?? null,
    lastBuyerKind: snapshot?.lastBuyerMessage?.kind ?? null,
    lastBuyerHash: hashDiagnosticValue(snapshot?.lastBuyerMessage?.text),
    currentBuyerTurnHash: hashDiagnosticValue(snapshot?.currentBuyerTurn?.text),
    messageCount: snapshot?.messageCount ?? 0,
    buyerMessageCount: snapshot?.buyerMessageCount ?? 0,
    sellerMessageCount: snapshot?.sellerMessageCount ?? 0,
    qualityStatus: quality?.status ?? null,
    qualityScore: quality?.score ?? null,
    blockers: quality?.blockers ?? [],
    warnings: [...(quality?.warnings ?? []), ...(snapshot?.warnings ?? [])],
    activeProductHash: hashDiagnosticValue(snapshot?.sources?.activeProductTitle),
    recentSubjectHash: hashDiagnosticValue(snapshot?.sources?.recentSubjectTitle),
    orderItemHash: hashDiagnosticValue(snapshot?.sources?.orderItemTitle),
    orderStatus: snapshot?.sources?.orderStatus ?? null,
    orderIdHash: hashDiagnosticValue(snapshot?.sources?.orderId),
  };
}

function shouldHashDiagnosticKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    normalized.includes('message') ||
    normalized.includes('messages') ||
    normalized.includes('text') ||
    normalized.includes('content') ||
    normalized.includes('email') ||
    normalized.includes('token') ||
    normalized.includes('payload') ||
    normalized.includes('raw') ||
    normalized.includes('draft') ||
    normalized.includes('instruction') ||
    normalized === 'buyerid' ||
    normalized === 'buyername' ||
    normalized === 'clientrequestid'
  );
}

function sanitizeDiagnosticValue(key: string, value: unknown, depth = 0): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value ?? null;
  }
  if (typeof value === 'string') {
    if (shouldHashDiagnosticKey(key)) return hashDiagnosticValue(value);
    return value.length > 160 ? `${value.slice(0, 157)}...` : value;
  }
  if (Array.isArray(value)) {
    return value
      .slice(0, 20)
      .map((item, index) => sanitizeDiagnosticValue(`${key}.${index}`, item, depth + 1));
  }
  if (typeof value === 'object') {
    if (depth > 4) return '[object]';
    const sanitized: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      const safeKey =
        typeof childValue === 'string' && shouldHashDiagnosticKey(childKey)
          ? `${childKey}Hash`
          : childKey;
      sanitized[safeKey] = sanitizeDiagnosticValue(childKey, childValue, depth + 1);
    }
    return sanitized;
  }
  return String(value);
}

function sanitizeDiagnosticDetails(
  details: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!details) return {};
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    const safeKey =
      typeof value === 'string' && shouldHashDiagnosticKey(key) ? `${key}Hash` : key;
    sanitized[safeKey] = sanitizeDiagnosticValue(key, value);
  }
  return sanitized;
}

function publishSuggestionDiagnostics(
  event: string,
  details: Record<string, unknown> = {},
): void {
  try {
    const w = window as VoltDiagnosticsWindow;
    const entry: SuggestionDiagnosticEntry = {
      version: 1,
      event,
      at: new Date().toISOString(),
      details,
    };
    const history = Array.isArray(w.__VOLT_SUGGESTION_DEBUG_HISTORY)
      ? w.__VOLT_SUGGESTION_DEBUG_HISTORY
      : [];
    history.push(entry);
    w.__VOLT_SUGGESTION_DEBUG_HISTORY = history.slice(-20);
    w.__VOLT_LAST_SUGGESTION_DEBUG = entry;
  } catch {
    /* diagnostics are best-effort */
  }
}

function pickVariationProfile(params: {
  key: string;
  intent: Intent;
  force?: boolean;
  customInstruction?: string;
}): string {
  const salt = params.force
    ? `${Date.now()}|${Math.random()}|${suggestionRequestSeq}`
    : params.key;
  const index = hashString(
    `${params.intent}|${params.customInstruction ?? ''}|${salt}`,
  ) % VARIATION_PROFILES.length;
  return VARIATION_PROFILES[index];
}

function logSuggest(event: string, details?: Record<string, unknown>): void {
  const safeDetails = sanitizeDiagnosticDetails(details);
  publishSuggestionDiagnostics(event, safeDetails);
  try {
    // Avoid logging buyer ids or message text; timing/status is enough for diagnostics.
    console.info('[Volt] suggest', event, safeDetails);
  } catch {
    /* swallow */
  }
}

function contextNotReadyMessage(readiness: ContextReadiness): string {
  if (readiness.blockers.includes('seller_already_replied')) {
    return 'A Volt detectou que a loja já respondeu depois da última mensagem do cliente. Digite um rascunho no campo da Volt se quiser aprimorar uma nova resposta.';
  }
  return `${readiness.summary} Tente novamente em alguns segundos.`;
}

function cacheKey(
  buyerId: string,
  convKey: string,
  tone: string,
  length: string,
  fidelity: number,
  useEmojis: boolean,
  gender: string,
  custom: string | undefined,
): string {
  return [
    SUGGEST_CACHE_SCHEMA,
    buyerId,
    convKey,
    tone,
    length,
    fidelity.toFixed(2),
    useEmojis ? 'e1' : 'e0',
    gender,
    custom ?? '',
  ].join('|');
}

function buildSuggestClientRequestId(params: {
  buyerId: string;
  convKey: string;
  tone: string;
  length: string;
  fidelity: number;
  useEmojis: boolean;
  gender: string;
  customInstruction?: string;
  stances: readonly { value: string }[];
  contextSnapshotId?: string;
  force?: boolean;
  requestId: number;
}): string {
  const seed = [
    SUGGEST_CACHE_SCHEMA,
    params.buyerId,
    params.convKey,
    params.tone,
    params.length,
    params.fidelity.toFixed(2),
    params.useEmojis ? 'e1' : 'e0',
    params.gender,
    params.customInstruction ?? '',
    params.stances.map((stance) => stance.value).join(','),
    params.contextSnapshotId ?? '',
  ].join('\u001f');
  const buyerHash = hashString(params.buyerId).toString(36);
  const seedHash = [
    hashString(seed).toString(36),
    hashString([...seed].reverse().join('')).toString(36),
  ].join('');
  const mode = params.force ? `manual-${params.requestId}` : 'auto';
  return [
    'volt-suggest',
    mode,
    buyerHash,
    params.contextSnapshotId ?? 'noctx',
    seedHash,
  ]
    .join(':')
    .slice(0, 180);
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

function cachedSuggestionsMatchStances(
  cached: Suggestion[],
  stances: readonly { value: string }[],
): boolean {
  if (cached.length === 0) return false;
  const expected = new Set(stances.map((stance) => stance.value));
  return cached.every((suggestion) => expected.has(suggestion.stance));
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

function applyKnownBuyerFacts(text: string, facts: KnownBuyerFacts): string {
  let out = text;
  if (facts.parts.includes('pezinho')) {
    out = out
      .replace(
        /\b(?:me fala|pode me dizer|pode me confirmar|você pode me dizer|você pode confirmar)[^.?!]*(?:qual parte|qual peça)[^.?!]*[.?!]?/gi,
        'Como você comentou que foi o pezinho, vou verificar essa peça para você.',
      )
      .replace(
        /\b(?:para eu|pra eu|vou te ajudar a|te ajuda a)[^.?!]*(?:qual parte|qual peça)[^.?!]*[.?!]?/gi,
        'Como você comentou que foi o pezinho, vou verificar essa peça para você.',
      )
      .replace(
        /\bPode me confirmar se é o pezinho, a rodinha ou o encaixe de uma bandeja\?/gi,
        'Como você comentou que foi o pezinho, se puder me envie uma foto rápida para eu conferir o modelo certo.',
      )
      .replace(
        /\bqual parte você teve dificuldade: encaixes, rodinhas ou alguma bandeja\?/gi,
        'como foi o pezinho que quebrou, se puder me envie uma foto rápida para eu conferir o modelo certo.',
      );
  }
  if (facts.colors.includes('marrom')) {
    out = out
      .replace(
        /\b(?:pode me confirmar|me confirma|confirma pra mim)[^.?!]*\bmarrom\b[^.?!]*[.?!]?/gi,
        'Como você já informou que é marrom, vou usar essa cor para confirmar a peça certa.',
      )
      .replace(/\bse a cor marrom é a que está faltando\b/gi, 'a peça marrom que está faltando');
  }
  return out.replace(/\s+/g, ' ').trim();
}

function fallbackTextsForIntent(
  intent: Intent,
  productMention: string,
  facts: KnownBuyerFacts,
  useEmojis: boolean,
): string[] {
  const item = productMention || 'esse produto';
  const smile = useEmojis ? ' 😊' : '';
  if (intent === 'gratitude') {
    return [
      `De nada! Se precisar de qualquer coisa, sigo à disposição.${smile}`,
      'Imagina! Qualquer dúvida que surgir, é só me chamar.',
      'Por nada! Ficamos à disposição para ajudar no que precisar.',
    ];
  }
  if (intent === 'acknowledgement') {
    return [
      `Perfeito, qualquer coisa estamos à disposição.${smile}`,
      'Combinado. Se precisar de mais alguma coisa, é só chamar.',
      'Tá bom, seguimos à disposição para ajudar no que precisar.',
    ];
  }
  if (intent === 'product_card_only') {
    return [
      `Oi, boa noite! Me fala qual é sua dúvida sobre ${item} que eu te ajudo.`,
      `Posso te orientar sobre medidas, detalhes ou uso de ${item}. Qual ponto você quer ver primeiro?`,
      `Fico à disposição pra te orientar sobre ${item}. Me conta o que você quer confirmar que eu te ajudo com calma.${smile}`,
    ];
  }
  if (intent === 'product_usage' && facts.parts.includes('pezinho')) {
    return [
      `Oi! Entendi que o pezinho quebrou na montagem. Vou verificar se temos essa peça avulsa para ${item} e te retorno com o próximo passo.`,
      `Poxa, sinto muito pela quebra na montagem. Como você mencionou o pezinho, se puder me enviar uma foto rápida eu confirmo o modelo certo para reposição.`,
      `Claro, vou checar a peça avulsa do pezinho para ${item}. Assim que confirmar a disponibilidade, te aviso por aqui.`,
    ];
  }
  if (intent === 'product_usage' && facts.parts.includes('pratinho')) {
    const color = facts.colors.includes('marrom') ? ' marrom' : '';
    return [
      `Oi! O pratinho das floreiras anti-dengue fica embaixo do vaso, não dentro. Vou verificar o pratinho${color} avulso e te envio o link se estiver disponível.`,
      `Entendi sua dúvida. O uso correto é com o pratinho embaixo do vaso. Sobre o pratinho${color} que faltou, vou checar a peça avulsa e já te retorno.`,
      `Obrigada por explicar. Vou confirmar a reposição do pratinho${color} para ${item} e te passo o caminho certo para comprar separado.`,
    ];
  }
  if (intent === 'complaint') {
    return [
      `Sinto muito pelo transtorno com ${item}. Pode me enviar uma foto ou vídeo curto do problema para eu avaliar e te orientar com a solução certa?`,
      `Entendi o problema e peço desculpas pelo incômodo. Vou verificar com a equipe e te retorno com o próximo passo para resolver.`,
      `Vamos tentar resolver pela loja primeiro. Me envie um vídeo curto mostrando o defeito para eu confirmar o encaixe e te passar a melhor orientação.`,
    ];
  }
  if (intent === 'delivery_issue') {
    const sad = useEmojis ? ' 😔' : '';
    return [
      `Sinto muito pela demora na entrega${sad} Você pode acompanhar pelo app em Meus Pedidos > selecione esse pedido > Ver detalhes/Rastrear entrega. Nós não temos contato direto com a transportadora, então vou enviar abaixo o botão para falar direto com o suporte da Shopee.`,
      `Entendo a sua preocupação com esse atraso. A entrega e o rastreio ficam com a logística da Shopee, e a loja não consegue contato direto com a transportadora. Vou enviar o botão do suporte da Shopee abaixo para verificarem o pedido com você.`,
      `Poxa, sinto muito pela espera. Como não temos acesso direto à transportadora, o melhor é acompanhar o rastreio pelo app e falar com o suporte da Shopee. Vou enviar o botão de contato direto abaixo.`,
    ];
  }
  if (intent === 'shopee_redirect') {
    const sad = useEmojis ? ' 😔' : '';
    return [
      `Poxa, sinto muito que o produto tenha chegado quebrado${sad} Esse tipo de avaria costuma ser tratado como transporte/logística pela Shopee. Pelo app, você pode ir em Meus Pedidos > selecionar esse pedido > Solicitar devolução. Também vou te direcionar com o suporte da Shopee agora pelo chat.`,
      `Sinto muito pelo transtorno. Como o produto chegou avariado no transporte, o caminho correto é abrir a solicitação pelo app da Shopee em Meus Pedidos > selecionar o pedido > Solicitar devolução.`,
      `Entendo sua chateação e sinto muito por isso${sad} Quando o produto chega quebrado, a Shopee acompanha pelo fluxo de transporte. Você pode solicitar a devolução pelo app em Meus Pedidos > selecionar esse pedido > Solicitar devolução, e eu também vou conectar você com o suporte da Shopee agora.`,
    ];
  }
  if (intent === 'repeat_customer') {
    return [
      'Oi! Que bom ver você de novo por aqui. Vou checar o retorno pendente e já te aviso, tá?',
      'Obrigada por comprar novamente com a gente. Vou verificar essa situação agora e te retorno com um posicionamento claro.',
      'Pode deixar, vou acompanhar o retorno pendente e te passo o próximo passo assim que confirmar.',
    ];
  }
  if (intent === 'payment_confirmation') {
    return [
      'Bom dia! Obrigada por avisar. Vou conferir aqui se o pagamento já constou/aprovou no sistema da Shopee e te retorno com o próximo passo.',
      'Entendi, obrigada pelo aviso. A Shopee faz a validação do pagamento; assim que aparecer aprovado aqui, o pedido segue para separação.',
      'Pode deixar, vou acompanhar por aqui. Se a Shopee ainda estiver atualizando o pagamento, assim que constar no sistema eu te aviso.',
    ];
  }
  if (intent === 'order_preference') {
    const color = facts.colors[0];
    const quantity = facts.quantities[0];
    const preference = [quantity ? `${quantity} unidade${quantity === '1' ? '' : 's'}` : '', color ? `na cor ${color}` : '']
      .filter(Boolean)
      .join(' ');
    if (preference) {
      return [
        `Pode deixar, vamos separar ${preference} para o seu pedido. Se houver qualquer impedimento antes do envio, te aviso por aqui.${smile}`,
        `Entendi certinho: ${preference}. Vou deixar essa preferência considerada na separação do pedido.`,
        `Combinado, vamos cuidar para seguir com ${preference}. Caso não seja possível separar assim, avisamos antes de enviar.`,
      ];
    }
    return [
      `Oi! Vou verificar a separação do seu pedido e tentar priorizar o envio por aqui.${smile}`,
      'Pode deixar, vou checar com a expedição como está a separação do pedido e te retorno por aqui.',
      'Entendi a sua preocupação. Vou acompanhar a separação do pedido e, se houver qualquer impedimento antes do envio, te aviso.',
    ];
  }
  if (intent === 'order_delivered_confirmation') {
    return [
      `Que bom que chegou! Obrigada por avisar. Se precisar de algo mais, estamos à disposição.${smile}`,
      'Fico feliz que o pedido tenha chegado certinho. Qualquer coisa que precisar, é só chamar.',
      'Perfeito, obrigada pelo retorno. Seguimos à disposição se precisar de mais alguma coisa.',
    ];
  }
  if (facts.colors.length && (intent === 'fallback' || intent === 'open_question' || intent === 'specs_question')) {
    const color = facts.colors[0];
    return [
      `Pode deixar, vamos seguir com a cor ${color}. Se houver qualquer problema com essa cor, te aviso antes de enviar; não vamos mandar aleatória.${smile}`,
      `Entendi certinho: é para enviar na cor ${color}. Vou deixar essa preferência considerada no pedido e, se tiver alguma indisponibilidade, aviso você antes.`,
      `Combinado, vamos cuidar para seguir com a cor ${color}. Caso não seja possível separar nessa cor, te chamamos antes de qualquer envio.`,
    ];
  }
  return [
    `Oi! Entendi. Vou verificar isso para te orientar corretamente sobre ${item}.`,
    `Claro, me manda só o detalhe que falta para eu te ajudar com mais precisão.`,
    `Vou checar aqui e te retorno com a melhor orientação para esse caso.`,
  ];
}

function buildFallbackSuggestions(params: {
  stances: readonly { value: string; label: string; subtitle: string; emoji: string }[];
  intent: Intent;
  productMention: string;
  knownBuyerFacts: KnownBuyerFacts;
  useEmojis: boolean;
  creditsRemaining: number;
  context: ReturnType<typeof buildSuggestionTrainingContext>;
}): Suggestion[] {
  const texts = fallbackTextsForIntent(
    params.intent,
    params.productMention,
    params.knownBuyerFacts,
    params.useEmojis,
  );
  return params.stances.map((st, index) => ({
    stance: st.value,
    label: st.label,
    subtitle: st.subtitle,
    emoji: st.emoji,
    text: applyKnownBuyerFacts(
      personalizeGenericProductReference(texts[index] ?? texts[0] ?? '', params.productMention),
      params.knownBuyerFacts,
    ),
    creditsRemaining: params.creditsRemaining,
    context: { ...params.context, selectedStance: st.value },
    triggerShopeeContact: false,
  })).filter((sug) => sug.text.trim().length > 0);
}

export async function generateSuggestions(opts: GenerateOptions = {}): Promise<void> {
  let s = panelStore.getState();
  if (!s.buyerId) return;
  const startedAt = Date.now();

  const targetBuyerId = s.buyerId;
  const initialSync = syncLiveSnapshotForBuyer(targetBuyerId);
  s = initialSync.state;
  if (s.buyerId !== targetBuyerId) return;
  const key = stateKey(s);
  const targetTone = s.tone;
  const targetLength = s.length;
  const targetFidelity = s.fidelity;
  const targetCustomInstruction = s.customInstruction;
  const hasCustomDraft = targetCustomInstruction.trim().length > 0;
  const readiness = assessContextReadiness(s, {
    allowSellerDraft: hasCustomDraft,
  });
  if (!readiness.ready) {
    logSuggest('context_not_ready', {
      status: readiness.status,
      score: readiness.score,
      blockers: readiness.blockers,
      warnings: readiness.warnings,
      cacheOnly: Boolean(opts.cacheOnly),
    });
    if (!opts.cacheOnly) {
      panelStore.patch({
        suggestions: [],
        suggestionsLoading: false,
        suggestionsError: contextNotReadyMessage(readiness),
        suggestionsErrorCode: 'context_not_ready',
        suggestionsBuyerId: targetBuyerId,
        suggestionsKey: key,
      });
    }
    return;
  }
  const effectiveFidelity = hasCustomDraft
    ? SELLER_DRAFT_REWRITE_FIDELITY
    : Math.min(targetFidelity, 0.6);
  const targetUseEmojis = s.useEmojis;
  const targetSignature = [
    targetBuyerId,
    key,
    targetTone,
    targetLength,
    effectiveFidelity,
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
      stateKey(current) === key &&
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
  const intent = classifyIntent(s.scraped, !!s.product, s.order);
  const stances = hasCustomDraft ? getSellerDraftStances() : getStancesForIntent(intent);
  const shortProductName = conversationSubjectShortMention(s.scraped, s.product, s.order);
  const knownBuyerFacts = extractKnownBuyerFacts(s.scraped);
  const variationProfile = pickVariationProfile({
    key,
    intent,
    force: opts.force,
    customInstruction: targetCustomInstruction,
  });

  // ---- Cache hit: instant render, zero network ----
  const ck = cacheKey(
    targetBuyerId,
    key,
    targetTone,
    targetLength,
    effectiveFidelity,
    useEmojis,
    gender,
    targetCustomInstruction,
  );
  if (!opts.force) {
    const cached = readCache(ck);
    if (cached) {
      if (!cachedSuggestionsMatchStances(cached, stances)) {
        suggestCache.delete(ck);
        logSuggest('cache_stale_stance_set', {
          cached: cached.map((suggestion) => suggestion.stance),
          expected: stances.map((stance) => stance.value),
          intent,
        });
      } else {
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
  }
  if (opts.cacheOnly) return;

  const local = buildHighConfidenceLocalSuggestions({
    scraped: s.scraped,
    product: s.product,
    order: s.order,
    intent,
    stances,
    customInstruction: targetCustomInstruction,
    knownBuyerFacts,
    useEmojis,
    forceSeed: opts.force ? Date.now() + suggestionRequestSeq : hashString(key),
  });
  if (local) {
    const localContext = buildSuggestionTrainingContext('batch');
    const final: Suggestion[] = local.suggestions.map((suggestion) => ({
      ...suggestion,
      creditsRemaining: panelStore.getState().user?.credits ?? 0,
      context: { ...localContext, selectedStance: suggestion.stance },
      debug: {
        analysisPlan: {
          action: 'needs_clarification' as const,
          last_buyer_meaning: `Atalho local de alta confiança: ${local.reason}`,
          facts_to_use: [],
          forbidden_topics: [],
          safe_next_step: 'Responder com template local validado antes de chamar a IA.',
          confidence: 1,
        },
        contextSnapshot: localContext.contextSnapshot,
      },
    }));
    logSuggest('local_guardrail', {
      reason: local.reason,
      count: final.length,
      force: Boolean(opts.force),
      context: summarizeSuggestionContextForDiagnostics(localContext),
    });
    if (!isCurrentConversation()) return;
    writeCache(ck, final);
    panelStore.patch({
      suggestions: final,
      suggestionsLoading: false,
      suggestionsError: null,
      suggestionsErrorCode: null,
      suggestionsBuyerId: targetBuyerId,
      suggestionsKey: key,
    });
    return;
  }

  const requestId = ++suggestionRequestSeq;
  activeRequestBySignature.set(targetSignature, requestId);
  logSuggest('start', {
    requestId,
    force: Boolean(opts.force),
    intent,
    variationProfile,
  });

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
    variationProfile,
  };

  // Stances that should also trigger Shopee's "Falar com a Shopee" button
  // after the user clicks "Enviar agora" — return flow or explicit delivery support.
  const SHOPEE_TRIGGER_STANCES = new Set([
    'redirect_now',
    'redirect_apologetic',
    'delivery_track_app',
    'delivery_explain_logistics',
    'delivery_contact_support',
  ]);

  // SINGLE batched call: one prompt → JSON with 3 stances → ~3x faster +
  // ~3x cheaper than firing 3 parallel chat:complete requests.
  //
  // Uses the dedicated /chat/suggest endpoint which:
  //   - skips the backend's history/few-shot DB SELECTs (we already
  //     ship the full convo here, in `messages`)
  //   - debits credits before responding so the UI count stays consistent
  //   - forces OpenAI into JSON mode + capped output tokens
  // Falls back to /chat/completions automatically on older backend deploys.
  const suggestionContext = buildSuggestionTrainingContext('batch');
  const clientRequestId = buildSuggestClientRequestId({
    buyerId: targetBuyerId,
    convKey: key,
    tone: targetTone,
    length: targetLength,
    fidelity: effectiveFidelity,
    useEmojis,
    gender,
    customInstruction: targetCustomInstruction,
    stances,
    contextSnapshotId: suggestionContext.contextSnapshot?.id,
    force: opts.force,
    requestId,
  });
  logSuggest('request_context', {
    requestId,
    force: Boolean(opts.force),
    intent,
    variationProfile,
    clientRequestId,
    stances: stances.map((stance) => stance.value),
    context: summarizeSuggestionContextForDiagnostics(suggestionContext),
  });
  const messages = buildBatchPromptMessages({ ...baseArgs, stances });
  const mediaAttachments = buildMediaAttachmentsForSuggestion(s.scraped);
  try {
    const res = (await sendMessage({
      type: 'chat:suggest',
      payload: {
        buyerId: targetBuyerId,
        clientRequestId,
        messages,
        tone: targetTone,
        length: targetLength,
        fidelity: effectiveFidelity,
        suggestionContext,
        ...(mediaAttachments.length ? { mediaAttachments } : {}),
      },
    })) as ChatResponse;
    const latestSync = syncLiveSnapshotForBuyer(targetBuyerId);
    if (latestSync.changed && stateKey(latestSync.state) !== key) {
      logSuggest('live_context_changed_after_response', {
        requestId,
        latencyMs: Date.now() - startedAt,
        expectedContext: summarizeSuggestionContextForDiagnostics(suggestionContext),
        currentContext: summarizeSuggestionContextForDiagnostics(
          buildSuggestionTrainingContext('batch'),
        ),
      });
      return;
    }
    const currentContext = buildSuggestionTrainingContext('batch');
    if (
      currentContext.contextSnapshot?.id &&
      suggestionContext.contextSnapshot?.id &&
      currentContext.contextSnapshot.id !== suggestionContext.contextSnapshot.id
    ) {
      logSuggest('snapshot_changed_after_response', {
        requestId,
        latencyMs: Date.now() - startedAt,
        expectedContext: summarizeSuggestionContextForDiagnostics(suggestionContext),
        currentContext: summarizeSuggestionContextForDiagnostics(currentContext),
      });
      if (isCurrentConversation(requestId)) {
        panelStore.patch({
          suggestions: [],
          suggestionsLoading: false,
          suggestionsError:
            'A conversa mudou enquanto a IA respondia. Gere novamente para usar o contexto atual.',
          suggestionsErrorCode: 'stale_context',
          suggestionsBuyerId: targetBuyerId,
          suggestionsKey: key,
        });
      }
      return;
    }
    if (!isCurrentConversation(requestId)) return;

    const parsed = parseBatchResponse(res.content);
    const responseDebug: Suggestion['debug'] = {
      analysisPlan: res.analysisPlan,
      quality: res.quality,
      backendLatencyMs: res.latencyMs,
      contextSnapshot: suggestionContext.contextSnapshot,
    };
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
        text: applyKnownBuyerFacts(
          personalizeGenericProductReference(rawText, shortProductName),
          knownBuyerFacts,
        ),
        creditsRemaining: res.creditsRemaining,
        context: { ...suggestionContext, selectedStance: stMeta.value },
        debug: responseDebug,
        triggerShopeeContact: SHOPEE_TRIGGER_STANCES.has(stMeta.value),
      };
    }).filter((sug) => sug.text.trim().length > 0);

    if (final.length === 0) {
      const fallback = buildFallbackSuggestions({
        stances,
        intent,
        productMention: shortProductName,
        knownBuyerFacts,
        useEmojis,
        creditsRemaining: res.creditsRemaining,
        context: suggestionContext,
      });
      if (fallback.length > 0) {
        panelStore.patch({
          suggestions: fallback,
          suggestionsLoading: false,
        });
        logSuggest('fallback_success', {
          requestId,
          intent,
          latencyMs: Date.now() - startedAt,
          context: summarizeSuggestionContextForDiagnostics(suggestionContext),
        });
        writeCache(ck, fallback);
        const u = panelStore.getState().user;
        if (u) panelStore.set('user', { ...u, credits: res.creditsRemaining });
        return;
      }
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
      idempotentReplay: res.idempotentReplay,
      action: res.analysisPlan?.action,
      qualityOk: res.quality?.ok,
      repaired: res.quality?.repaired,
      deterministicFallback: res.quality?.deterministicFallback,
      qualityIssues: res.quality?.issues?.map((issue) => issue.code),
      context: summarizeSuggestionContextForDiagnostics(suggestionContext),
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
