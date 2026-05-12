import type { SuggestionTrainingContext } from '@/shared/types';
import { panelStore } from '../state/panelStore';
import {
  classifyIntent,
  suggestionKey,
} from './buildPrompt';
import { assessContextReadiness } from './contextReadiness';
import { buildConversationSemanticSnapshot } from './conversationSnapshot';

function truncateText(value: string | undefined, max: number): string | undefined {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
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
  const semantic = buildConversationSemanticSnapshot(state);
  const subjectProduct = semantic.subjectProduct;
  const contextProduct = subjectProduct ?? state.product;
  const currentBuyerTurn = semantic.currentBuyerTurn;
  const currentBuyerTurnTypedText = semantic.currentBuyerTurnText;
  const lastBuyerIndex = semantic.lastBuyerIndex;
  const lastBuyer = semantic.lastBuyer;
  const recentSubjectTitle = semantic.recentProductTitle;
  const activeProductTitle = semantic.activeProductTitle;
  const orderItemTitle = semantic.orderItemTitle;
  const subjectSource = semantic.subjectSource;
  const subjectTitle = semantic.subjectTitle;
  const warnings: string[] = [];
  if (semantic.lastBuyerIsProductCard) {
    warnings.push('Última mensagem do comprador é um card de produto sem pergunta textual.');
  }
  if (semantic.warnings.includes('buyer_turn_has_multiple_messages')) {
    warnings.push('Última bolha do comprador parece ser complemento curto; usar o turno atual completo.');
  }
  if (semantic.warnings.includes('recent_product_differs_from_header_product')) {
    warnings.push('Assunto recente do chat diverge do produto fixado no topo.');
  }
  if (semantic.warnings.includes('order_sidebar_differs_from_conversation_subject')) {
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
      confidence: semantic.subjectConfidence,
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
