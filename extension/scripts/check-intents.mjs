import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../src/content/inline/buildPrompt.ts');
const source = readFileSync(sourcePath, 'utf8');
const suggestionsGenSource = readFileSync(
  path.resolve(__dirname, '../src/content/inline/suggestionsGen.ts'),
  'utf8',
);
const localSuggestionsPath = path.resolve(
  __dirname,
  '../src/content/inline/localSuggestions.ts',
);
const localSuggestionsSource = readFileSync(localSuggestionsPath, 'utf8');
const suggestionDeckSource = readFileSync(
  path.resolve(__dirname, '../src/content/inline/SuggestionDeck.tsx'),
  'utf8',
);
const toolbarSource = readFileSync(
  path.resolve(__dirname, '../src/content/inline/Toolbar.tsx'),
  'utf8',
);
const shopeeDomSource = readFileSync(
  path.resolve(__dirname, '../src/content/dom/shopee.ts'),
  'utf8',
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
  fileName: sourcePath,
});

const module = { exports: {} };
const context = {
  module,
  exports: module.exports,
  require(id) {
    throw new Error(`Unexpected runtime import in intent check: ${id}`);
  },
};
vm.runInNewContext(outputText, context, { filename: 'buildPrompt.cjs' });

const localSuggestionsModule = { exports: {} };
const localSuggestionsContext = {
  module: localSuggestionsModule,
  exports: localSuggestionsModule.exports,
  require(id) {
    if (id === './buildPrompt') return module.exports;
    throw new Error(`Unexpected runtime import in local suggestion check: ${id}`);
  },
};
vm.runInNewContext(
  ts.transpileModule(localSuggestionsSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: localSuggestionsPath,
  }).outputText,
  localSuggestionsContext,
  { filename: 'localSuggestions.cjs' },
);

const {
  buildBatchPromptMessages,
  classifyIntent,
  conversationSubjectShortMention,
  currentBuyerTurnText,
  extractKnownBuyerFacts,
  getSellerDraftStances,
  getStancesForIntent,
  parseBatchResponse,
  productShortMention,
  SELLER_DRAFT_REWRITE_FIDELITY,
  visibleContextKey,
} = module.exports;
const { buildHighConfidenceLocalSuggestions } = localSuggestionsModule.exports;
if (typeof classifyIntent !== 'function') {
  throw new Error('classifyIntent was not exported');
}
if (
  typeof buildBatchPromptMessages !== 'function' ||
  typeof conversationSubjectShortMention !== 'function' ||
  typeof currentBuyerTurnText !== 'function' ||
  typeof extractKnownBuyerFacts !== 'function' ||
  typeof getSellerDraftStances !== 'function' ||
  typeof getStancesForIntent !== 'function' ||
  typeof parseBatchResponse !== 'function' ||
  typeof productShortMention !== 'function' ||
  typeof SELLER_DRAFT_REWRITE_FIDELITY !== 'number' ||
  typeof visibleContextKey !== 'function'
) {
  throw new Error('Prompt helpers were not exported');
}
if (typeof buildHighConfidenceLocalSuggestions !== 'function') {
  throw new Error('Local suggestion helper was not exported');
}

const buyer = (text) => ({ role: 'buyer', text });
const seller = (text) => ({ role: 'seller', text });

const cases = [
  {
    name: 'usage and spare part question is not Shopee redirect',
    messages: [
      buyer('Comprei um kit com 3 floreiras. Não veio com furo. Vocês venderiam só o pratinho marrom? Eu estou usando certo?'),
    ],
    hasProduct: true,
    intent: 'product_usage',
  },
  {
    name: 'negative product feedback is complaint',
    messages: [buyer('Produto não fecha direito. Não gostei. Não compraria de novo')],
    hasProduct: true,
    intent: 'complaint',
  },
  {
    name: 'broken assembly spare-part request stays with store-side usage flow',
    messages: [
      buyer('Oii'),
      buyer('Tudo bem?'),
      buyer('Vcs não tem um pezinho pra vender separado?'),
      buyer('Na montagem acabou quebrando'),
    ],
    hasProduct: true,
    intent: 'product_usage',
  },
  {
    name: 'named haste request from visible product is product_usage',
    messages: [buyer('Ola, você vende essa haste igual desse vaso?')],
    hasProduct: true,
    intent: 'product_usage',
  },
  {
    name: 'bare product card asks for buyer doubt',
    messages: [
      buyer('ProdutoKit 2 Vasos Redondos Pequeno 1,5L com Prato Anti-Dengue Plástico Resistente para Jardim e VarandaR$20,90 - R$21,90R$32,90'),
    ],
    hasProduct: true,
    intent: 'product_card_only',
  },
  {
    name: 'bare product card with no explicit question is product_card_only',
    messages: [
      buyer('ProdutoHastes 47cm para Vaso Cuia Suspenso com Gancho Reforçado 3 PontasR$11,90 - R$17,90R$32,90'),
    ],
    hasProduct: true,
    intent: 'product_card_only',
  },
  {
    name: 'Shopee question-card shell without buyer text is product_card_only',
    messages: [
      buyer('Você está perguntando sobre esse produto Porta Escovas de Dente e Pasta com Tampa Plástico Para 5 Escovas Organizador Banheiro Viagem R$22,88 - R$22,90 R$27,90 Visualizar na Loja Visualizar na Central de Vendas'),
    ],
    hasProduct: true,
    intent: 'product_card_only',
  },
  {
    name: 'product title containing rodinhas is product_card_only, not usage',
    messages: [
      buyer('Fruteira de Chão 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso para Cozinha e Frutas R$67,89 R$98,90 Visualizar na Loja Visualizar na Central de Vendas'),
    ],
    hasProduct: true,
    intent: 'product_card_only',
  },
  {
    name: 'pure greeting with product context stays greeting',
    messages: [buyer('Oii, tudo bem?')],
    hasProduct: true,
    intent: 'greeting',
  },
  {
    name: 'thanks with product context stays gratitude',
    messages: [
      seller('Recriamos o cupom para você. Se precisar de ajuda para aplicar, estamos à disposição!'),
      buyer('Obrigada!'),
    ],
    hasProduct: true,
    intent: 'gratitude',
  },
  {
    name: 'short thanks is not product inquiry',
    messages: [buyer('Valeu pela ajuda')],
    hasProduct: true,
    intent: 'gratitude',
  },
  {
    name: 'thanks plus resolved blessing is gratitude closure',
    messages: [
      seller('Perfeito! Separei um cupom pra você resgatar 2 rodinhas. O código é AMBIH6RAS.'),
      buyer('Muito obrigada, que Deus te abençoe sempre, deu certo 🙏'),
    ],
    hasProduct: true,
    intent: 'gratitude',
  },
  {
    name: 'short ok after resolved delivery stays acknowledgement',
    messages: [
      buyer('Obrigado chegou em casa com sucesso'),
      seller('Que bom que seu pedido chegou! Se precisar de algo mais, estamos aqui para ajudar.'),
      buyer('Ok'),
    ],
    hasProduct: true,
    intent: 'acknowledgement',
  },
  {
    name: 'standalone confirmation is not product inquiry',
    messages: [buyer('Tá bom')],
    hasProduct: true,
    intent: 'acknowledgement',
  },
  {
    name: 'payment update with product context is not product inquiry',
    messages: [
      buyer('ProdutoPeças de Reposição para Fruteira Rainha 3 e 4 Andares Cestas Hastes e Rodinhas Plástico ResistenteR$12,90 - R$48,90'),
      seller('Boa tarde! Acabamos de incluir novas unidades das peças de reposição.'),
      buyer('Oi bom dia'),
      buyer('Já fiz ontem o pagamento'),
    ],
    hasProduct: true,
    intent: 'payment_confirmation',
  },
  {
    name: 'pending order checkout help stays payment_confirmation',
    messages: [
      buyer('Oii boa tarde'),
      buyer('Tudo bem? Meu nome é Amanda... vi que gostou dos nossos tênis! Posso te ajudar com algo pra finalizar a compra?'),
    ],
    hasProduct: true,
    order: {
      text: 'Status do pedido: A Pagar. Total do pedido: R$163,48.',
      status: 'A Pagar',
      item: {
        title: 'Tênis Casual preto branco academia e corrida',
      },
    },
    intent: 'payment_confirmation',
  },
  {
    name: 'split buyer turn send today with quantity and color is order_preference',
    messages: [buyer('Oi'), buyer('Pode enviar hj, por favor?'), buyer('2 pretas')],
    hasProduct: true,
    order: {
      text: 'Status do pedido: A Enviar. Total do pedido: R$20,75.',
      status: 'A Enviar',
      item: {
        title: 'Saboneteiras ovais',
        quantity: 2,
      },
    },
    intent: 'order_preference',
  },
  {
    name: 'urgent pre-shipment send request is order_preference',
    messages: [
      buyer('Boa noite, tudo bem? Será que poderia enviar meu pedido o mais rápido? To precisando com urgência'),
    ],
    hasProduct: true,
    order: {
      text: 'Status do pedido: A Enviar. Total do pedido: R$67,90.',
      status: 'A Enviar',
      item: {
        title: 'Fruteira de Chão 4 Andares com Rodinhas',
      },
    },
    intent: 'order_preference',
  },
  {
    name: 'pending order dispatch delay is order_preference not delivery_issue',
    messages: [buyer('Demora ainda despachar?')],
    hasProduct: true,
    order: {
      text: 'Status do pedido: A Enviar. Total do pedido: R$115,34.',
      status: 'A Enviar',
      item: {
        title: 'Pote Extra-pequeno Baixo Marmita SlimLock 300ml Plástico Translúcido',
      },
    },
    intent: 'order_preference',
  },
  {
    name: 'dispatch delay question is order_preference even before sidebar status loads',
    messages: [buyer('Demora ainda despachar?')],
    hasProduct: true,
    order: null,
    intent: 'order_preference',
  },
  {
    name: 'dispatch delay reads pre-shipment status from order text',
    messages: [buyer('Demora ainda despachar?')],
    hasProduct: true,
    order: {
      text: 'O cliente está perguntando sobre esse pedido. ID do Pedido: 2605. A Enviar. Enviar até: 22/04/2026.',
      item: {
        title: 'Pote Extra-pequeno Baixo Marmita SlimLock 300ml Plástico Translúcido',
      },
    },
    intent: 'order_preference',
  },
  {
    name: 'delivered today update is positive closure',
    messages: [buyer('Oi boa tarde'), buyer('o meu pedido foi entregue hj')],
    hasProduct: false,
    intent: 'order_delivered_confirmation',
  },
  {
    name: 'positive purchase feedback is positive closure',
    messages: [buyer('Gostei muito da minha compra muito bom')],
    hasProduct: true,
    intent: 'order_delivered_confirmation',
  },
  {
    name: 'new delivered update overrides old not-received logistics context',
    messages: [
      buyer('Eu n recebi meu pedido'),
      buyer('O entregador deu baixa sem me entregar o produto'),
      seller('Vou enviar o botão de contato com a Shopee abaixo.'),
      buyer('Oi boa tarde'),
      buyer('o meu pedido foi entregue hj'),
    ],
    hasProduct: false,
    intent: 'order_delivered_confirmation',
  },
  {
    name: 'agency pickup and refund context redirects to Shopee',
    messages: [
      buyer('Meu pedido está pedindo para retirar na agência e não tenho como ir'),
      buyer('Façam meu reembolso por favor'),
      buyer('Eu n irei na agência retirar'),
    ],
    hasProduct: false,
    intent: 'shopee_redirect',
  },
  {
    name: 'broken product plus refund request redirects to Shopee transport flow',
    messages: [
      buyer('Fiz um pedido na loja'),
      buyer('Qro meu reembolso'),
      buyer('Minha fruteira veio quebrada'),
    ],
    hasProduct: true,
    intent: 'shopee_redirect',
  },
  {
    name: 'late delivery is tracking/support, not return flow',
    messages: [buyer('Demora na entrega'), buyer('Entrega atrasada')],
    hasProduct: true,
    intent: 'delivery_issue',
  },
  {
    name: 'delivered status without delivery is tracking/support',
    messages: [
      buyer('Eu n recebi meu pedido'),
      buyer('O entregador deu baixa sem me entregar o produto'),
      buyer('No dia 25 d abril as 20:23'),
    ],
    hasProduct: true,
    intent: 'delivery_issue',
  },
  {
    name: 'freight question is not treated as late delivery',
    messages: [buyer('Qual o valor do frete?')],
    hasProduct: true,
    intent: 'open_question',
  },
  {
    name: 'confused follow-up after wrong-item complaint stays complaint',
    messages: [
      buyer('Veio seis vasos, dois grandes e quatro pequenos. Muito diferente do meu pedido'),
      buyer('????'),
    ],
    hasProduct: true,
    intent: 'complaint',
  },
  {
    name: 'repeat customer is recognized as loyalty context',
    messages: [seller('Aguardo seu retorno'), buyer('já é a terceira q compro c vcs')],
    hasProduct: true,
    intent: 'repeat_customer',
  },
  {
    name: 'possui/possuem question is yes-no',
    messages: [buyer('Oi. Possuem o braço para suspender essa floreira?')],
    hasProduct: true,
    intent: 'yes_no_question',
  },
  {
    name: 'short color availability question is yes-no, not order preference',
    messages: [buyer('Tem branco')],
    hasProduct: true,
    intent: 'yes_no_question',
  },
  {
    name: 'denied color follow-up is not order preference',
    messages: [
      seller('No branco, no momento não temos, mas temos na cor bege.'),
      buyer('Estava querendo branco'),
    ],
    hasProduct: true,
    intent: 'fallback',
  },
  {
    name: 'binary product feature question is yes-no',
    messages: [buyer('Os pratos são grudados no vaso?')],
    hasProduct: true,
    intent: 'yes_no_question',
  },
  {
    name: 'missing piece remains store-side complaint',
    messages: [buyer('este faltou 8, para encaixar 2 cestas'), buyer('e veio faltando 1 desse')],
    hasProduct: true,
    intent: 'complaint',
  },
];

