import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { aiResponseMemories, type AiResponseMemory } from '../db/schema.js';
import { sha256Hex } from './crypto.js';
import {
  sanitizeFeedbackJson,
  sanitizeFeedbackText,
} from './feedbackReview.js';
import type { ChatMessage } from './providers/openai.js';

export type ResponseMemorySource =
  | 'custom_improvement'
  | 'accepted_custom_instruction'
  | 'accepted_edited_final';

export interface SuggestionContextLike {
  version?: 1;
  source?: string;
  conversationKey?: string;
  tone?: string;
  length?: string;
  useEmojis?: boolean;
  customInstruction?: string | null;
  intent?: string;
  selectedStance?: string;
  messages?: Array<{ role?: string; content?: string }>;
  product?: {
    title?: string;
    desc?: string;
  } | null;
  order?: {
    status?: string;
    item?: {
      title?: string;
      variant?: string;
      sku?: string;
      quantity?: number;
      price?: string;
    };
    facts?: string[];
  } | null;
  contextSnapshot?: {
    id?: string;
    createdAt?: string;
    messageCount?: number;
    buyerMessageCount?: number;
    sellerMessageCount?: number;
    lastMessageRole?: string;
    lastBuyerMessage?: {
      index?: number;
      text?: string;
      fingerprint?: string;
      kind?: string;
      hasImages?: boolean;
      productTitle?: string;
    } | null;
    currentBuyerTurn?: {
      text?: string;
      messageCount?: number;
      lastIndex?: number;
    };
    subject?: {
      source?: string;
      title?: string;
      confidence?: number;
    };
    sources?: {
      activeProductTitle?: string;
      recentSubjectTitle?: string;
      orderItemTitle?: string;
      orderStatus?: string;
      orderId?: string;
    };
    warnings?: string[];
    quality?: {
      status?: string;
      score?: number;
      blockers?: string[];
      warnings?: string[];
      summary?: string;
    };
  };
}

export interface MemoryCandidate {
  memoryText: string;
  intent: string | null;
  productKey: string | null;
  productTitle: string | null;
  keywords: string[];
  contextJson: unknown;
  memoryHash: string;
}

type ContextBoundRow = Pick<AiResponseMemory, 'intent' | 'productKey' | 'keywordsJson' | 'weight'> & {
  contextJson?: unknown;
};

const STOPWORDS = new Set([
  'ainda',
  'algo',
  'algum',
  'alguma',
  'apenas',
  'assim',
  'baixo',
  'cada',
  'caso',
  'cliente',
  'coisa',
  'como',
  'com',
  'comprador',
  'contra',
  'dado',
  'dados',
  'dele',
  'dela',
  'depois',
  'dessa',
  'desse',
  'deste',
  'deve',
  'devem',
  'dizer',
  'essa',
  'esse',
  'esta',
  'este',
  'fazer',
  'ficar',
  'ficou',
  'isso',
  'loja',
  'mais',
  'mesma',
  'mesmo',
  'muito',
  'nossa',
  'nosso',
  'para',
  'pela',
  'pelo',
  'pode',
  'pois',
  'porque',
  'qual',
  'quando',
  'sobre',
  'tambem',
  'temos',
  'todo',
  'tudo',
  'voce',
  'voces',
]);

const IMPORTANT_TERMS = [
  'anti dengue',
  'prato anti dengue',
  'pratinho',
  'peça avulsa',
  'peca avulsa',
  'pezinho',
  'rodinha',
  'tampa',
  'encaixe',
  'não fecha',
  'nao fecha',
  'montagem',
  'retorno',
  'vaso',
  'floreira',
  'fruteira',
  'marmita',
  'furo',
  'marrom',
  'variação',
  'variacao',
  'pedido',
  'produto sem mensagem',
  'card produto',
  'foto',
  'defeito',
  'troca',
  'devolução',
  'devolucao',
  'reembolso',
  'frete',
  'prazo',
  'medida',
  'dimensão',
  'dimensao',
];

