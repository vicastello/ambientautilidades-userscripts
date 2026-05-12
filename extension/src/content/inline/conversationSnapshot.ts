import type { ScrapedMessage, ScrapedOrder, ScrapedProduct } from '../dom/shopee';
import {
  conversationSubjectProduct,
  currentBuyerTurnMessages,
  currentBuyerTurnText,
} from './buildPrompt';

export type ConversationSubjectSource =
  | 'recent_chat_product'
  | 'active_product'
  | 'order_sidebar'
  | 'none';

export interface ConversationSemanticState {
  scraped: ScrapedMessage[];
  product: ScrapedProduct | null;
  order: ScrapedOrder | null;
}

export interface ConversationSemanticSnapshot {
  lastBuyerIndex: number;
  lastHumanSellerIndex: number;
  lastBuyer: ScrapedMessage | undefined;
  lastMessageRole: 'user' | 'assistant' | undefined;
  currentBuyerTurn: ScrapedMessage[];
  currentBuyerTurnText: string;
  lastBuyerIsProductCard: boolean;
  recentProductTitle: string;
  activeProductTitle: string;
  orderItemTitle: string;
  subjectProduct: ScrapedProduct | null;
  subjectSource: ConversationSubjectSource;
  subjectTitle: string;
  subjectConfidence: number;
  orderMatchesSubject: boolean;
  recentProductMatchesActiveProduct: boolean;
  warnings: string[];
}

function compact(value: string | undefined | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function normalize(value: string | undefined | null): string {
  return compact(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isAutomatedSellerText(text: string | undefined): boolean {
  const normalized = normalize(text);
  return (
    /resposta automatica/.test(normalized) ||
    /voce esta falando com a equipe/.test(normalized) ||
    /envie sua pergunta ou pedido/.test(normalized) ||
    /retornaremos o mais rapido possivel/.test(normalized)
  );
}

export function isNonTypedBuyerMessage(message: ScrapedMessage | undefined): boolean {
  const text = compact(message?.text);
  return (
    message?.kind === 'product_card' ||
    /^\[produto enviado sem mensagem\]$/i.test(text) ||
    /^\[comprador enviou\/selecionou o produto sem pergunta escrita\]$/i.test(text) ||
    /^\[produto\]$/i.test(text)
  );
}

function latestBuyerIndex(scraped: ScrapedMessage[]): number {
  for (let i = scraped.length - 1; i >= 0; i -= 1) {
    if (scraped[i]?.role === 'buyer') return i;
  }
  return -1;
}

function latestHumanSellerIndex(scraped: ScrapedMessage[]): number {
  for (let i = scraped.length - 1; i >= 0; i -= 1) {
    const message = scraped[i];
    if (message?.role === 'seller' && !isAutomatedSellerText(message.text)) return i;
  }
  return -1;
}

function keywordSet(value: string | undefined | null): Set<string> {
  const stopwords = new Set([
    'produto',
    'produtos',
    'principal',
    'diversas',
    'diversos',
    'pequeno',
    'pequena',
    'grande',
    'plastico',
    'resistente',
    'para',
    'com',
    'sem',
    'kit',
    'das',
    'dos',
    'uma',
    'por',
    'anti',
  ]);
  return new Set(
    normalize(value)
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((word) => word.length >= 4 && !stopwords.has(word) && !/^\d+$/.test(word)),
  );
}

export function titlesLookRelated(
  a: string | undefined | null,
  b: string | undefined | null,
): boolean {
  const left = normalize(a);
  const right = normalize(b);
  if (!left || !right) return true;
  if (left.includes(right) || right.includes(left)) return true;
  const rightWords = keywordSet(right);
  let overlap = 0;
  for (const word of keywordSet(left)) {
    if (rightWords.has(word)) overlap += 1;
  }
  return overlap >= 2;
}

function productTitleFromMessages(scraped: ScrapedMessage[]): string {
  for (const message of scraped.slice(-8).reverse()) {
    const title = compact(message.productTitle);
    if (title) return title;
  }
  return '';
}

function subjectConfidence(source: ConversationSubjectSource): number {
  if (source === 'recent_chat_product') return 0.92;
  if (source === 'active_product') return 0.78;
  if (source === 'order_sidebar') return 0.62;
  return 0;
}

export function buildConversationSemanticSnapshot(
  state: ConversationSemanticState,
): ConversationSemanticSnapshot {
  const subjectProduct = conversationSubjectProduct(state.scraped, state.product, state.order);
  const activeProductTitle = compact(state.product?.title);
  const orderItemTitle = compact(state.order?.item?.title);
  const recentProductTitle = compact(subjectProduct?.title) || productTitleFromMessages(state.scraped);
  const subjectSource: ConversationSubjectSource = recentProductTitle
    ? 'recent_chat_product'
    : activeProductTitle
      ? 'active_product'
      : orderItemTitle
        ? 'order_sidebar'
        : 'none';
  const subjectTitle = recentProductTitle || activeProductTitle || orderItemTitle;
  const contextProduct = subjectProduct ?? state.product;
  const currentBuyerTurn = currentBuyerTurnMessages(state.scraped);
  const currentBuyerTurnTypedText = currentBuyerTurnText(
    state.scraped,
    Boolean(contextProduct || state.order),
  );
  const lastBuyer = latestBuyerIndex(state.scraped);
  const lastHumanSeller = latestHumanSellerIndex(state.scraped);
  const lastBuyerMessage = lastBuyer >= 0 ? state.scraped[lastBuyer] : undefined;
  const lastMessage = state.scraped[state.scraped.length - 1];
  const orderMatchesSubject = titlesLookRelated(subjectTitle, orderItemTitle);
  const recentProductMatchesActiveProduct = titlesLookRelated(recentProductTitle, activeProductTitle);
  const warnings: string[] = [];

  if (isNonTypedBuyerMessage(lastBuyerMessage)) {
    warnings.push('last_buyer_is_product_card_only');
  }
  if (
    currentBuyerTurnTypedText &&
    lastBuyerMessage?.text &&
    currentBuyerTurnTypedText !== compact(lastBuyerMessage.text)
  ) {
    warnings.push('buyer_turn_has_multiple_messages');
  }
  if (!recentProductMatchesActiveProduct) {
    warnings.push('recent_product_differs_from_header_product');
  }
  if (!orderMatchesSubject) {
    warnings.push('order_sidebar_differs_from_conversation_subject');
  }
  if (!lastBuyerMessage) {
    warnings.push('no_buyer_message_in_snapshot');
  }

  return {
    lastBuyerIndex: lastBuyer,
    lastHumanSellerIndex: lastHumanSeller,
    lastBuyer: lastBuyerMessage,
    lastMessageRole:
      lastMessage?.role === 'buyer'
        ? 'user'
        : lastMessage?.role === 'seller'
          ? 'assistant'
          : undefined,
    currentBuyerTurn,
    currentBuyerTurnText: currentBuyerTurnTypedText,
    lastBuyerIsProductCard: isNonTypedBuyerMessage(lastBuyerMessage),
    recentProductTitle,
    activeProductTitle,
    orderItemTitle,
    subjectProduct,
    subjectSource,
    subjectTitle,
    subjectConfidence: subjectConfidence(subjectSource),
    orderMatchesSubject,
    recentProductMatchesActiveProduct,
    warnings: [...new Set(warnings)],
  };
}