let failed = 0;
for (const item of cases) {
  const actual = classifyIntent(item.messages, item.hasProduct, item.order ?? null);
  if (actual !== item.intent) {
    failed += 1;
    console.error(`FAIL ${item.name}: expected ${item.intent}, got ${actual}`);
  }
}

const productOnlyMessages = [buyer('[produto enviado sem mensagem]')];
const productOnlyIntent = classifyIntent(productOnlyMessages, true);
const productOnlyPrompt = buildBatchPromptMessages({
  scraped: productOnlyMessages,
  product: {
    img: '',
    title: 'Kit 2 Vasos Redondos Pequeno 1,5L com Prato Anti-Dengue Plástico Resistente para Jardim e Varanda',
    desc: '',
  },
  order: null,
  intent: productOnlyIntent,
  stances: getStancesForIntent(productOnlyIntent),
  length: 'curto',
  useEmojis: false,
  variationProfile: 'mais conversacional: frases curtas, naturais e próximas, como chat real',
})
  .map((m) => m.content)
  .join('\n');

for (const forbidden of ['ProdutoKit', 'Produto enviado', 'card do produto']) {
  if (productOnlyPrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL product-card-only prompt leaked unnatural phrase: ${forbidden}`);
  }
}
for (const forbidden of ['Claro! Posso te ajudar', 'começar com conector ("Claro"']) {
  if (productOnlyPrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL product-card-only prompt still encourages bad agreement opener: ${forbidden}`);
  }
}
for (const required of [
  'REGRA DE DIVERSIDADE CRÍTICA',
  'PRODUTO SEM PERGUNTA',
  'PERFIL DE VARIAÇÃO DESTA RODADA',
  'VARIAÇÃO DESTA GERAÇÃO',
  'mais conversacional',
  'nenhuma resposta deve começar com "Claro"',
  'não comece com "Claro"',
  'ABERTURA diferente',
  'ESTRUTURA diferente',
  'ÂNGULO diferente',
  'FINAL diferente',
  'VOCABULÁRIO diferente',
  'não termine as 3 respostas com "que eu te ajudo"',
  'não termine todas as respostas com "que eu te ajudo" nem repita "qual dúvida surgiu"',
  'FRASES PROIBIDAS NESTE CASO',
  'chamou atenção',
  'por onde quer começar',
  'forma bem direta',
  'escuta ativa + contexto específico + próximo passo',
  'As 3 respostas precisam ser realmente diferentes',
  '1ª resposta humana',
  'Olá,',
  'Nome curto para falar do produto: os vasos redondos',
  'sobre os vasos redondos',
  'AJUDA GUIADA',
  'ACOLHEDORA',
  'PADRÃO DE ATENDIMENTO',
  'comprador só enviou/selecionou os vasos redondos',
  'sem pergunta escrita',
  'disponibilidade/catálogo/variação/boa saída',
  'Não confirme estoque, disponibilidade, catálogo, boa saída ou variação',
]) {
  if (!productOnlyPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL product-card-only prompt missing diversity guardrail: ${required}`);
  }
}

const cuiaMention = productShortMention(
  {
    img: '',
    title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho para Pendurar Plantas Pendente Teto Varanda Samambaia',
    desc: '',
  },
  null,
);
if (cuiaMention !== 'os vasos cuia') {
  failed += 1;
  console.error(`FAIL product short mention for vasos cuia: ${cuiaMention}`);
}

for (const required of [
  'VARIATION_PROFILES',
  'pickVariationProfile',
  'variationProfile',
  'force: opts.force',
  'SUGGEST_CACHE_SCHEMA',
  'cachedSuggestionsMatchStances',
  'buildSuggestClientRequestId',
  'buildMediaAttachmentsForSuggestion',
  'clientRequestId',
  'idempotentReplay',
  'mediaAttachments',
  'facts.colors.length',
  'não vamos mandar aleatória',
]) {
  if (!suggestionsGenSource.includes(required)) {
    failed += 1;
    console.error(`FAIL suggestions generation missing variation support: ${required}`);
  }
}

for (const required of [
  'useEffect',
  'setHint(state.customInstruction)',
  'panelStore.set(\'customInstruction\', trimmedHint)',
]) {
  if (!toolbarSource.includes(required)) {
    failed += 1;
    console.error(`FAIL toolbar stale draft guard missing: ${required}`);
  }
}

const replacementPartsMention = productShortMention(
  {
    img: '',
    title: 'Peças de Reposição para Fruteira Rainha 3 e 4 Andares Cestas Hastes e Rodinhas Plástico Resistente',
    desc: '',
  },
  null,
);
if (replacementPartsMention !== 'as peças de reposição') {
  failed += 1;
  console.error(`FAIL product short mention for replacement parts: ${replacementPartsMention}`);
}

const fruitStandMention = productShortMention(
  {
    img: '',
    title: 'Fruteira de Chão 3 ou 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso para Cozinha Frutas',
    desc: '',
  },
  null,
);
if (fruitStandMention !== 'a fruteira') {
  failed += 1;
  console.error(`FAIL fruteira with rodinhas should not become replacement parts: ${fruitStandMention}`);
}

const toothbrushHolderMention = productShortMention(
  {
    img: '',
    title: 'Porta Escovas de Dente e Pasta com Tampa Plástico Para 5 Escovas Organizador Banheiro Viagem',
    desc: '',
  },
  null,
  null,
);
if (toothbrushHolderMention !== 'o porta escovas') {
  failed += 1;
  console.error(`FAIL porta escovas should get specific short mention: ${toothbrushHolderMention}`);
}

const flatwareHolderMention = productShortMention(
  {
    img: '',
    title: 'Porta Talheres com Tampa 6 Divisórias para Gaveta em Plástico Resistente Organizador',
    desc: '',
  },
  null,
  null,
);
if (flatwareHolderMention !== 'o porta talheres') {
  failed += 1;
  console.error(`FAIL porta talheres should get specific short mention: ${flatwareHolderMention}`);
}

const fruitStandPrompt = buildBatchPromptMessages({
  scraped: [buyer('[produto enviado sem mensagem]')],
  product: {
    img: '',
    title: 'Fruteira de Chão 3 ou 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso para Cozinha Frutas',
    desc: '',
  },
  order: null,
  intent: 'product_card_only',
  stances: getStancesForIntent('product_card_only'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');
if (!fruitStandPrompt.includes('Nome curto para falar do produto: a fruteira')) {
  failed += 1;
  console.error('FAIL fruteira prompt missing correct short product name');
}
if (fruitStandPrompt.includes('Nome curto para falar do produto: as peças de reposição')) {
  failed += 1;
  console.error('FAIL fruteira prompt leaked replacement parts short name');
}

const fruitStandTitleOnlyMessages = [
  buyer(
    'Fruteira de Chão 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso para Cozinha e Frutas R$67,89 R$98,90 Visualizar na Loja Visualizar na Central de Vendas',
  ),
];
const fruitStandTitleOnlyIntent = classifyIntent(fruitStandTitleOnlyMessages, true);
const fruitStandTitleOnlyPrompt = buildBatchPromptMessages({
  scraped: fruitStandTitleOnlyMessages,
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso para Cozinha e Frutas',
    desc: '',
  },
  order: null,
  intent: fruitStandTitleOnlyIntent,
  stances: getStancesForIntent(fruitStandTitleOnlyIntent),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');
if (!fruitStandTitleOnlyPrompt.includes('comprador só enviou/selecionou a fruteira')) {
  failed += 1;
  console.error('FAIL fruteira title-only prompt did not stay in product-only flow');
}
if (!fruitStandTitleOnlyPrompt.includes('[comprador enviou/selecionou o produto sem pergunta escrita]')) {
  failed += 1;
  console.error('FAIL fruteira title-only prompt did not sanitize buyer title in history');
}
if (fruitStandTitleOnlyPrompt.includes('DADO INFORMADO PELO COMPRADOR: peça mencionada: rodinha')) {
  failed += 1;
  console.error('FAIL fruteira title-only prompt treated title rodinhas as buyer fact');
}
if (!fruitStandTitleOnlyPrompt.includes('palavras do nome do produto, como rodinha')) {
  failed += 1;
  console.error('FAIL fruteira title-only prompt missing title-word guardrail');
}

const wallmeilanProduct = {
  img: '',
  title: 'Fruteira de Chão 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso para Cozinha e Frutas',
  desc: '',
};
const wallmeilanWithReplacementLink = [
  buyer('Boa tarde tudo bem? Eu comprei a fruteira, essa já é a terceira que compro com vcs, mas veio dois pezinhos trincados.'),
  seller('Perfeito! Separei um cupom pra você resgatar 2 rodinhas 😊 O código é AMBIH6RAS.'),
  seller('Escolhemos para você - compre agora! Peças de Reposição para Fruteira Rainha Rodinha,Kit com 2 R$18,90 x1 Visualizado'),
  buyer('Como faço para resgatar?'),
];
const wallmeilanSubject = conversationSubjectShortMention(
  wallmeilanWithReplacementLink,
  wallmeilanProduct,
  null,
);
if (wallmeilanSubject !== 'as rodinhas') {
  failed += 1;
  console.error(`FAIL recent replacement link should become active subject: ${wallmeilanSubject}`);
}
const wallmeilanRedeemPrompt = buildBatchPromptMessages({
  scraped: wallmeilanWithReplacementLink,
  product: wallmeilanProduct,
  order: null,
  intent: 'open_question',
  stances: getStancesForIntent('open_question'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');
for (const required of [
  'Assunto mais recente da conversa: Peças de Reposição para Fruteira Rainha Rodinha,Kit com 2',
  'Produto do topo da conversa: Fruteira de Chão 4 Andares',
  'Nome curto para falar do produto: as rodinhas',
  'o produto do topo da conversa é anterior',
]) {
  if (!wallmeilanRedeemPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL replacement-link prompt missing recent-subject guardrail: ${required}`);
  }
}

const paymentPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('ProdutoPeças de Reposição para Fruteira Rainha 3 e 4 Andares Cestas Hastes e Rodinhas Plástico ResistenteR$12,90 - R$48,90'),
    seller('Boa tarde! Acabamos de incluir novas unidades das peças de reposição.'),
    buyer('Oi bom dia'),
    buyer('Já fiz ontem o pagamento'),
  ],
  product: {
    img: '',
    title: 'Peças de Reposição para Fruteira Rainha 3 e 4 Andares Cestas Hastes e Rodinhas Plástico Resistente',
    desc: '',
  },
  order: null,
  intent: 'payment_confirmation',
  stances: getStancesForIntent('payment_confirmation'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'comprador informou que já fez pagamento',
  'A resposta deve acompanhar pagamento/pedido',
  'Shopee processa/valida o pagamento',
  'NÃO diga que o produto está disponível',
  'Nome curto para falar do produto: as peças de reposição',
]) {
  if (!paymentPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL payment prompt missing guardrail: ${required}`);
  }
}
if (paymentPrompt.includes('confirme que o produto compartilhado está disponível')) {
  failed += 1;
  console.error('FAIL payment prompt leaked product_inquiry stance');
}

const deliveredConfirmationPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Eu n recebi meu pedido'),
    seller('Vou enviar o botão de contato com a Shopee abaixo.'),
    buyer('Oi boa tarde'),
    buyer('o meu pedido foi entregue hj'),
  ],
  product: null,
  order: null,
  intent: 'order_delivered_confirmation',
  stances: getStancesForIntent('order_delivered_confirmation'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'comprador avisou que o pedido foi entregue/chegou',
  'é fechamento positivo',
  'Que bom que chegou',
  'não oriente rastreio',
  'não fale com suporte da Shopee',
  'não mencione transportadora',
  'não reabra hipótese de problema/defeito no produto',
  'não trate como atraso',
]) {
  if (!deliveredConfirmationPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL delivered-confirmation prompt missing closure guardrail: ${required}`);
  }
}
for (const forbidden of [
  'REGRA DE ATRASO',
  'REGRA DE TRANSPORTADORA',
  'Ver detalhes/Rastrear entrega',
  'Solicitar devolução',
]) {
  if (deliveredConfirmationPrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL delivered-confirmation prompt leaked delivery/return flow: ${forbidden}`);
  }
}

const colorPreferenceMessages = [
  buyer('Boa noite, efetuei a compra e só pra confirmar a cor é cinza, na falta por favor me avisa pra estar vendo outra, nao mandar aleatória.. é pra um menino..'),
];
const colorPreferenceFacts = extractKnownBuyerFacts(colorPreferenceMessages);
if (!colorPreferenceFacts.colors.includes('cinza')) {
  failed += 1;
  console.error(`FAIL color preference facts did not capture cinza: ${JSON.stringify(colorPreferenceFacts)}`);
}
const colorPreferencePrompt = buildBatchPromptMessages({
  scraped: colorPreferenceMessages,
  product: {
    img: '',
    title: 'Marmita 900ml c/ Porta Talheres e Travas Pote Reutilizável Micro-ondas Freezer Plástico BPA Free',
    desc: '',
  },
  order: {
    text: 'PEDIDO A Enviar Marmita 900ml c/ Porta Talheres e Travas R$26,90',
    status: 'A Enviar',
    item: {
      title: 'Marmita 900ml c/ Porta Talheres e Travas',
      price: 'R$26,90',
    },
  },
  intent: 'fallback',
  stances: getStancesForIntent('fallback'),
  length: 'medio',
  useEmojis: true,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'PLANO DE ATENDIMENTO ANTES DE ESCREVER',
  'action',
  'facts_to_use',
  'forbidden_topics',
  'order_preference',
  'vamos separar/enviar/seguir a cor pedida/cinza',
  'não mandar aleatória',
  'cor/variação mencionada: cinza',
  'NÃO peça para confirmar essa mesma cor',
]) {
  if (!colorPreferencePrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL smart color-preference prompt missing planner guardrail: ${required}`);
  }
}