const GENERIC_MATCH_TERMS = new Set([
  'pedido',
  'produto',
  'comprado',
  'visivel',
  'valor',
  'item',
  'enviado',
  'mensagem',
  'fallback',
  'complaint',
  'product',
  'usage',
  'open',
  'question',
  'user',
  'assistant',
  'vamos',
  'vou',
  'pode',
  'podemos',
  'ajudar',
  'ajudo',
  'orientar',
  'oriento',
  'retorno',
  'enviar',
  'envio',
  'link',
  'shopee',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanText(value: string | null | undefined, max = 500): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalize(value: string | null | undefined): string {
  return cleanText(value, 1_000)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function productKeyFromTitle(title: string | null | undefined): string | null {
  const normalized = normalize(title)
    .replace(/\b(r\$|kit|com|para|de|do|da|e|o|a|os|as)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return null;
  return normalized.slice(0, 120);
}

function parseContext(value: unknown): SuggestionContextLike | null {
  if (!isRecord(value)) return null;
  return value as SuggestionContextLike;
}

function wordsFrom(value: string): string[] {
  return normalize(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 4 && !STOPWORDS.has(word));
}

function isSpecificMatchKeyword(value: string): boolean {
  const normalized = normalize(value);
  return Boolean(normalized) && !GENERIC_MATCH_TERMS.has(normalized);
}

function productKeysLookRelated(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalize(a).replace(/\s+/g, ' ').trim();
  const right = normalize(b).replace(/\s+/g, ' ').trim();
  if (!left || !right) return true;
  if (left === right) return true;
  if (left.includes(right) || right.includes(left)) return true;
  const leftWords = left.split(' ').filter((word) => word.length >= 4);
  const rightWords = new Set(right.split(' ').filter((word) => word.length >= 4));
  const overlap = leftWords.filter((word) => rightWords.has(word));
  return overlap.length >= 2;
}

function contextProductTitle(context: SuggestionContextLike | null): string | null {
  return (
    cleanText(context?.contextSnapshot?.subject?.title, 240) ||
    cleanText(context?.product?.title, 240) ||
    cleanText(context?.order?.item?.title, 240) ||
    null
  );
}

function contextProductKey(context: SuggestionContextLike | null): string | null {
  return productKeyFromTitle(contextProductTitle(context));
}

function normalizedOrderStatus(context: SuggestionContextLike | null): string {
  return normalize(context?.order?.status).replace(/\s+/g, ' ').trim();
}

function isAPagarStatus(context: SuggestionContextLike | null): boolean {
  const status = normalizedOrderStatus(context);
  return status === 'a pagar' || status === 'aguardando pagamento';
}

function isProductCardOnlyContext(context: SuggestionContextLike | null): boolean {
  const values = [context?.source, context?.intent, context?.selectedStance]
    .map((value) => normalize(value))
    .filter(Boolean);
  return values.some((value) => value.includes('product_card_only'));
}

function requiresProductIsolation(context: SuggestionContextLike | null): boolean {
  return isProductCardOnlyContext(context) || isAPagarStatus(context);
}

function extractSuggestionContextFromMetadata(metadata: unknown): SuggestionContextLike | null {
  if (!isRecord(metadata)) return null;
  return parseContext(metadata.suggestionContext);
}

export function shouldReuseContextualExample(params: {
  sourceContext?: unknown;
  sourceMetadata?: unknown;
  targetContext: SuggestionContextLike | null;
}): boolean {
  const targetContext = params.targetContext;
  const sourceContext =
    parseContext(params.sourceContext) ?? extractSuggestionContextFromMetadata(params.sourceMetadata);

  if (!targetContext) return false;
  if (!sourceContext) return !requiresProductIsolation(targetContext);
  if (sourceContext.intent && targetContext.intent && sourceContext.intent !== targetContext.intent) {
    return false;
  }

  const sourceProductKey = contextProductKey(sourceContext);
  const targetProductKey = contextProductKey(targetContext);
  if (sourceProductKey && targetProductKey && !productKeysLookRelated(sourceProductKey, targetProductKey)) {
    return false;
  }

  const sourceStatus = normalizedOrderStatus(sourceContext);
  const targetStatus = normalizedOrderStatus(targetContext);
  if (
    (isAPagarStatus(sourceContext) || isAPagarStatus(targetContext)) &&
    sourceStatus &&
    targetStatus &&
    sourceStatus !== targetStatus
  ) {
    return false;
  }

  if (requiresProductIsolation(sourceContext) || requiresProductIsolation(targetContext)) {
    return Boolean(
      sourceProductKey &&
        targetProductKey &&
        productKeysLookRelated(sourceProductKey, targetProductKey),
    );
  }

  return true;
}

export function extractMemoryKeywords(
  note: string,
  context: SuggestionContextLike | null,
): string[] {
  const texts = [
    note,
    context?.intent ?? '',
    context?.contextSnapshot?.subject?.title ?? '',
    context?.product?.title ?? '',
    context?.product?.desc ?? '',
    context?.order?.status ?? '',
    context?.order?.item?.title ?? '',
    context?.order?.item?.variant ?? '',
    ...(context?.order?.facts ?? []),
    ...(context?.messages ?? []).map((message) => message.content ?? ''),
  ];
  const joined = texts.join(' ');
  const normalizedJoined = normalize(joined);
  const out = new Set<string>();

  for (const term of IMPORTANT_TERMS) {
    if (normalizedJoined.includes(normalize(term))) out.add(normalize(term));
  }
  for (const word of wordsFrom(joined)) {
    out.add(word);
    if (out.size >= 28) break;
  }
  return [...out].slice(0, 28);
}

export function inferSuggestionContextFromMessages(
  messages: Array<{ role: string; content: string }>,
): SuggestionContextLike | null {
  const joined = messages.map((message) => message.content).join('\n');
  const intent = /INTENT:\s*a mensagem do comprador foi classificada como "([^"]+)"/i.exec(
    joined,
  )?.[1];
  const productTitle = /(?:^|\n)Produto:\s*([^\n|]+)/i.exec(joined)?.[1];
  const variant = /varia[cç][aã]o\/cor comprada é "([^"]+)"/i.exec(joined)?.[1];
  const lastUser = [...messages]
    .reverse()
    .find(
      (message) =>
        message.role === 'user' &&
        !message.content.includes('PERSONA:') &&
        !message.content.startsWith('Gere AGORA') &&
        !message.content.startsWith('INSTRUÇÃO DO VENDEDOR:'),
    );

  if (!intent && !productTitle && !variant && !lastUser) return null;

  return {
    intent,
    product: productTitle ? { title: cleanText(productTitle, 240) } : null,
    order: variant ? { item: { variant: cleanText(variant, 120) } } : null,
    messages: lastUser ? [{ role: 'user', content: cleanText(lastUser.content, 1_000) }] : [],
  };
}

