import type { PanelState } from '../state/panelStore';
import {
  buildConversationSemanticSnapshot,
} from './conversationSnapshot';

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

function compact(value: string | undefined | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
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

  const snapshot = buildConversationSemanticSnapshot(state);

  if (snapshot.lastBuyerIndex < 0) blockers.push('no_buyer_message');
  if (snapshot.lastHumanSellerIndex > snapshot.lastBuyerIndex && !allowSellerDraft) {
    blockers.push('seller_already_replied');
  }
  if (!snapshot.currentBuyerTurnText && !snapshot.lastBuyerIsProductCard) {
    blockers.push('no_current_buyer_turn');
  }
  if (snapshot.lastBuyerIsProductCard && !snapshot.subjectTitle) {
    blockers.push('missing_product_context');
  }

  if (snapshot.warnings.includes('recent_product_differs_from_header_product')) {
    warnings.push('recent_product_differs_from_header_product');
  }
  if (snapshot.warnings.includes('order_sidebar_differs_from_conversation_subject')) {
    warnings.push('order_sidebar_differs_from_conversation_subject');
  }
  if (snapshot.currentBuyerTurn.length > 1 && snapshot.currentBuyerTurnText) {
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
