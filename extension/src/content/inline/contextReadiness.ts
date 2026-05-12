import type { PanelState } from '../state/panelStore';
import type { ScrapedMessage } from '../dom/shopee';

export type ContextReadinessStatus = 'ready' | 'waiting' | 'unsafe';

export interface ContextReadiness {
  ready: boolean;
  status: ContextReadinessStatus;
  score: number;
  blockers: string[];
  warnings: string[];
  summary: string;
}

interface ContextReadinessOptions {
  allowSellerDraft?: boolean;
}

function normalize(value: string | undefined | null): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function compact(value: string | undefined | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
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

function isNonTypedBuyerContent(message: ScrapedMessage | undefined): boolean {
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

function currentBuyerTurn(scraped: ScrapedMessage[], lastBuyer: number): ScrapedMessage[] {
  if (lastBuyer < 0) return [];
  const turn: ScrapedMessage[] = [];
  for (let i = lastBuyer; i >= 0; i -= 1) {
    const message = scraped[i];
    if (!message) continue;
    if (message.role === 'seller') break;
    if (message.role === 'buyer') turn.unshift(message);
  }
  return turn;
}

function typedTurnText(turn: ScrapedMessage[]): string {
  return turn
    .map((message) => (isNonTypedBuyerContent(message) ? '' : compact(message.text)))
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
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
  ]);
  return new Set(
    normalize(value)
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((word) => word.length >= 4 && !stopwords.has(word) && !/^\d+$/.test(word)),
  );
}

function titlesLookRelated(a: string | undefined | null, b: string | undefined | null): boolean {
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
    if (message.productTitle) return compact(message.productTitle);
  }
  return '';
}

function classifyStatus(blockers: string[]): ContextReadinessStatus {
  if (blockers.some((code) => code === 'seller_already_replied' || code === 'buyer_changed')) {
    return 'unsafe';
  }
  if (blockers.length > 0) return 'waiting';
  return 'ready';
}

function summaryFor(status: ContextReadinessStatus, blockers: string[]): string {
  if (status === 'ready') return 'Contexto pronto para gerar sugestões.';
  if (blockers.includes('seller_already_replied')) {
    return 'A loja já respondeu depois da última mensagem do cliente. Digite um rascunho se quiser aprimorar uma nova resposta.';
  }
  if (blockers.includes('no_buyer_message')) {
    return 'Aguardando a conversa carregar uma mensagem real do cliente.';
  }
  if (blockers.includes('no_current_buyer_turn')) {
    return 'Aguardando o texto ou card mais recente do cliente carregar por completo.';
  }
  if (blockers.includes('missing_product_context')) {
    return 'Aguardando o produto/pedido da conversa carregar para evitar resposta sobre item errado.';
  }
  return 'Aguardando a conversa estabilizar antes de gerar sugestões.';
}

export function assessContextReadiness(
  state: Pick<
    PanelState,
    'buyerId' | 'scraped' | 'product' | 'order' | 'customInstruction'
  >,
  options: ContextReadinessOptions = {},
): ContextReadiness {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const allowSellerDraft =
    options.allowSellerDraft || compact(state.customInstruction).length > 0;

  if (!state.buyerId) blockers.push('missing_buyer');
  if (state.scraped.length === 0) blockers.push('empty_snapshot');

  const lastBuyer = latestBuyerIndex(state.scraped);
  const lastHumanSeller = latestHumanSellerIndex(state.scraped);
  const turn = currentBuyerTurn(state.scraped, lastBuyer);
  const turnText = typedTurnText(turn);
  const lastBuyerMessage = lastBuyer >= 0 ? state.scraped[lastBuyer] : undefined;
  const lastBuyerIsProductCard = isNonTypedBuyerContent(lastBuyerMessage);
  const visibleSubject =
    productTitleFromMessages(state.scraped) ||
    compact(state.product?.title) ||
    compact(state.order?.item?.title);

  if (lastBuyer < 0) blockers.push('no_buyer_message');
  if (lastHumanSeller > lastBuyer && !allowSellerDraft) {
    blockers.push('seller_already_replied');
  }
  if (!turnText && !lastBuyerIsProductCard) {
    blockers.push('no_current_buyer_turn');
  }
  if (lastBuyerIsProductCard && !visibleSubject) {
    blockers.push('missing_product_context');
  }

  const recentProduct = productTitleFromMessages(state.scraped);
  if (
    recentProduct &&
    state.product?.title &&
    !titlesLookRelated(recentProduct, state.product.title)
  ) {
    warnings.push('recent_product_differs_from_header_product');
  }
  if (
    visibleSubject &&
    state.order?.item?.title &&
    !titlesLookRelated(visibleSubject, state.order.item.title)
  ) {
    warnings.push('order_sidebar_differs_from_conversation_subject');
  }
  if (turn.length > 1 && turnText) {
    warnings.push('buyer_turn_spans_multiple_bubbles');
  }

  const uniqueBlockers = [...new Set(blockers)];
  const uniqueWarnings = [...new Set(warnings)];
  const status = classifyStatus(uniqueBlockers);
  const score = Math.max(
    0,
    Math.min(1, 1 - uniqueBlockers.length * 0.34 - uniqueWarnings.length * 0.08),
  );

  return {
    ready: uniqueBlockers.length === 0,
    status,
    score,
    blockers: uniqueBlockers,
    warnings: uniqueWarnings,
    summary: summaryFor(status, uniqueBlockers),
  };
}
