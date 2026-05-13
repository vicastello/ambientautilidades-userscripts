import assert from 'node:assert/strict';
import {
  applyConversationIntelligenceToPlan,
  buildConversationIntelligenceMessages,
  deriveConversationIntelligence,
} from '../lib/conversationIntelligence.js';
import type { SuggestionContextLike } from '../lib/responseMemory.js';
import type { SuggestionPlanForQuality } from '../lib/suggestionQuality.js';

function basePlan(action: SuggestionPlanForQuality['action']): SuggestionPlanForQuality {
  return {
    action,
    last_buyer_meaning: 'fallback',
    facts_to_use: [],
    forbidden_topics: [],
    safe_next_step: 'fallback',
    confidence: 0.2,
  };
}

function buyer(content: string) {
  return { role: 'user', content };
}

function seller(content: string) {
  return { role: 'assistant', content };
}

let context: SuggestionContextLike = {
  intent: 'fallback',
  messages: [buyer('Gostei muito da minha compra muito bom')],
  product: {
    title: 'Escorredor de Talheres 3 Divisórias Plástico Resistente Diversas Cores',
  },
  order: {
    status: 'Concluído',
    item: {
      title: 'Escorredor de Talheres 3 Divisórias Plástico Resistente Diversas Cores',
      variant: 'Vermelho',
    },
  },
};
let state = deriveConversationIntelligence(context);
assert.equal(state.action, 'delivered_positive_close');
assert.equal(state.memoryPolicy, 'block');
assert.ok(state.signals.includes('positive_purchase_feedback'));
assert.ok(!/escorredor|produto|vermelho/i.test(state.factsToUse.join(' ')));

context = {
  intent: 'order_preference',
  messages: [
    buyer('Tem branco'),
    seller('No branco, no momento não temos, mas temos na cor bege.'),
    buyer('Estava querendo branco'),
  ],
  product: { title: 'Kit 6 Vasos de Parede 3,4L Plástico Resistente' },
};
state = deriveConversationIntelligence(context);
assert.equal(state.action, 'product_question');
assert.ok(state.signals.includes('denied_color_repeat'));
assert.ok(state.forbiddenTopics.some((topic) => topic.includes('branco')));

context = {
  intent: 'yes_no_question',
  messages: [buyer('Tem branco')],
  product: { title: 'Kit 6 Vasos de Parede 3,4L Plástico Resistente' },
};
state = deriveConversationIntelligence(context);
assert.equal(state.action, 'product_question');
assert.ok(state.signals.includes('availability_question'));
assert.match(state.safeNextStep, /verificar/);
assert.ok(state.forbiddenTopics.includes('perguntar qual duvida'));

context = {
  intent: 'order_preference',
  customInstruction: 'ja foi enviado',
  messages: [buyer('Pode enviar hj, por favor? 2 pretas')],
  order: {
    status: 'A Enviar',
    item: { title: 'Kit 2 Saboneteiras Ovais', variant: 'Preta' },
  },
};
state = deriveConversationIntelligence(context);
assert.equal(state.action, 'order_preference');
assert.equal(state.memoryPolicy, 'block');
assert.ok(state.signals.includes('seller_draft_says_already_sent'));
assert.ok(state.forbiddenTopics.includes('vamos separar'));

context = {
  intent: 'delivery_issue',
  messages: [buyer('Eu n recebi meu pedido'), buyer('O entregador deu baixa sem me entregar o produto')],
  order: { status: 'Concluído', item: { title: 'Fruteira de Chão 4 Andares' } },
};
state = deriveConversationIntelligence(context);
assert.equal(state.action, 'logistics_support');
assert.ok(state.signals.includes('non_receipt_or_false_delivery'));
assert.match(state.safeNextStep, /transportadora/);
assert.match(state.safeNextStep, /suporte da Shopee/);

context = {
  intent: 'product_usage',
  messages: [buyer('Ola, você vende essa haste igual desse vaso?')],
  product: { title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho' },
};
state = deriveConversationIntelligence(context);
assert.equal(state.action, 'product_usage');
assert.equal(state.buyerPart, 'haste');
assert.ok(state.forbiddenTopics.includes('qual peca'));

context = {
  intent: 'yes_no_question',
  messages: [buyer('Os pratos são grudados no vaso?')],
  product: {
    title: 'Vaso Redondo Plástico Pequeno 1,5L com Prato Anti-Dengue',
  },
};
state = deriveConversationIntelligence(context);
assert.equal(state.action, 'binary_product_feature_question');
assert.equal(state.memoryPolicy, 'strict_product_match');
assert.ok(state.signals.includes('binary_product_feature_question'));
assert.match(state.safeNextStep, /confirmando/);

context = {
  intent: 'product_card_only',
  messages: [buyer('[Produto enviado sem mensagem]')],
  product: { title: 'Porta Escovas de Dente e Pasta com Tampa Plástico' },
  contextSnapshot: {
    lastBuyerMessage: {
      text: '[Produto enviado sem mensagem]',
      kind: 'product_card',
    },
    subject: {
      title: 'Porta Escovas de Dente e Pasta com Tampa Plástico',
      source: 'recent_chat_product',
      confidence: 0.92,
    },
  },
};
state = deriveConversationIntelligence(context);
assert.equal(state.action, 'product_card_only');
assert.match(state.safeNextStep, /Porta Escovas/);

const applied = applyConversationIntelligenceToPlan(basePlan('needs_clarification'), state);
assert.equal(applied.action, 'product_card_only');
assert.ok(applied.facts_to_use.some((fact) => fact.includes('Assunto corrente')));

const intelligenceMessages = buildConversationIntelligenceMessages(state);
assert.equal(intelligenceMessages.length, 1);
assert.match(intelligenceMessages[0]?.content ?? '', /ESTADO SEMANTICO DA CONVERSA/);
assert.match(intelligenceMessages[0]?.content ?? '', /Politica de memoria aprendida/);

console.log('[conversation-intelligence] checks passed');