const splitPreferenceMessages = [
  buyer('Oi'),
  buyer('Pode enviar hj, por favor?'),
  buyer('2 pretas'),
];
const splitPreferenceTurn = currentBuyerTurnText(splitPreferenceMessages, true);
if (splitPreferenceTurn !== 'Oi Pode enviar hj, por favor? 2 pretas') {
  failed += 1;
  console.error(`FAIL split preference current turn text: ${splitPreferenceTurn}`);
}
const splitPreferenceIntent = classifyIntent(splitPreferenceMessages, true, {
  text: 'Status do pedido: A Enviar. 2 unidades.',
  status: 'A Enviar',
  item: { title: 'Saboneteiras ovais', quantity: 2 },
});
const splitPreferencePrompt = buildBatchPromptMessages({
  scraped: splitPreferenceMessages,
  product: {
    img: '',
    title: 'Saboneteiras ovais pretas',
    desc: '',
  },
  order: {
    text: 'Status do pedido: A Enviar. Total do pedido: R$20,75.',
    status: 'A Enviar',
    item: { title: 'Saboneteiras ovais', quantity: 2 },
  },
  intent: splitPreferenceIntent,
  stances: getStancesForIntent(splitPreferenceIntent),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');
for (const required of [
  'TURNO ATUAL DO COMPRADOR',
  'Pode enviar hj, por favor? 2 pretas',
  'order_preference',
  'pedido para enviar hoje',
  'separar/enviar 2 unidades pretas',
  'não pergunte qual dúvida',
]) {
  if (!splitPreferencePrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL split preference prompt missing turn guardrail: ${required}`);
  }
}
for (const forbidden of ['comprador só enviou/selecionou', 'PRODUTO SEM PERGUNTA']) {
  if (splitPreferencePrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL split preference prompt leaked product-card flow: ${forbidden}`);
  }
}

const urgentSendMessages = [
  buyer('Boa noite, tudo bem? Será que poderia enviar meu pedido o mais rápido? To precisando com urgência'),
];
const urgentSendIntent = classifyIntent(urgentSendMessages, true, {
  text: 'Status do pedido: A Enviar. Total do pedido: R$67,90.',
  status: 'A Enviar',
  item: { title: 'Fruteira de Chão 4 Andares com Rodinhas' },
});
if (urgentSendIntent !== 'order_preference') {
  failed += 1;
  console.error(`FAIL urgent send request intent should be order_preference: ${urgentSendIntent}`);
}
const urgentSendPrompt = buildBatchPromptMessages({
  scraped: urgentSendMessages,
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas',
    desc: '',
  },
  order: {
    text: 'Status do pedido: A Enviar. Total do pedido: R$67,90.',
    status: 'A Enviar',
    item: { title: 'Fruteira de Chão 4 Andares com Rodinhas' },
  },
  intent: urgentSendIntent,
  stances: getStancesForIntent(urgentSendIntent),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');
for (const required of [
  'order_preference',
  'enviar mais rápido',
  'urgente',
  'priorizar/separar para o envio',
  'não classifique como produto sem pergunta',
]) {
  if (!urgentSendPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL urgent send prompt missing operational guardrail: ${required}`);
  }
}
for (const forbidden of [
  'SITUAÇÃO: atraso, demora, rastreio',
  'REGRA DE ATRASO',
  'Ver detalhes/Rastrear entrega',
  'Solicitar devolução',
]) {
  if (urgentSendPrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL urgent send prompt leaked logistics/return flow: ${forbidden}`);
  }
}

const pendingDispatchMessages = [buyer('Demora ainda despachar?')];
const pendingDispatchOrder = {
  text: 'Status do pedido: A Enviar. Total do pedido: R$115,34.',
  status: 'A Enviar',
  item: { title: 'Pote Extra-pequeno Baixo Marmita SlimLock 300ml Plástico Translúcido' },
};
const pendingDispatchIntent = classifyIntent(pendingDispatchMessages, true, pendingDispatchOrder);
if (pendingDispatchIntent !== 'order_preference') {
  failed += 1;
  console.error(
    `FAIL pending dispatch question should be order_preference: ${pendingDispatchIntent}`,
  );
}
const pendingDispatchPrompt = buildBatchPromptMessages({
  scraped: pendingDispatchMessages,
  product: {
    img: '',
    title: 'Pote Extra-pequeno Baixo Marmita SlimLock 300ml Plástico Translúcido',
    desc: '',
  },
  order: pendingDispatchOrder,
  intent: pendingDispatchIntent,
  stances: getStancesForIntent(pendingDispatchIntent),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');
for (const required of [
  'REGRA DE PRÉ-DESPACHO',
  'Não trate como atraso de transporte',
  'não fale de rastreio, transportadora, suporte da Shopee ou devolução',
]) {
  if (!pendingDispatchPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL pending dispatch prompt missing pre-shipment guardrail: ${required}`);
  }
}
for (const forbidden of [
  'SITUAÇÃO: atraso, demora, rastreio',
  'REGRA DE ATRASO',
  'Ver detalhes/Rastrear entrega',
  'Solicitar devolução',
]) {
  if (pendingDispatchPrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL pending dispatch prompt leaked delivery/return flow: ${forbidden}`);
  }
}

const activeVaseProduct = {
  img: '',
  title: 'Kit 2 Vasos Redondos Pequeno 1,5L com Prato Anti-Dengue Plástico Resistente para Jardim e Varanda',
  desc: '',
};
const staleCuttingBoardOrder = {
  text: 'PRODUTO Tábua de Corte Retangular Bambu Cozinha R$29,90 PEDIDO',
  item: {
    title: 'Tábua de Corte Retangular Bambu Cozinha',
    variant: 'Bambu',
    sku: 'TABUA-1',
    price: 'R$29,90',
  },
  facts: ['Produto comprado: Tábua de Corte Retangular Bambu Cozinha.'],
};
const activeProductMention = productShortMention(activeVaseProduct, staleCuttingBoardOrder);
if (activeProductMention !== 'os vasos redondos') {
  failed += 1;
  console.error(`FAIL active chat product should beat stale sidebar product: ${activeProductMention}`);
}
const staleSidebarContextKey = visibleContextKey(activeVaseProduct, staleCuttingBoardOrder);
if (/t[aá]bua|TABUA|Bambu/i.test(staleSidebarContextKey)) {
  failed += 1;
  console.error(`FAIL visible context key leaked stale sidebar product: ${staleSidebarContextKey}`);
}

const staleSidebarPrompt = buildBatchPromptMessages({
  scraped: [buyer('[produto enviado sem mensagem]')],
  product: activeVaseProduct,
  order: staleCuttingBoardOrder,
  intent: 'product_card_only',
  stances: getStancesForIntent('product_card_only'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');
if (!staleSidebarPrompt.includes('Produto ativo da conversa')) {
  failed += 1;
  console.error('FAIL stale-sidebar prompt should mark active product');
}
if (!staleSidebarPrompt.includes('sidebar/pedido parece mencionar outro produto')) {
  failed += 1;
  console.error('FAIL stale-sidebar prompt should warn about divergent sidebar product');
}
if (/t[aá]bua de corte|TABUA|Bambu/i.test(staleSidebarPrompt)) {
  failed += 1;
  console.error(`FAIL stale-sidebar prompt leaked old product data: ${staleSidebarPrompt}`);
}

const productOnlyAfterAutoGreetingPrompt = buildBatchPromptMessages({
  scraped: [
    seller(
      'Olá! 👋 Você está falando com a equipe da Ambienta Utilidades. É um prazer te atender! Envie sua pergunta ou pedido e retornaremos o mais rápido possível',
    ),
    buyer('[produto enviado sem mensagem]'),
  ],
  product: {
    img: '',
    title: 'Kit 2 Vasos Redondos Pequeno 1,5L com Prato Anti-Dengue Plástico Resistente para Jardim e Varanda',
    desc: '',
  },
  order: null,
  intent: 'product_card_only',
  stances: getStancesForIntent('product_card_only'),
  length: 'curto',
  useEmojis: false,
  now: new Date('2026-04-26T21:00:00-03:00'),
})
  .map((m) => m.content)
  .join('\n');

if (!productOnlyAfterAutoGreetingPrompt.includes('1ª resposta humana')) {
  failed += 1;
  console.error('FAIL automatic store greeting should not block first human greeting');
}
if (!productOnlyAfterAutoGreetingPrompt.includes('Olá, boa noite!')) {
  failed += 1;
  console.error('FAIL first human prompt should include a warm time-aware greeting example');
}

const productOnlyAfterHumanReplyPrompt = buildBatchPromptMessages({
  scraped: [
    seller('Boa noite! Me fala qual é sua dúvida que te ajudo.'),
    buyer('[produto enviado sem mensagem]'),
  ],
  product: {
    img: '',
    title: 'Kit 2 Vasos Redondos Pequeno 1,5L com Prato Anti-Dengue Plástico Resistente para Jardim e Varanda',
    desc: '',
  },
  order: null,
  intent: 'product_card_only',
  stances: getStancesForIntent('product_card_only'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

if (!productOnlyAfterHumanReplyPrompt.includes('Conversa em andamento')) {
  failed += 1;
  console.error('FAIL real human seller reply should switch prompt to ongoing conversation');
}

const gratitudePrompt = buildBatchPromptMessages({
  scraped: [
    seller('Recriamos o cupom para você. Se precisar de ajuda para aplicar, estamos à disposição!'),
    buyer('Obrigada!'),
  ],
  product: {
    img: '',
    title: 'Kit 3 Floreiras com Prato Anti-Dengue 5,6L Jardineiras Vasos Plásticos Retangulares Diversas Cores',
    desc: '',
  },
  order: null,
  intent: 'gratitude',
  stances: getStancesForIntent('gratitude'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'o comprador apenas agradeceu',
  'É fechamento de conversa',
  'De nada',
  'Imagina',
  'Por nada',
  'não mencione produto, cupom, pedido',
  'não dê nova saudação',
]) {
  if (!gratitudePrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL gratitude prompt missing closure guardrail: ${required}`);
  }
}
if (gratitudePrompt.includes('confirme que o produto compartilhado está disponível')) {
  failed += 1;
  console.error('FAIL gratitude prompt leaked product_inquiry stance');
}

const resolvedGratitudePrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Boa tarde tudo bem? Eu comprei a fruteira e vieram dois pezinhos trincados.'),
    seller('Perfeito! Separei um cupom pra você resgatar 2 rodinhas. O código é AMBIH6RAS.'),
    buyer('Muito obrigada, que Deus te abençoe sempre, deu certo 🙏'),
  ],
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso para Cozinha e Frutas',
    desc: '',
  },
  order: null,
  intent: 'gratitude',
  stances: getStancesForIntent('gratitude'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'agradeceu e confirmou que deu certo',
  'SE DISSE "DEU CERTO"',
  'sem retomar detalhes do caso',
  'Amém',
]) {
  if (!resolvedGratitudePrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL resolved gratitude prompt missing guardrail: ${required}`);
  }
}
if (/confirme que o produto/i.test(resolvedGratitudePrompt)) {
  failed += 1;
  console.error('FAIL resolved gratitude prompt leaked product/sales guidance');
}

const acknowledgementPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Obrigado chegou em casa com sucesso'),
    seller('Que bom que seu pedido chegou! Se precisar de algo mais, estamos aqui para ajudar.'),
    buyer('Ok'),
  ],
  product: {
    img: '',
    title: 'Kit 3 Floreiras com Prato Anti-Dengue 11,5L Jardineiras Vasos Plásticos Retangulares',
    desc: '',
  },
  order: null,
  intent: 'acknowledgement',
  stances: getStancesForIntent('acknowledgement'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'comprador respondeu apenas uma confirmação curta',
  'É fechamento de conversa',
  'Perfeito, qualquer coisa estamos à disposição.',
  'PROIBIDO NESTE CASO: não mencione entrega',
  'não dê nova saudação',
]) {
  if (!acknowledgementPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL acknowledgement prompt missing closure guardrail: ${required}`);
  }
}
for (const forbidden of ['Ver detalhes/Rastrear entrega', 'botão de contato direto com o suporte da Shopee']) {
  if (acknowledgementPrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL acknowledgement prompt leaked delivery guardrail: ${forbidden}`);
  }
}

const polished = parseBatchResponse(
  '{"stances":[{"key":"offer_product_help","text":"Posso te ajudar com: medidas, variações, envio ou compra. Me fala qual é o que você quer saber."},{"key":"orient_usage","text":"Já vou te enviar o link da peça avulsa para você comprar p/ substituir."},{"key":"ask_product_question","text":"Oi, boa noite! Me fala qual é sua dúvida sobre esse produto que te ajudo."}]}',
).get('offer_product_help');
if (
  polished !==
  'Quer confirmar medida, material ou algum detalhe desse produto? Me fala que eu vejo certinho pra você.'
) {
  failed += 1;
  console.error(`FAIL suggestion polishing produced: ${polished}`);
}
const polishedUsage = parseBatchResponse(
  '{"stances":[{"key":"orient_usage","text":"Já vou te enviar o link da peça avulsa para você comprar p/ substituir."}]}',
).get('orient_usage');
if (polishedUsage !== 'Já vou te enviar o link para comprar separado.') {
  failed += 1;
  console.error(`FAIL usage polishing produced: ${polishedUsage}`);
}
const polishedProductQuestion = parseBatchResponse(
  '{"stances":[{"key":"ask_product_question","text":"Oi, boa noite! Me fala qual é sua dúvida sobre esse produto que te ajudo."}]}',
).get('ask_product_question');
if (
  polishedProductQuestion !==
  'Oi, boa noite! Me fala qual é sua dúvida sobre esse produto que eu te ajudo.'
) {
  failed += 1;
  console.error(`FAIL product-card polishing produced: ${polishedProductQuestion}`);
}
const polishedProductHelp = parseBatchResponse(
  '{"stances":[{"key":"offer_product_help","text":"Claro! Na fruteira eu posso te orientar sobre montagem, rodinhas ou organização dos cestos."}]}',
).get('offer_product_help');
if (
  polishedProductHelp !==
  'Quer confirmar medida, material ou algum detalhe desse produto? Me fala que eu vejo certinho pra você.'
) {
  failed += 1;
  console.error(`FAIL product-card agreement opener polishing produced: ${polishedProductHelp}`);
}
const polishedProductAwkward = parseBatchResponse(
  '{"stances":[{"key":"clarify_intent","text":"Fico por aqui pra te ajudar com o porta escovas. Se surgir qualquer dúvida, me chama que eu respondo de forma bem direta 👍"}]}',
).get('clarify_intent');
if (
  polishedProductAwkward !==
  'Pode me mandar sua dúvida sobre esse produto. Eu te ajudo a escolher certinho.'
) {
  failed += 1;
  console.error(`FAIL product-card awkward polishing produced: ${polishedProductAwkward}`);
}
const polishedProductPartGuess = parseBatchResponse(
  '{"stances":[{"key":"ask_product_question","text":"Entendi, é a rodinha da fruteira. Para eu te orientar certinho, me manda uma foto da peça e do encaixe."}]}',
).get('ask_product_question');
if (/\brodinha|pe[cç]a|foto|encaixe\b/i.test(polishedProductPartGuess || '')) {
  failed += 1;
  console.error(`FAIL product-card-only polishing kept guessed part from title: ${polishedProductPartGuess}`);
}
const sanitizedProductOnlyTexts = parseBatchResponse(
  '{"stances":[{"key":"ask_product_question","text":"Claro! Temos esse produto disponível em estoque e ele é de boa saída. Quer comprar?"},{"key":"offer_product_help","text":"Entendi, posso te mostrar as variações do catálogo para você comprar."},{"key":"clarify_intent","text":"Perfeito, a fruteira está disponível para venda. Qual variação você quer?"}]}',
);
for (const [key, text] of sanitizedProductOnlyTexts) {
  if (/^(claro|entendi|perfeito|certo|sem problema)\b/i.test(text)) {
    failed += 1;
    console.error(`FAIL product-card-only sanitized text still has agreement opener for ${key}: ${text}`);
  }
  if (/\b(dispon[ií]vel|disponibilidade|estoque|cat[aá]logo|boa sa[ií]da|varia[cç][aãõ]o|varia[cç][oõ]es|vende(?:r|mos)?|venda|comprar)\b/i.test(text)) {
    failed += 1;
    console.error(`FAIL product-card-only sanitized text still has sales/availability assertion for ${key}: ${text}`);
  }
  if (!/\b(d[uú]vida|me fala|me manda|confirmar|detalhe|medida|material)\b/i.test(text)) {
    failed += 1;
    console.error(`FAIL product-card-only sanitized text does not ask the buyer doubt for ${key}: ${text}`);
  }
}
const polishedAcknowledgement = parseBatchResponse(
  '{"stances":[{"key":"ack_perfect","text":"Entendi, vale acompanhar em Meus Pedidos > Ver detalhes/Rastrear entrega. Vou enviar o botão do suporte da Shopee."}]}',
).get('ack_perfect');
if (polishedAcknowledgement !== 'Perfeito, qualquer coisa estamos à disposição.') {
  failed += 1;
  console.error(`FAIL acknowledgement polishing produced: ${polishedAcknowledgement}`);
}

const polishedDelivered = parseBatchResponse(
  '{"stances":[{"key":"delivered_glad","text":"Que bom que chegou! Se notar qualquer coisa no produto, me chama que eu vejo certinho."},{"key":"delivered_ack","text":"Acompanhe o rastreio pelo app e fale com o suporte da Shopee."},{"key":"delivered_available","text":"Fico muito feliz em saber disso 😊 Obrigada por contar pra mim, e que bom que o kit de vasos te agradou."}]}',
);
if (/\bnotar|produto|rastreio|suporte da Shopee\b/i.test(polishedDelivered.get('delivered_glad') || '')) {
  failed += 1;
  console.error(`FAIL delivered-positive polishing reopened problem: ${polishedDelivered.get('delivered_glad')}`);
}
if (polishedDelivered.get('delivered_ack') !== 'Que bom saber que chegou certinho. Obrigado por avisar, seguimos à disposição.') {
  failed += 1;
  console.error(`FAIL delivered-positive fallback produced: ${polishedDelivered.get('delivered_ack')}`);
}
if (/\bkit|vaso|produto|fruteira|escorredor\b/i.test(polishedDelivered.get('delivered_available') || '')) {
  failed += 1;
  console.error(`FAIL delivered-positive polishing leaked old product context: ${polishedDelivered.get('delivered_available')}`);
}

const polishedGratitude = parseBatchResponse(
  '{"stances":[{"key":"thanks_welcome","text":"Que bom que deu certo! Fico feliz mesmo por ter resolvido com a fruteira 😊 Se mais pra frente você precisar de outra peça, me chama por aqui que eu acompanho com você."},{"key":"thanks_imagine","text":"Entendi, fico contente que tenha funcionado 🙏 Como é a terceira compra sua com a gente, vou deixar isso registrado por aqui. Se aparecer qualquer dúvida com a fruteira, é só me chamar."},{"key":"thanks_available","text":"Perfeito, que bom saber disso! Se quiser, me fala só qual peça você resgatou agora na fruteira, que eu já deixo sua próxima solicitação mais fácil por aqui 😊"}]}',
);
for (const [key, text] of polishedGratitude) {
  if (/\b(fruteira|pe[cç]a|cupom|pedido|resgat|acompanho|pr[oó]xima solicita[cç][aã]o)\b/i.test(text)) {
    failed += 1;
    console.error(`FAIL gratitude polishing leaked previous context for ${key}: ${text}`);
  }
  if (text.includes('?')) {
    failed += 1;
    console.error(`FAIL gratitude polishing still asks a question for ${key}: ${text}`);
  }
}

const usageMessages = [
  buyer(
    'Comprei um kit com 3 floreira anti dengue. Como não veio com furo, perguntei a IA como eu iria plantar. Vocês venderiam só o pratinho marrom? Eu estou usando certo, conforme a IA ensinou?',
  ),
];
const sellerDraftPrompt = buildBatchPromptMessages({
  scraped: usageMessages,
  product: {
    img: '',
    title: 'Kit 3 Floreiras com Prato Anti-Dengue 5,6L Jardineiras Vasos Plásticos Retangulares Diversas Cores',
    desc: '',
  },
  order: null,
  intent: classifyIntent(usageMessages, true),
  stances: getStancesForIntent('product_usage'),
  length: 'curto',
  useEmojis: false,
  customInstruction:
    'Os pratinhos deveriam ficar embaixo do vaso, não dentro dele. E temos os pratinhos avulsos para venda, vou te enviar o link',
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'RASCUNHO DO VENDEDOR',
  'não transforme uma afirmação/oferta',
  'PRESERVAÇÃO OBRIGATÓRIA',
  'NÃO ACRESCENTE',
  'sem acrescentar assunto externo',
]) {
  if (!sellerDraftPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL seller-draft prompt missing guardrail: ${required}`);
  }
}
if (/vou verificar disponibilidade|peça uma foto curta|peça apenas o detalhe mínimo/i.test(sellerDraftPrompt)) {
  failed += 1;
  console.error('FAIL seller-draft prompt still contains generic product_usage verification stance');
}
if (/corrigindo a orientação|peça avulsa está disponível|link será enviado/i.test(sellerDraftPrompt)) {
  failed += 1;
  console.error('FAIL seller-draft prompt still contains old hardcoded spare-part rewrite instructions');
}

const draftStances = getSellerDraftStances();
const draftLabels = draftStances.map((stance) => stance.label).join('|');
if (draftLabels !== 'Natural|Clara|Acolhedora') {
  failed += 1;
  console.error(`FAIL seller-draft stances should use generic labels, got: ${draftLabels}`);
}

const dryDraftPrompt = buildBatchPromptMessages({
  scraped: [buyer('Solicitei a devolução porque veio com defeito')],
  product: {
    img: '',
    title: 'Marmita Retangular Plástica com Tampa',
    desc: '',
  },
  order: null,
  intent: 'complaint',
  stances: draftStances,
  length: 'curto',
  useEmojis: false,
  customInstruction:
    'Vimos que solicitou a devolução, sentimos muito pelo erro, vamos resolver rapidinho assim que devolver',
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'NÃO apenas copie ou parafraseie ao pé da letra',
  `DIRETRIZ DE FIDELIDADE AO RASCUNHO (${Math.round(SELLER_DRAFT_REWRITE_FIDELITY * 100)}/100)`,
  'MÉDIA aderência',
  'melhorar o pedido de desculpas',
  'reconhecimento específico do problema do cliente',
  'NÃO PRESERVE RUÍDO',
  'Não faça cópia quase literal',
  'visivelmente melhores que o rascunho',
]) {
  if (!dryDraftPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL dry seller-draft prompt missing improvement instruction: ${required}`);
  }
}

const couponDraftPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Vcs não tem um pezinho pra vender separado?'),
    buyer('Na montagem acabou quebrando'),
  ],
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas',
    desc: '',
  },
  order: null,
  intent: 'product_usage',
  stances: draftStances,
  length: 'curto',
  useEmojis: false,
  customInstruction:
    'Sentimos muito pelo pezinho quebrado, podemos gerar um cupom para resgatar um pezinho grátis, porém pode haver frete pela Shopee, o que acha?',
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'cupom',
  'pezinho',
  'gratuidade/sem custo',
  'frete',
  'Shopee',
  'pergunta/validação com o comprador',
]) {
  if (!couponDraftPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL coupon seller-draft prompt missing must-keep term: ${required}`);
  }
}

const sentDraftPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Oi'),
    buyer('Pode enviar hj, por favor?'),
    buyer('2 pretas'),
  ],
  product: {
    img: '',
    title: 'Kit 2 Saboneteiras Ovais com Tampa Plásticas Pretas',
    desc: '',
  },
  order: {
    text: 'Pedido A Enviar. 2 unidades.',
    status: 'A Enviar',
    item: {
      title: 'Kit 2 Saboneteiras Ovais',
      variant: 'Preta',
      quantity: 2,
    },
  },
  intent: 'order_preference',
  stances: draftStances,
  length: 'curto',
  useEmojis: false,
  customInstruction: 'fizemos o envio hoje',
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'envio já realizado',
  'SE O RASCUNHO DISSER QUE O PEDIDO/PRODUTO JÁ FOI ENVIADO, ENVIAMOS HOJE, FIZEMOS O ENVIO HOJE',
  'preserve isso como fato concluído',
  'NÃO transforme em "vamos separar"',
  'vou priorizar',
  'vou tentar enviar hoje',
  'vou deixar preparado',
  'NÃO diga que a preferência ficou registrada',
  'NÃO fale em alterar/mudar pedido',
]) {
  if (!sentDraftPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL sent-draft prompt missing shipment guardrail: ${required}`);
  }
}

