import assert from 'node:assert/strict';
import {
  buildMemoryCandidate,
  extractMemoryKeywords,
  inferSuggestionContextFromMessages,
  productKeyFromTitle,
  scoreMemoryForContext,
} from '../lib/responseMemory.js';

const context = {
  version: 1 as const,
  source: 'shopee_seller_extension',
  intent: 'product_usage',
  product: {
    title: 'Kit 3 Floreiras com Prato Anti-Dengue 5,6L Jardineiras',
  },
  order: {
    item: {
      title: 'Kit 3 Floreiras com Prato Anti-Dengue 5,6L Jardineiras',
      variant: 'Marrom',
      quantity: 1,
    },
  },
  messages: [
    {
      role: 'user',
      content:
        'Vocês vendem só o pratinho marrom? Estou usando certo dentro do vaso?',
    },
  ],
};

const candidate = buildMemoryCandidate({
  userId: 'user-1',
  source: 'custom_improvement',
  note: 'Os pratinhos ficam embaixo do vaso, não dentro dele. Temos pratinhos avulsos e vou enviar o link.',
  context,
});
assert.ok(candidate);
assert.equal(candidate.intent, 'product_usage');
assert.equal(
  candidate.productKey,
  productKeyFromTitle('Kit 3 Floreiras com Prato Anti-Dengue 5,6L Jardineiras'),
);
assert.ok(candidate.keywords.includes('pratinho'));
assert.ok(candidate.keywords.includes('marrom'));

const sameScore = scoreMemoryForContext(
  {
    intent: candidate.intent,
    productKey: candidate.productKey,
    keywordsJson: candidate.keywords,
    weight: 1,
  },
  context,
);
const unrelatedScore = scoreMemoryForContext(
  {
    intent: candidate.intent,
    productKey: candidate.productKey,
    keywordsJson: candidate.keywords,
    weight: 1,
  },
  {
    intent: 'shopee_redirect',
    product: { title: 'Outro Produto' },
    messages: [{ role: 'user', content: 'Meu pedido atrasou, como rastrear?' }],
  },
);
assert.ok(sameScore >= 10);
assert.ok(unrelatedScore < sameScore);
assert.equal(
  scoreMemoryForContext(
    {
      intent: 'product_usage',
      productKey: candidate.productKey,
      keywordsJson: candidate.keywords,
      weight: 3,
    },
    {
      intent: 'repeat_customer',
      product: { title: 'Kit 3 Floreiras com Prato Anti-Dengue 5,6L Jardineiras' },
      messages: [{ role: 'user', content: 'já é a terceira que compro com vocês' }],
    },
  ),
  0,
);
assert.equal(
  scoreMemoryForContext(
    {
      intent: 'product_usage',
      productKey: productKeyFromTitle('Produto totalmente diferente'),
      keywordsJson: ['termo-sem-relacao'],
      weight: 1,
    },
    context,
  ),
  0,
);

const inferred = inferSuggestionContextFromMessages([
  {
    role: 'user',
    content:
      'PERSONA: teste | INTENT: a mensagem do comprador foi classificada como "product_usage".\nProduto: Kit 3 Floreiras com Prato Anti-Dengue | DADO CONFIRMADO DO PEDIDO: a variação/cor comprada é "Marrom".',
  },
  { role: 'user', content: 'Vocês venderiam só o pratinho marrom?' },
]);
assert.equal(inferred?.intent, 'product_usage');
assert.equal(inferred?.product?.title, 'Kit 3 Floreiras com Prato Anti-Dengue');
assert.equal(inferred?.order?.item?.variant, 'Marrom');

const keywords = extractMemoryKeywords('Não peça confirmação de cor visível no pedido', {
  intent: 'product_usage',
  order: { item: { variant: 'Marrom' } },
});
assert.ok(keywords.includes('pedido'));
assert.ok(keywords.includes('marrom'));

// eslint-disable-next-line no-console
console.log('[response-memory] checks passed');
