import type { SuggestionTrainingContext } from '@/shared/types';
import { panelStore } from '../state/panelStore';
import {
  classifyIntent,
  conversationSubjectProduct,
  currentBuyerTurnMessages,
  currentBuyerTurnText,
  suggestionKey,
} from './buildPrompt';
import { assessContextReadiness } from './contextReadiness';

function truncateText(value: string | undefined, max: number): string | undefined {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function normalizeTitle(value: string | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleKeywords(value: string | undefined): string[] {
  const stopwords = new Set([
    'kit',
    'produto',
    'com',
    'para',
    'de',
    'do',
    'da',
    'dos',
    'das',
    'anti',
    'diversas',
    'diversos',
    'pequeno',
    'pequena',
    'grande',
  ]);
  return normalizeTitle(value)
    .split(' ')
    .filter((word) => word.length >= 4 && !stopwords.has(word) && !/^\d+$/.test(word));
}

function titlesLookRelated(a: string | undefined, b: string | undefined): boolean {
  const aNorm = normalizeTitle(a);
  const bNorm = normalizeTitle(b);
  if (!aNorm || !bNorm) return true;
  if (aNorm.includes(bNorm) || bNorm.includes(aNorm)) return true;
  const bWords = new Set(titleKeywords(b));
  return titleKeywords(a).filter((word) => bWords.has(word)).length >= 2;
}

function snapshotId(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `ctx_${(hash >>> 0).toString(36)}`;
}

export function buildSuggestionTrainingContext(
  selectedStance: string,
): SuggestionTrainingContext {
  const state = panelStore.getState();
  const readiness = assessContextReadiness(state, {
    allowSellerDraft: state.customInstruction.trim().length > 0,
  });
  const visibleFacts = (state.order?.facts ?? []).filter(
    (fact) => !/^ID do pedido visível:/i.test(fact),
  );
  const subjectProduct = conversationSubjectProduct(state.scraped, state.product, state.order);
  const contextProduct = subjectProduct ?? state.product;
  const currentBuyerTurn = currentBuyerTurnMessages(state.scraped);
  const currentBuyerTurnTypedText = currentBuyerTurnText(
    state.scraped,
    !!contextProduct || !!state.order,
  );
  const lastBuyerIndex = (() => {
    for (let i = state.scraped.length - 1; i >= 0; i -= 1) {
      if (state.scraped[i]?.role === 'buyer') return i;
    }
    return -1;
  })();
  const lastBuyer = lastBuyerIndex >= 0 ? state.scraped[lastBuyerIndex] : undefined;
  const recentSubjectTitle = subjectProduct?.title;
  const activeProductTitle = state.product?.title;
  const orderItemTitle = state.order?.item?.title;
  const subjectSource =
    recentSubjectTitle
      ? 'recent_chat_product'
      : activeProductTitle
        ? 'active_product'
        : orderItemTitle
          ? 'order_sidebar'
          : 'none';
  const subjectTitle = recentSubjectTitle ?? activeProductTitle ?? orderItemTitle;
  const warnings: string[] = [];
  if (lastBuyer?.kind === 'product_card') {
    warnings.push('Última mensagem do comprador é um card de produto sem pergunta textual.');
  }
  if (
    currentBuyerTurnTypedText &&
    lastBuyer?.text &&
    currentBuyerTurnTypedText !== lastBuyer.text.replace(/\s+/g, ' ').trim()
  ) {
    warnings.push('Última bolha do comprador parece ser complemento curto; usar o turno atual completo.');
  }
  if (recentSubjectTitle && activeProductTitle && !titlesLookRelated(recentSubjectTitle, activeProductTitle)) {
    warnings.push('Assunto recente do chat diverge do produto fixado no topo.');
  }
  if (subjectTitle && orderItemTitle && !titlesLookRelated(subjectTitle, orderItemTitle)) {
    warnings.push('Pedido/sidebar parece falar de outro produto; usar o assunto mais recente da conversa.');
  }
  if (!lastBuyer) {
    warnings.push('Nenhuma mensagem real do comprador foi encontrada no snapshot.');
  }
  const contextKey = suggestionKey(state.scraped, state.product, state.order);
  const contextSnapshot: SuggestionTrainingContext['contextSnapshot'] = {
    id: snapshotId(
      [
        state.buyerId ?? '',
        contextKey,
        lastBuyer?.fingerprint ?? '',
        subjectTitle ?? '',
        state.order?.orderId ?? '',
      ].join('|'),
    ),
    createdAt: new Date().toISOString(),
    messageCount: state.scraped.length,
    buyerMessageCount: state.scraped.filter((msg) => msg.role === 'buyer').length,
    sellerMessageCount: state.scraped.filter((msg) => msg.role === 'seller').length,
    lastMessageRole:
      state.scraped[state.scraped.length - 1]?.role === 'buyer'
        ? 'user'
        : state.scraped[state.scraped.length - 1]?.role === 'seller'
          ? 'assistant'
          : undefined,
    lastBuyerMessage: lastBuyer
      ? {
          index: lastBuyerIndex,
          text: truncateText(lastBuyer.text, 500) ?? '',
          ...(lastBuyer.fingerprint ? { fingerprint: lastBuyer.fingerprint } : {}),
          ...(lastBuyer.kind ? { kind: lastBuyer.kind } : {}),
          ...(lastBuyer.images?.length ? { hasImages: true } : {}),
          ...(lastBuyer.productTitle
            ? { productTitle: truncateText(lastBuyer.productTitle, 240) }
            : {}),
        }
      : null,
    ...(currentBuyerTurnTypedText
      ? {
          currentBuyerTurn: {
            text: truncateText(currentBuyerTurnTypedText, 700) ?? '',
            messageCount: currentBuyerTurn.length,
            ...(lastBuyerIndex >= 0 ? { lastIndex: lastBuyerIndex } : {}),
          },
        }
      : {}),
    subject: {
      source: subjectSource,
      ...(subjectTitle ? { title: truncateText(subjectTitle, 240) } : {}),
      confidence:
        subjectSource === 'recent_chat_product'
          ? 0.92
          : subjectSource === 'active_product'
            ? 0.78
            : subjectSource === 'order_sidebar'
              ? 0.62
              : 0,
    },
    sources: {
      ...(activeProductTitle ? { activeProductTitle: truncateText(activeProductTitle, 240) } : {}),
      ...(recentSubjectTitle ? { recentSubjectTitle: truncateText(recentSubjectTitle, 240) } : {}),
      ...(orderItemTitle ? { orderItemTitle: truncateText(orderItemTitle, 240) } : {}),
      ...(state.order?.status ? { orderStatus: truncateText(state.order.status, 80) } : {}),
      ...(state.order?.orderId ? { orderId: truncateText(state.order.orderId, 80) } : {}),
    },
    ...(warnings.length ? { warnings } : {}),
    quality: {
      status: readiness.status,
      score: readiness.score,
      blockers: readiness.blockers,
      warnings: readiness.warnings,
      summary: readiness.summary,
    },
  };

  return {
    version: 1,
    source: 'shopee_seller_extension',
    conversationKey: truncateText(
      contextKey,
      900,
    ),
    tone: state.tone,
    length: state.length,
    useEmojis: state.useEmojis,
    customInstruction: truncateText(state.customInstruction, 500) ?? null,
    intent: classifyIntent(state.scraped, !!state.product, state.order),
    selectedStance,
    messages: state.scraped
      .slice(-10)
      .map((msg) => ({
        role: msg.role === 'buyer' ? ('user' as const) : ('assistant' as const),
        content: truncateText(msg.text, 1_000) ?? '',
      }))
      .filter((msg) => msg.content.length > 0),
    product: contextProduct
      ? {
          title: truncateText(contextProduct.title, 240),
          desc: truncateText(contextProduct.desc, 320),
        }
      : null,
    order: state.order
      ? {
          ...(state.order.status ? { status: truncateText(state.order.status, 80) } : {}),
          item: state.order.item
            ? {
                ...(state.order.item.title
                  ? { title: truncateText(state.order.item.title, 240) }
                  : {}),
                ...(state.order.item.variant
                  ? { variant: truncateText(state.order.item.variant, 120) }
                  : {}),
                ...(state.order.item.sku
                  ? { sku: truncateText(state.order.item.sku, 80) }
                  : {}),
                ...(state.order.item.quantity ? { quantity: state.order.item.quantity } : {}),
                ...(state.order.item.price
                  ? { price: truncateText(state.order.item.price, 60) }
                  : {}),
              }
            : undefined,
          ...(visibleFacts.length
            ? {
                facts: visibleFacts
                  .map((fact) => truncateText(fact, 220))
                  .filter(Boolean) as string[],
              }
            : {}),
        }
      : null,
    contextSnapshot,
  };
}