const colorAlternativeDraftPrompt = buildBatchPromptMessages({
  scraped: [buyer('Tem branco')],
  product: {
    img: '',
    title: 'Kit 6 Vasos de Parede 3,4L Plástico Resistente',
    desc: '',
  },
  order: null,
  intent: 'order_preference',
  stances: draftStances,
  length: 'curto',
  useEmojis: false,
  customInstruction: 'temos a cor bege',
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'cor/variação disponível informada pelo vendedor',
  'SE O RASCUNHO DISSER QUE TEMOS UMA COR/VARIAÇÃO ESPECÍFICA',
  'preserve a cor do rascunho como verdade da loja',
  'NÃO diga que vamos separar a cor pedida pelo comprador',
]) {
  if (!colorAlternativeDraftPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL color-alternative draft prompt missing guardrail: ${required}`);
  }
}

const couponReadyDraftPrompt = buildBatchPromptMessages({
  scraped: [
    seller(
      'Podemos gerar um cupom para você resgatar dois pezinhos grátis. Porém, a Shopee pode cobrar o frete.',
    ),
    buyer('Olá vou querer mesmo assim, obrigada'),
  ],
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas',
    desc: '',
  },
  order: null,
  intent: 'product_usage',
  stances: draftStances,
  length: 'curto',
  useEmojis: true,
  customInstruction: 'Criamos o cupom para voce resgatar 2 rodinhas, o cupom é o AMBIH6RAS',
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'FECHAMENTO SIMPLES PARA CUPOM JÁ CRIADO',
  'não invente acompanhamento ativo',
  'NÃO diga "te oriento no próximo passo"',
  'Se precisar de mais alguma coisa, estamos à disposição.',
]) {
  if (!couponReadyDraftPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL coupon-ready draft prompt missing closing guardrail: ${required}`);
  }
}

