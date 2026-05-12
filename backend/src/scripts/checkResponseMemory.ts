import assert from 'node:assert/strict';
import {
  buildMemoryCandidate,
  extractMemoryKeywords,
  inferSuggestionContextFromMessages,
  productKeyFromTitle,
  scoreMemoryForContext,
  shouldReuseContextualExample,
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

const subjectOverrideContext = {
  version: 1 as const,
  source: 'shopee_seller_extension',
  intent: 'product_usage',
  product: { title: 'Fruteira de Chao 4 Andares com Rodinhas' },
  order: {
    item: { title: 'Fruteira de Chao 4 Andares com Rodinhas' },
  },
  contextSnapshot: {
    subject: {
      source: 'recent_chat_product',
      title: 'Rodinhas de Reposicao para Fruteira',
      confidence: 0.92,
    },
  },
  messages: [{ role: 'user', content: 'como faço pra resgatar?' }],
};
const subjectCandidate = buildMemoryCandidate({
  userId: 'user-1',
  source: 'accepted_edited_final',
  note: 'É só abrir a mensagem do cupom e usar o código para resgatar as rodinhas.',
  context: subjectOverrideContext,
});
assert.equal(
  subjectCandidate?.productKey,
  productKeyFromTitle('Rodinhas de Reposicao para Fruteira'),
);
assert.equal(
  scoreMemoryForContext(
    {
      intent: 'product_usage',
      productKey: productKeyFromTitle('Kit Vasos Cuia N28 4,4L Suspensos com Gancho'),
      keywordsJson: ['vasos', 'cuia', 'gancho'],
      weight: 3,
    },
    subjectOverrideContext,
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

assert.equal(
  scoreMemoryForContext(
    {
      intent: 'fallback',
      productKey: productKeyFromTitle('Kit Vasos Cuia N28 4,4L Suspensos com Gancho'),
      keywordsJson: ['pedido', 'produto', 'fallback', 'link'],
      weight: 1,
    },
    {
      intent: 'fallback',
      order: {
        status: 'A Pagar',
        item: { title: 'Tênis Casual preto branco academia e corrida' },
      },
      messages: [
        {
          role: 'user',
          content: 'Oii boa tarde. Posso te ajudar com algo pra finalizar a compra?',
        },
      ],
    },
  ),
  0,
);

const productCardOnlyContext = {
  version: 1 as const,
  source: 'product_card_only',
  intent: 'product_card_only',
  product: { title: 'Tênis Casual preto branco academia e corrida' },
  messages: [{ role: 'user', content: 'Produto sem mensagem do comprador.' }],
};
assert.equal(
  scoreMemoryForContext(
    {
      intent: 'product_card_only',
      productKey: null,
      keywordsJson: ['produto sem mensagem', 'foto', 'link'],
      weight: 4,
    },
    productCardOnlyContext,
  ),
  0,
);
assert.equal(
  scoreMemoryForContext(
    {
      intent: 'product_card_only',
      productKey: productKeyFromTitle('Kit Vasos Cuia N28 4,4L Suspensos com Gancho'),
      keywordsJson: ['produto sem mensagem', 'foto', 'link'],
      weight: 4,
      contextJson: {
        source: 'product_card_only',
        intent: 'product_card_only',
        product: { title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho' },
      },
    },
    productCardOnlyContext,
  ),
  0,
);
assert.ok(
  scoreMemoryForContext(
    {
      intent: 'product_card_only',
      productKey: productKeyFromTitle('Tênis Casual preto branco academia e corrida'),
      keywordsJson: ['produto sem mensagem', 'foto', 'corrida'],
      weight: 2,
      contextJson: productCardOnlyContext,
    },
    productCardOnlyContext,
  ) >= 10,
);

const pagarTenisContext = {
  intent: 'fallback',
  order: {
    status: 'A Pagar',
    item: { title: 'Tênis Casual preto branco academia e corrida' },
  },
  messages: [{ role: 'user', content: 'Oii boa tarde. Posso ajudar a finalizar a compra?' }],
};
assert.equal(
  scoreMemoryForContext(
    {
      intent: 'fallback',
      productKey: null,
      keywordsJson: ['finalizar', 'compra', 'link', 'ajudar'],
      weight: 5,
    },
    pagarTenisContext,
  ),
  0,
);
assert.equal(
  shouldReuseContextualExample({
    sourceMetadata: {
      suggestionContext: {
        intent: 'fallback',
        order: {
          status: 'A Pagar',
          item: { title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho' },
        },
      },
    },
    targetContext: pagarTenisContext,
  }),
  false,
);
assert.equal(
  shouldReuseContextualExample({
    sourceMetadata: {
      suggestionContext: {
        intent: 'fallback',
        order: {
          status: 'A Pagar',
          item: { title: 'Tênis Casual preto branco academia e corrida' },
        },
      },
    },
    targetContext: pagarTenisContext,
  }),
  true,
);
assert.equal(
  shouldReuseContextualExample({
    sourceMetadata: null,
    targetContext: productCardOnlyContext,
  }),
  false,
);

// eslint-disable-next-line no-console
console.log('[response-memory] checks passed');
