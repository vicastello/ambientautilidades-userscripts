import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../src/content/inline/buildPrompt.ts');
const source = readFileSync(sourcePath, 'utf8');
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

const {
  buildBatchPromptMessages,
  classifyIntent,
  getStancesForIntent,
  parseBatchResponse,
  productShortMention,
} = module.exports;
if (typeof classifyIntent !== 'function') {
  throw new Error('classifyIntent was not exported');
}
if (
  typeof buildBatchPromptMessages !== 'function' ||
  typeof getStancesForIntent !== 'function' ||
  typeof parseBatchResponse !== 'function' ||
  typeof productShortMention !== 'function'
) {
  throw new Error('Prompt helpers were not exported');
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
    name: 'missing piece remains store-side complaint',
    messages: [buyer('este faltou 8, para encaixar 2 cestas'), buyer('e veio faltando 1 desse')],
    hasProduct: true,
    intent: 'complaint',
  },
];

let failed = 0;
for (const item of cases) {
  const actual = classifyIntent(item.messages, item.hasProduct);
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
})
  .map((m) => m.content)
  .join('\n');

for (const forbidden of ['ProdutoKit', 'Produto enviado', 'card do produto']) {
  if (productOnlyPrompt.includes(forbidden)) {
    failed += 1;
    console.error(`FAIL product-card-only prompt leaked unnatural phrase: ${forbidden}`);
  }
}
for (const required of [
  'As 3 respostas precisam ser realmente diferentes',
  '1ª resposta humana',
  'Olá,',
  'Nome curto para falar do produto: os vasos redondos',
  'sobre os vasos redondos',
  'sem repetir a pergunta genérica',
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

const polished = parseBatchResponse(
  '{"stances":[{"key":"offer_product_help","text":"Posso te ajudar com: medidas, variações, envio ou compra. Me fala qual é o que você quer saber."},{"key":"orient_usage","text":"Já vou te enviar o link da peça avulsa para você comprar p/ substituir."}]}',
).get('offer_product_help');
if (
  polished !==
  'Posso te ajudar com medidas, variações, envio ou compra. Me fala o que você quer saber.'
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
  'fonte factual prioritária',
  'NÃO transforme em "vou verificar"',
  'NÃO invente links',
  'não peça foto',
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

if (failed > 0) {
  process.exit(1);
}

console.log(`Intent checks passed (${cases.length})`);