const polishedCouponReadyDraft = parseBatchResponse(
  '{"stances":[{"key":"draft_natural","text":"Perfeito! Separei um cupom pra você resgatar 2 rodinhas 😊 O código é AMBIH6RAS. Se quiser, já posso te orientar no próximo passo para usar ele direitinho."},{"key":"draft_short","text":"Claro! Já criamos o cupom para você resgatar 2 rodinhas. O código é AMBIH6RAS. Se precisar, eu te ajudo com o próximo passo."},{"key":"draft_warm","text":"Fico feliz em te ajudar com isso 😊 Já deixei criado o cupom para você resgatar 2 rodinhas. O código é AMBIH6RAS. Se quiser, eu acompanho você no próximo passo também."}]}',
);
for (const [key, text] of polishedCouponReadyDraft) {
  if (/pr[oó]ximo passo|usar ele direitinho|acompanho voc[eê]/i.test(text)) {
    failed += 1;
    console.error(`FAIL polished coupon-ready draft still has active follow-up for ${key}: ${text}`);
  }
  if (!/disposi[cç][aã]o|me chama/i.test(text)) {
    failed += 1;
    console.error(`FAIL polished coupon-ready draft missing simple availability for ${key}: ${text}`);
  }
}

const lunchboxDraftPrompt = buildBatchPromptMessages({
  scraped: [buyer('Produto não fecha direito. Não gostei. Não compraria de novo')],
  product: {
    img: '',
    title: 'Marmita Retangular Plástica com Tampa',
    desc: '',
  },
  order: null,
  intent: 'complaint',
  stances: draftStances,
  length: 'curto',
  useEmojis: false,
  customInstruction:
    'Sentimos muito, você pode solicitar a devolução sem custos pelo app da Shopee',
})
  .map((m) => m.content)
  .join('\n');

for (const required of ['devolução sem custos', 'app da Shopee', 'RASCUNHO DO VENDEDOR']) {
  if (!lunchboxDraftPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL lunchbox seller-draft prompt missing draft fact: ${required}`);
  }
}
for (const forbidden of ['pratinho', 'peça avulsa', 'floreira', 'vaso']) {
  if (lunchboxDraftPrompt.toLowerCase().includes(forbidden)) {
    failed += 1;
    console.error(`FAIL lunchbox seller-draft prompt leaked unrelated product term: ${forbidden}`);
  }
}

const orderContextPrompt = buildBatchPromptMessages({
  scraped: usageMessages,
  product: {
    img: '',
    title: 'Kit 3 Floreiras com Prato Anti-Dengue 5,6L Jardineiras Vasos Plásticos Retangulares Diversas Cores',
    desc: '',
  },
  order: {
    text: 'PEDIDO Concluído Kit 3 Floreiras com Prato Anti-Dengue R$60,90 Marrom SKU principal:2356X-3 x1',
    status: 'Concluído',
    item: { variant: 'Marrom', quantity: 1, sku: '2356X-3', price: 'R$60,90' },
    facts: [
      'Status do pedido: Concluído.',
      'Variação/cor confirmada no pedido: Marrom.',
      'Quantidade comprada: 1.',
    ],
  },
  intent: 'product_usage',
  stances: getStancesForIntent('product_usage'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

if (!orderContextPrompt.includes('a variação/cor comprada é "Marrom"')) {
  failed += 1;
  console.error('FAIL order prompt did not mark visible variant as confirmed');
}
if (!orderContextPrompt.includes('NÃO peça para o comprador confirmar essa cor')) {
  failed += 1;
  console.error('FAIL order prompt missing no-confirmation guardrail');
}

const partAlreadyNamedPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Vcs não tem um pezinho pra vender separado?'),
    buyer('Na montagem acabou quebrando'),
  ],
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas',
    desc: '',
  },
  order: null,
  intent: 'product_usage',
  stances: getStancesForIntent('product_usage'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'peça mencionada: pezinho',
  'NÃO pergunte "qual parte/peça"',
  'NÃO pergunte "qual parte quebrou"',
]) {
  if (!partAlreadyNamedPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL named-part prompt missing guardrail: ${required}`);
  }
}