function memoryHash(params: {
  userId: string;
  source: ResponseMemorySource;
  intent: string | null;
  productKey: string | null;
  memoryText: string;
}): string {
  return sha256Hex(
    [
      params.userId,
      params.source,
      params.intent ?? '',
      params.productKey ?? '',
      normalize(params.memoryText),
    ].join('\u001f'),
  );
}

export function buildMemoryCandidate(params: {
  userId: string;
  source: ResponseMemorySource;
  note: string;
  context?: unknown;
}): MemoryCandidate | null {
  const memoryText = sanitizeFeedbackText(params.note);
  if (memoryText.length < 8) return null;

  const context = parseContext(params.context);
  const productTitle =
    cleanText(context?.contextSnapshot?.subject?.title, 240) ||
    cleanText(context?.product?.title, 240) ||
    cleanText(context?.order?.item?.title, 240) ||
    null;
  const productKey = productKeyFromTitle(productTitle);
  const intent = cleanText(context?.intent, 80) || null;
  const keywords = extractMemoryKeywords(memoryText, context);

  return {
    memoryText,
    intent,
    productKey,
    productTitle,
    keywords,
    contextJson: sanitizeFeedbackJson(context ?? null),
    memoryHash: memoryHash({
      userId: params.userId,
      source: params.source,
      intent,
      productKey,
      memoryText,
    }),
  };
}

function keywordsFromRow(row: Pick<AiResponseMemory, 'keywordsJson'>): string[] {
  if (!Array.isArray(row.keywordsJson)) return [];
  return row.keywordsJson.filter((item): item is string => typeof item === 'string');
}

function overlapScore(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const bSet = new Set(b);
  return a.reduce((score, item) => score + (bSet.has(item) ? 1 : 0), 0);
}

