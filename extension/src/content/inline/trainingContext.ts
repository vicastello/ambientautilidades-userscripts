import type { SuggestionTrainingContext } from '@/shared/types';
import { panelStore } from '../state/panelStore';
import { classifyIntent, conversationSubjectProduct, suggestionKey } from './buildPrompt';

function truncateText(value: string | undefined, max: number): string | undefined {
  const text = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function buildSuggestionTrainingContext(
  selectedStance: string,
): SuggestionTrainingContext {
  const state = panelStore.getState();
  const visibleFacts = (state.order?.facts ?? []).filter(
    (fact) => !/^ID do pedido visível:/i.test(fact),
  );
  const subjectProduct = conversationSubjectProduct(state.scraped, state.product, state.order);
  const contextProduct = subjectProduct ?? state.product;

  return {
    version: 1,
    source: 'shopee_seller_extension',
    conversationKey: truncateText(
      suggestionKey(state.scraped, state.product, state.order),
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
  };
}