const hasteAlreadyNamedPrompt = buildBatchPromptMessages({
  scraped: [buyer('Ola, você vende essa haste igual desse vaso?')],
  product: {
    img: '',
    title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho para Pendurar',
    desc: '',
  },
  order: null,
  intent: 'product_usage',
  stances: getStancesForIntent('product_usage'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'peça mencionada: haste',
  'não peça para confirmar',
  'vende essa haste/gancho igual desse produto',
]) {
  if (!hasteAlreadyNamedPrompt.toLowerCase().includes(required.toLowerCase())) {
    failed += 1;
    console.error(`FAIL haste prompt missing guardrail: ${required}`);
  }
}

const complaintPrompt = buildBatchPromptMessages({
  scraped: [buyer('Produto não fecha direito. Não gostei. Não compraria de novo')],
  product: {
    img: '',
    title: 'Marmita Retangular Plástica com Tampa',
    desc: '',
  },
  order: null,
  intent: 'complaint',
  stances: getStancesForIntent('complaint'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

if (!complaintPrompt.includes('tampa/encaixe/travas')) {
  failed += 1;
  console.error('FAIL complaint prompt should specialize non-closing products');
}
if (complaintPrompt.includes('enviar peça faltante, trocar')) {
  failed += 1;
  console.error('FAIL complaint prompt still hardcodes missing piece for every complaint');
}
if (complaintPrompt.includes('Pela Shopee')) {
  failed += 1;
  console.error('FAIL complaint prompt/UI should not label generic defect flow as Shopee support');
}

const shopeeRedirectPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Fiz um pedido na loja'),
    buyer('Qro meu reembolso'),
    buyer('Minha fruteira veio quebrada'),
  ],
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas Cesto Organizador Plástico Multiuso',
    desc: '',
  },
  order: null,
  intent: 'shopee_redirect',
  stances: getStancesForIntent('shopee_redirect'),
  length: 'curto',
  useEmojis: true,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'problema de transporte/logística',
  'pedido de devolução pelo app',
  'todas as 3 respostas de devolução/avaria devem mencionar explicitamente',
  'Meus Pedidos > selecione esse pedido > Solicitar devolução',
  'ABERTURA PROIBIDA',
  'não comece com "Claro"',
  'suporte da Shopee',
  'PALAVRA PROIBIDA NA RESPOSTA FINAL',
  'não use "reembolso" nem "estorno"',
  'se emojis estiverem permitidos, use no máximo 1 emoji triste',
]) {
  if (!shopeeRedirectPrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL Shopee redirect prompt missing safer return guardrail: ${required}`);
  }
}

const deliveryIssuePrompt = buildBatchPromptMessages({
  scraped: [buyer('Demora na entrega'), buyer('Entrega atrasada')],
  product: {
    img: '',
    title: 'Marmita Retangular Plástica com Tampa',
    desc: '',
  },
  order: {
    text: 'PEDIDO A Enviar Total de pedidos: R$22,87',
    status: 'A Enviar',
    item: {
      title: 'Marmita Retangular Plástica com Tampa',
      price: 'R$22,87',
    },
    facts: ['Status do pedido: A Enviar.'],
  },
  intent: 'delivery_issue',
  stances: getStancesForIntent('delivery_issue'),
  length: 'curto',
  useEmojis: true,
})
  .map((m) => m.content)
  .join('\n');

for (const required of [
  'SITUAÇÃO: atraso, demora, rastreio, entrega ou logística do pedido',
  'Isso NÃO é devolução',
  'REGRA DE BAIXA SEM ENTREGA',
  'Ver detalhes/Rastrear entrega',
  'loja não tem contato direto com a transportadora',
  'não consegue alterar rota/prazo em tempo real',
  'botão de contato direto com o suporte da Shopee',
  'suporte da Shopee pelo app/chat',
  'NÃO fale em devolução',
]) {
  if (!deliveryIssuePrompt.includes(required)) {
    failed += 1;
    console.error(`FAIL delivery issue prompt missing tracking guardrail: ${required}`);
  }
}
for (const forbidden of ['todas as 3 respostas de devolução', 'pedido de devolução pelo app']) {
  if (deliveryIssuePrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL delivery issue prompt leaked return instruction: ${forbidden}`);
  }
}

const polishedFalseDelivery = parseBatchResponse(
  '{"stances":[{"key":"delivery_track_app","text":"Oi, boa tarde! Sinto muito por isso. Vi que a entrega deu como concluída sem você receber. Me conta só o que aconteceu no dia 25 de abril pra eu entender certinho e te orientar melhor."}]}',
).get('delivery_track_app');
if (/me conta/i.test(polishedFalseDelivery || '')) {
  failed += 1;
  console.error(`FAIL false-delivery polishing still asks repeated details: ${polishedFalseDelivery}`);
}
for (const required of ['transportadora', 'suporte da Shopee']) {
  if (!polishedFalseDelivery?.includes(required)) {
    failed += 1;
    console.error(`FAIL false-delivery polishing missing ${required}: ${polishedFalseDelivery}`);
  }
}

const sanitizedReturnTexts = parseBatchResponse(
  '{"stances":[{"key":"redirect_now","text":"Poxa, sinto muito por isso 😔 Questões de transporte e reembolso são tratadas pela Shopee. Vou te conectar agora."},{"key":"redirect_app","text":"Claro, peço desculpas pelo transtorno. Abra em Meus Pedidos > Solicitar devolução/reembolso."},{"key":"redirect_apologetic","text":"Não consigo liberar reembolso por aqui, mas a Shopee ajuda com o estorno."}]}',
);
for (const [key, text] of sanitizedReturnTexts) {
  if (/reembols|estorno/i.test(text)) {
    failed += 1;
    console.error(`FAIL sanitized return text for ${key} still contains forbidden term: ${text}`);
  }
  if (/^claro\b/i.test(text)) {
    failed += 1;
    console.error(`FAIL sanitized return text for ${key} still starts with Claro: ${text}`);
  }
  if (!/\bapp\b|\bMeus Pedidos\b|\bSolicitar devolução\b/i.test(text)) {
    failed += 1;
    console.error(`FAIL sanitized return text for ${key} missing app return path: ${text}`);
  }
}
if (!sanitizedReturnTexts.get('redirect_app')?.includes('Solicitar devolução')) {
  failed += 1;
  console.error(`FAIL sanitized return text lost app return path: ${sanitizedReturnTexts.get('redirect_app')}`);
}

const specsPrompt = buildBatchPromptMessages({
  scraped: [buyer('Essa marmita pode ir no microondas?')],
  product: {
    img: '',
    title: 'Marmita Retangular Plástica com Tampa',
    desc: '',
  },
  order: null,
  intent: 'specs_question',
  stances: getStancesForIntent('specs_question'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

if (!specsPrompt.includes('NÃO chute') || !specsPrompt.includes('Se a medida/material/capacidade não estiver visível')) {
  failed += 1;
  console.error('FAIL specs prompt should not hallucinate factual product specs');
}

const waitingReturnPrompt = buildBatchPromptMessages({
  scraped: [
    buyer('Aguardo seu retorno, obrigada'),
    buyer('já é a terceira q compro c vcs'),
  ],
  product: {
    img: '',
    title: 'Fruteira de Chão 4 Andares com Rodinhas',
    desc: '',
  },
  order: null,
  intent: 'repeat_customer',
  stances: getStancesForIntent('repeat_customer'),
  length: 'curto',
  useEmojis: false,
})
  .map((m) => m.content)
  .join('\n');

if (!waitingReturnPrompt.includes('CONTEXTO DE RETORNO')) {
  failed += 1;
  console.error('FAIL waiting-return prompt should acknowledge pending follow-up');
}
if (!waitingReturnPrompt.includes('NÃO invente peça, defeito, trinca')) {
  failed += 1;
  console.error('FAIL waiting-return prompt should prevent invented pending issue');
}

const localSentDraft = buildHighConfidenceLocalSuggestions({
  scraped: splitPreferenceMessages,
  product: {
    img: '',
    title: 'Kit 2 Saboneteiras Ovais com Tampa Plásticas Pretas',
    desc: '',
  },
  order: {
    text: 'Pedido A Enviar. 2 unidades.',
    status: 'A Enviar',
    item: { title: 'Kit 2 Saboneteiras Ovais', variant: 'Preta', quantity: 2 },
  },
  intent: 'order_preference',
  stances: draftStances,
  customInstruction: 'fizemos o envio hoje',
  knownBuyerFacts: extractKnownBuyerFacts(splitPreferenceMessages),
  useEmojis: false,
  now: new Date('2026-05-13T20:00:00-03:00'),
});
if (localSentDraft?.reason !== 'seller_draft_confirms_shipment') {
  failed += 1;
  console.error(`FAIL local sent-draft guard did not trigger: ${localSentDraft?.reason}`);
}
for (const suggestion of localSentDraft?.suggestions ?? []) {
  if (!/\b(envio.*feito|foi enviado|já foi enviado|ja foi enviado|saiu para envio)\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local sent-draft suggestion missed completed shipment: ${suggestion.text}`);
  }
  if (/\b(vamos separar|priorizar|tentar enviar|alterar|mudar|registrad[ao]|prefer[eê]ncia por 2 pretas)\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local sent-draft suggestion kept future/preference wording: ${suggestion.text}`);
  }
}

const localDeniedColor = buildHighConfidenceLocalSuggestions({
  scraped: [
    seller('No branco, no momento não temos, mas temos na cor bege.'),
    buyer('Estava querendo branco'),
  ],
  product: {
    img: '',
    title: 'Kit 6 Vasos de Parede 3,4L Plástico Resistente',
    desc: '',
  },
  order: null,
  intent: 'fallback',
  stances: getStancesForIntent('fallback'),
  customInstruction: '',
  knownBuyerFacts: extractKnownBuyerFacts([
    seller('No branco, no momento não temos, mas temos na cor bege.'),
    buyer('Estava querendo branco'),
  ]),
  useEmojis: false,
  now: new Date('2026-05-13T22:00:00-03:00'),
});
if (localDeniedColor?.reason !== 'denied_color_followup') {
  failed += 1;
  console.error(`FAIL local denied-color guard did not trigger: ${localDeniedColor?.reason}`);
}
for (const suggestion of localDeniedColor?.suggestions ?? []) {
  if (!/\bbranco\b/i.test(suggestion.text) || !/\b(n[aã]o temos|não temos|indisponível|nao temos)\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local denied-color suggestion did not acknowledge unavailable color: ${suggestion.text}`);
  }
  if (/\b(vamos separar|vou separar|enviar na cor branco|cor branco para o seu pedido)\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local denied-color suggestion promised denied color: ${suggestion.text}`);
  }
}

const localAvailableColorDraft = buildHighConfidenceLocalSuggestions({
  scraped: [buyer('Tem branco')],
  product: {
    img: '',
    title: 'Kit 6 Vasos de Parede 3,4L Plástico Resistente',
    desc: '',
  },
  order: null,
  intent: 'order_preference',
  stances: draftStances,
  customInstruction: 'temos a cor bege',
  knownBuyerFacts: extractKnownBuyerFacts([buyer('Tem branco')]),
  useEmojis: false,
  now: new Date('2026-05-13T20:00:00-03:00'),
});
if (localAvailableColorDraft?.reason !== 'seller_draft_available_color') {
  failed += 1;
  console.error(
    `FAIL local available-color draft guard did not trigger: ${localAvailableColorDraft?.reason}`,
  );
}
for (const suggestion of localAvailableColorDraft?.suggestions ?? []) {
  if (!/\bbege\b/i.test(suggestion.text) || !/\bbranc[ao]\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL available-color draft should mention requested and available colors: ${suggestion.text}`);
  }
  if (/\b(vamos separar|vou separar|enviar na cor branco|cor branco para o seu pedido)\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL available-color draft promised unavailable white color: ${suggestion.text}`);
  }
}