export function scoreMemoryForContext(
  row: ContextBoundRow,
  context: SuggestionContextLike | null,
): number {
  if (!context) return 0;
  if (row.intent && context.intent && row.intent !== context.intent) return 0;

  const rowContext = parseContext(row.contextJson);
  if (
    rowContext &&
    !shouldReuseContextualExample({
      sourceContext: rowContext,
      targetContext: context,
    })
  ) {
    return 0;
  }

  const targetProductKey = contextProductKey(context);
  if (
    row.productKey &&
    targetProductKey &&
    !productKeysLookRelated(row.productKey, targetProductKey)
  ) {
    return 0;
  }

  const contextKeywords = extractMemoryKeywords('', context).filter(isSpecificMatchKeyword);
  const memoryKeywords = keywordsFromRow(row).filter(isSpecificMatchKeyword);

  let score = 0;
  let productScore = 0;
  if (row.intent && context.intent && row.intent === context.intent) score += 5;
  if (row.productKey && targetProductKey) {
    if (row.productKey === targetProductKey) productScore = 6;
    else if (row.productKey.includes(targetProductKey) || targetProductKey.includes(row.productKey)) {
      productScore = 3;
    }
  }
  const keywordOverlap = overlapScore(memoryKeywords, contextKeywords);
  if (requiresProductIsolation(context) && targetProductKey && productScore === 0) return 0;
  if (productScore === 0 && keywordOverlap < 2) return 0;
  score += productScore;
  score += Math.min(keywordOverlap * 2, 12);
  score += Math.min(Math.max(row.weight - 1, 0), 3);
  return score;
}

export async function createResponseMemory(params: {
  userId: string;
  sourceMessageId: string | null;
  sourceReviewId?: string | null;
  source: ResponseMemorySource;
  note: string;
  context?: unknown;
}): Promise<{ id: string } | null> {
  const candidate = buildMemoryCandidate({
    userId: params.userId,
    source: params.source,
    note: params.note,
    context: params.context,
  });
  if (!candidate) return null;

  const now = new Date();
  const [row] = await db
    .insert(aiResponseMemories)
    .values({
      userId: params.userId,
      sourceMessageId: params.sourceMessageId,
      sourceReviewId: params.sourceReviewId ?? null,
      source: params.source,
      memoryHash: candidate.memoryHash,
      memoryText: candidate.memoryText,
      intent: candidate.intent,
      productKey: candidate.productKey,
      productTitle: candidate.productTitle,
      keywordsJson: candidate.keywords,
      contextJson: candidate.contextJson,
      status: 'active',
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [aiResponseMemories.userId, aiResponseMemories.memoryHash],
      set: {
        sourceMessageId: params.sourceMessageId,
        sourceReviewId: params.sourceReviewId ?? null,
        status: 'active',
        weight: sql`${aiResponseMemories.weight} + 1`,
        updatedAt: now,
      },
    })
    .returning({ id: aiResponseMemories.id });

  return row ?? null;
}

export async function loadRelevantResponseMemories(params: {
  userId: string;
  context: SuggestionContextLike | null;
  limit?: number;
}): Promise<AiResponseMemory[]> {
  if (!params.context) return [];

  const rows = await db
    .select()
    .from(aiResponseMemories)
    .where(
      and(
        eq(aiResponseMemories.userId, params.userId),
        eq(aiResponseMemories.status, 'active'),
      ),
    )
    .orderBy(desc(aiResponseMemories.updatedAt))
    .limit(80);

  const scored = rows
    .map((row) => ({ row, score: scoreMemoryForContext(row, params.context) }))
    .filter((item) => item.score >= 4)
    .sort((a, b) => b.score - a.score || b.row.weight - a.row.weight)
    .slice(0, params.limit ?? 4);

  const ids = scored.map((item) => item.row.id);
  if (ids.length) {
    void db
      .update(aiResponseMemories)
      .set({ lastMatchedAt: new Date() })
      .where(inArray(aiResponseMemories.id, ids))
      .catch(() => undefined);
  }

  return scored.map((item) => item.row);
}

export function buildResponseMemoryMessages(memories: AiResponseMemory[]): ChatMessage[] {
  if (!memories.length) return [];
  const lines = memories.map((memory, index) => {
    const context = [
      memory.intent ? `intent: ${memory.intent}` : null,
      memory.productTitle ? `produto: ${memory.productTitle}` : null,
      keywordsFromRow(memory).length ? `termos: ${keywordsFromRow(memory).slice(0, 8).join(', ')}` : null,
    ]
      .filter(Boolean)
      .join(' | ');
    return `${index + 1}. ${memory.memoryText}${context ? ` (${context})` : ''}`;
  });

  return [
    {
      role: 'system',
      content: [
        'MEMÓRIAS CONTEXTUAIS DA LOJA:',
        'Use as regras abaixo somente quando combinarem com a dúvida atual do comprador.',
        'Não trate estas memórias como mensagem do comprador. Elas têm prioridade sobre preferências genéricas, mas não contradizem dados visíveis do pedido nem a instrução atual do vendedor.',
        lines.join('\n'),
      ].join('\n'),
    },
  ];
}
