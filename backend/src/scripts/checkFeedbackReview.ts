import assert from 'node:assert/strict';
import {
  classifyFeedbackForReview,
  sanitizeFeedbackJson,
  sanitizeFeedbackText,
} from '../lib/feedbackReview.js';

const globalDecision = classifyFeedbackForReview(
  'Não peça para a cliente confirmar a cor: a aba Pedido já mostra que é marrom.',
);
assert.equal(globalDecision.classification, 'global_candidate');
assert.equal(globalDecision.status, 'pending');
assert.ok(globalDecision.signals.includes('visible_order_data'));

const storeDecision = classifyFeedbackForReview(
  'Sempre ofereça o link dos pratinhos avulsos da nossa loja quando perguntarem.',
);
assert.equal(storeDecision.classification, 'store_only');
assert.equal(storeDecision.status, 'store_only');

const productCardDecision = classifyFeedbackForReview(
  'Quando o cliente só mandou o card do produto, pergunte qual dúvida ele tem sem falar "card".',
);
assert.equal(productCardDecision.classification, 'global_candidate');

const redacted = sanitizeFeedbackText(
  'Cliente maria@email.com pediu no telefone 1199999-9999 sobre pedido 260408A99K49E7.',
);
assert.equal(
  redacted,
  'Cliente [email] pediu no telefone [telefone] sobre pedido [id].',
);

const context = sanitizeFeedbackJson({
  conversationKey: 'abc123',
  order: { id: '260408A99K49E7', item: { variant: 'Marrom' } },
  messages: [{ content: 'Meu email é maria@email.com' }],
});
assert.deepEqual(context, {
  conversationKey: '[redacted]',
  order: { id: '[id]', item: { variant: 'Marrom' } },
  messages: [{ content: 'Meu email é [email]' }],
});

// eslint-disable-next-line no-console
console.log('[feedback-review] checks passed');