const localProductOnly = buildHighConfidenceLocalSuggestions({
  scraped: [buyer('[produto enviado sem mensagem]')],
  product: {
    img: '',
    title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho para Pendurar Plantas Pendente Teto Varanda Samambaia',
    desc: '',
  },
  order: null,
  intent: 'product_card_only',
  stances: getStancesForIntent('product_card_only'),
  customInstruction: '',
  knownBuyerFacts: extractKnownBuyerFacts([buyer('[produto enviado sem mensagem]')]),
  useEmojis: false,
  now: new Date('2026-05-13T20:00:00-03:00'),
});
if (localProductOnly?.reason !== 'product_card_only') {
  failed += 1;
  console.error(`FAIL local product-card guard did not trigger: ${localProductOnly?.reason}`);
}
for (const suggestion of localProductOnly?.suggestions ?? []) {
  if (!/vasos cuia/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local product-card suggestion missed product mention: ${suggestion.text}`);
  }
  if (/\b(dispon[ií]vel|estoque|boa sa[ií]da|cat[aá]logo|varia[cç][aã]o)\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local product-card suggestion asserted availability/sales fact: ${suggestion.text}`);
  }
}
const localProductOnlyForced = buildHighConfidenceLocalSuggestions({
  scraped: [buyer('[produto enviado sem mensagem]')],
  product: {
    img: '',
    title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho para Pendurar Plantas Pendente Teto Varanda Samambaia',
    desc: '',
  },
  order: null,
  intent: 'product_card_only',
  stances: getStancesForIntent('product_card_only'),
  customInstruction: '',
  knownBuyerFacts: extractKnownBuyerFacts([buyer('[produto enviado sem mensagem]')]),
  useEmojis: false,
  now: new Date('2026-05-13T20:00:00-03:00'),
  forceSeed: 5,
});
const productOnlyTexts = localProductOnlyForced?.suggestions?.map((suggestion) => suggestion.text) ?? [];
if (new Set(productOnlyTexts).size !== 3) {
  failed += 1;
  console.error(`FAIL local product-card forced suggestions should be distinct: ${productOnlyTexts.join(' | ')}`);
}
if (productOnlyTexts.every((text) => /que eu te ajudo|te ajudo/i.test(text))) {
  failed += 1;
  console.error(`FAIL local product-card forced suggestions still end with the same help pattern: ${productOnlyTexts.join(' | ')}`);
}

const localOrderCardOnly = buildHighConfidenceLocalSuggestions({
  scraped: [buyer('[produto enviado sem mensagem]')],
  product: {
    img: '',
    title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue',
    desc: '',
  },
  order: {
    id: '2605234YN2FATG',
    status: 'A Enviar',
    item: {
      title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue',
      quantity: 1,
      total: 'R$49,33',
    },
  },
  intent: 'product_card_only',
  stances: getStancesForIntent('product_card_only'),
  customInstruction: '',
  knownBuyerFacts: extractKnownBuyerFacts([buyer('[produto enviado sem mensagem]')]),
  useEmojis: false,
  now: new Date('2026-05-23T21:00:00-03:00'),
});
if (localOrderCardOnly?.reason !== 'product_card_only') {
  failed += 1;
  console.error(`FAIL local order-card guard did not trigger: ${localOrderCardOnly?.reason}`);
}
for (const suggestion of localOrderCardOnly?.suggestions ?? []) {
  if (!/kit de vasos|vaso/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local order-card suggestion missed kit/vaso mention: ${suggestion.text}`);
  }
  if (/\bpratinhos?|pratos?|olhando\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local order-card suggestion inferred accessory part from title: ${suggestion.text}`);
  }
}

const localPartAvailability = buildHighConfidenceLocalSuggestions({
  scraped: [buyer('Ola, você vende essa haste igual desse vaso?')],
  product: {
    img: '',
    title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho para Pendurar Plantas Pendente Teto Varanda Samambaia',
    desc: '',
  },
  order: null,
  intent: classifyIntent([buyer('Ola, você vende essa haste igual desse vaso?')], true),
  stances: getStancesForIntent('product_usage'),
  customInstruction: '',
  knownBuyerFacts: extractKnownBuyerFacts([buyer('Ola, você vende essa haste igual desse vaso?')]),
  useEmojis: false,
  now: new Date('2026-05-13T09:00:00-03:00'),
});
if (localPartAvailability?.reason !== 'part_availability_request') {
  failed += 1;
  console.error(`FAIL local part availability guard did not trigger: ${localPartAvailability?.reason}`);
}
for (const suggestion of localPartAvailability?.suggestions ?? []) {
  if (!/\bhaste\b/i.test(suggestion.text) || !/\blink\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local part availability should mention haste/link: ${suggestion.text}`);
  }
  if (/\b(confirma|confirmar|qual pe[cç]a|qual parte|foto|modelo)\b/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local part availability asked for already-known info: ${suggestion.text}`);
  }
}

const localDelivery = buildHighConfidenceLocalSuggestions({
  scraped: [buyer('Eu n recebi meu pedido'), buyer('O entregador deu baixa sem me entregar o produto')],
  product: null,
  order: null,
  intent: 'delivery_issue',
  stances: getStancesForIntent('delivery_issue'),
  customInstruction: '',
  knownBuyerFacts: extractKnownBuyerFacts([
    buyer('Eu n recebi meu pedido'),
    buyer('O entregador deu baixa sem me entregar o produto'),
  ]),
  useEmojis: true,
  now: new Date('2026-05-13T14:00:00-03:00'),
});
if (localDelivery?.reason !== 'delivery_issue_safe') {
  failed += 1;
  console.error(`FAIL local delivery guard did not trigger: ${localDelivery?.reason}`);
}
for (const suggestion of localDelivery?.suggestions ?? []) {
  if (!/transportadora/i.test(suggestion.text) || !/suporte da Shopee/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local delivery suggestion missing support/transportadora: ${suggestion.text}`);
  }
  if (/Solicitar devolu[cç][aã]o|reembolso|estorno/i.test(suggestion.text)) {
    failed += 1;
    console.error(`FAIL local delivery suggestion leaked return/refund: ${suggestion.text}`);
  }
}

const localBinary = buildHighConfidenceLocalSuggestions({
  scraped: [buyer('Os pratos são grudados no vaso?')],
  product: activeVaseProduct,
  order: null,
  intent: 'yes_no_question',
  stances: getStancesForIntent('yes_no_question'),
  customInstruction: '',
  knownBuyerFacts: extractKnownBuyerFacts([buyer('Os pratos são grudados no vaso?')]),
  useEmojis: false,
  now: new Date('2026-05-13T17:00:00-03:00'),
});
if (localBinary?.reason !== 'binary_physical_question') {
  failed += 1;
  console.error(`FAIL local binary guard did not trigger: ${localBinary?.reason}`);
}
if (!/^Oi, boa tarde! Sim\b/i.test(localBinary?.suggestions?.[0]?.text ?? '')) {
  failed += 1;
  console.error(`FAIL binary first suggestion should confirm: ${localBinary?.suggestions?.[0]?.text}`);
}
if (!/^Oi, boa tarde! Não\b/i.test(localBinary?.suggestions?.[1]?.text ?? '')) {
  failed += 1;
  console.error(`FAIL binary second suggestion should deny: ${localBinary?.suggestions?.[1]?.text}`);
}
if (!/confirmar com a equipe|vou confirmar/i.test(localBinary?.suggestions?.[2]?.text ?? '')) {
  failed += 1;
  console.error(`FAIL binary third suggestion should be neutral verify: ${localBinary?.suggestions?.[2]?.text}`);
}

for (const required of [
  'latestBuyerTurnNeedingReply',
  'isBuyerGreetingCoveredByAutoReply',
  'automatedSellerAfterBuyer',
  'buyerChangedSinceLastAttempt',
  'canAutoGenerateFromScrollState',
  'isConversationNearBottom() || buyerChangedSinceLastAttempt',
  'hasUsableSuggestions',
  'rememberAutoTriggerKey(currentAutoKey)',
]) {
  if (!suggestionDeckSource.includes(required)) {
    failed += 1;
    console.error(`FAIL SuggestionDeck auto-trigger missing chat-switch guard: ${required}`);
  }
}
if (/const\s+last\s*=\s*state\.scraped\[state\.scraped\.length - 1\][\s\S]{0,160}last\.role !== 'buyer'/.test(suggestionDeckSource)) {
  failed += 1;
  console.error('FAIL SuggestionDeck should not require the final rendered message to be buyer');
}

for (const required of [
  'Fruteira',
  'Marmita',
  'Escorredor',
  'Saboneteira',
  'Tênis',
  'Tábua',
]) {
  if (!shopeeDomSource.includes(required)) {
    failed += 1;
    console.error(`FAIL Shopee order parser should recognize product title category: ${required}`);
  }
}

if (failed > 0) {
  process.exit(1);
}

console.log(`Intent checks passed (${cases.length})`);
