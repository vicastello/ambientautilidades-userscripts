import {
  buildDeterministicSuggestionPayload,
  validateSuggestionPayload,
  type SuggestionPlanForQuality,
  type SuggestionQualityContext,
} from '../lib/suggestionQuality.js';

function payload(texts: string[]): string {
  return JSON.stringify({
    stances: texts.map((text, index) => ({
      key: `k${index + 1}`,
      text,
    })),
  });
}

function assertIssue(
  label: string,
  result: ReturnType<typeof validateSuggestionPayload>,
  code: string,
) {
  if (!result.issues.some((issue) => issue.code === code)) {
    throw new Error(
      `${label}: expected issue "${code}", got ${result.issues
        .map((issue) => issue.code)
        .join(', ')}`,
    );
  }
}

function assertIncludes(label: string, value: string, needle: string) {
  if (!value.toLowerCase().includes(needle.toLowerCase())) {
    throw new Error(`${label}: expected "${needle}" in "${value}"`);
  }
}

const basePlan = (action: SuggestionPlanForQuality['action']): SuggestionPlanForQuality => ({
  action,
  last_buyer_meaning: 'ultima mensagem de teste',
  facts_to_use: [],
  forbidden_topics: [],
  safe_next_step: 'responder com seguranca',
  confidence: 0.9,
});

const logisticsContext: SuggestionQualityContext = {
  intent: 'delivery_issue',
  messages: [
    { role: 'user', content: 'Eu n recebi meu pedido' },
    { role: 'user', content: 'O entregador deu baixa sem me entregar o produto' },
  ],
  order: {
    status: 'A caminho',
    item: { title: 'Fruteira de Chao 4 Andares', quantity: 1 },
  },
};

const logisticsPlan = basePlan('logistics_support');
let result = validateSuggestionPayload({
  raw: payload([
    'Oi! Me conta melhor o que aconteceu para eu entender.',
    'Pode solicitar devolucao pelo app da Shopee.',
    'Vou verificar para voce.',
  ]),
  plan: logisticsPlan,
  context: logisticsContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('logistics missing carrier contact', result, 'missing_no_carrier_contact');
assertIssue('logistics sent to return flow', result, 'delivery_sent_to_return_flow');

let fallback = buildDeterministicSuggestionPayload({
  plan: logisticsPlan,
  context: logisticsContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('logistics fallback carrier', fallback, 'transportadora');
assertIncludes('logistics fallback support', fallback, 'suporte da Shopee');
assertIncludes('logistics fallback tracking', fallback, 'Rastrear entrega');

const deliveredContext: SuggestionQualityContext = {
  intent: 'order_delivered_confirmation',
  messages: [{ role: 'user', content: 'o meu pedido foi entregue hj' }],
};
result = validateSuggestionPayload({
  raw: payload([
    'Acompanhe o rastreio e fale com o suporte da Shopee.',
    'A loja nao tem contato direto com a transportadora.',
    'Vou enviar o botao de suporte abaixo.',
  ]),
  plan: basePlan('delivered_positive_close'),
  context: deliveredContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('delivered wrong flow', result, 'delivered_wrong_flow');
result = validateSuggestionPayload({
  raw: payload([
    'Que bom que chegou! Se notar qualquer coisa no produto, me chama.',
    'Perfeito, se perceber algum defeito me avisa.',
    'Fico feliz que recebeu, qualquer coisa no produto estou por aqui.',
  ]),
  plan: basePlan('delivered_positive_close'),
  context: deliveredContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('delivered reopens product problem', result, 'delivered_reopens_problem');

const positiveFeedbackContext: SuggestionQualityContext = {
  intent: 'order_delivered_confirmation',
  messages: [{ role: 'user', content: 'Gostei muito da minha compra muito bom' }],
  product: { title: 'Escorredor de Talheres 3 Divisórias Plástico Resistente Diversas Cores' },
  order: {
    status: 'Concluído',
    item: {
      title: 'Escorredor de Talheres 3 Divisórias Plástico Resistente Diversas Cores',
      variant: 'Vermelho',
    },
  },
};
result = validateSuggestionPayload({
  raw: payload([
    'Fico muito feliz em saber disso 😊 Obrigada por contar pra mim, e que bom que o kit de vasos te agradou.',
    'Que bom que a fruteira agradou.',
    'Fico feliz que o escorredor ficou bom.',
  ]),
  plan: basePlan('delivered_positive_close'),
  context: positiveFeedbackContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('positive feedback should not mention product', result, 'positive_close_mentions_product');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('delivered_positive_close'),
  context: positiveFeedbackContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('positive feedback fallback acknowledges praise', fallback, 'gostou');
if (/vaso|fruteira|escorredor|kit|produto/i.test(fallback)) {
  throw new Error(`positive feedback fallback should not mention product: ${fallback}`);
}

const colorContext: SuggestionQualityContext = {
  intent: 'order_preference',
  messages: [
    {
      role: 'user',
      content:
        'Boa noite, efetuei a compra e so pra confirmar a cor e cinza, nao mandar aleatoria.',
    },
  ],
  order: {
    status: 'A enviar',
    item: { title: 'Marmita 900ml', variant: 'Cinza' },
  },
};
result = validateSuggestionPayload({
  raw: payload([
    'Pode me confirmar qual cor voce quer?',
    'Se nao tiver, envio aleatoria.',
    'Vou verificar.',
  ]),
  plan: basePlan('order_preference'),
  context: colorContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('color confirmation', result, 'asks_known_color');
assertIssue('random variant', result, 'random_variant_mentioned');
result = validateSuggestionPayload({
  raw: payload([
    'Vou considerar a cor cinza no pedido.',
    'A cor cinza fica observada para o envio.',
    'Pode deixar, anotei a cor cinza.',
  ]),
  plan: basePlan('order_preference'),
  context: colorContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('weak color commitment', result, 'weak_order_preference_commitment');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('order_preference'),
  context: colorContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('color fallback', fallback, 'cinza');

const splitPreferenceContext: SuggestionQualityContext = {
  intent: 'order_preference',
  messages: [
    { role: 'user', content: 'Oi' },
    { role: 'user', content: 'Pode enviar hj, por favor?' },
    { role: 'user', content: '2 pretas' },
  ],
  product: { title: 'Saboneteiras ovais pretas' },
  order: {
    status: 'A Enviar',
    item: { title: 'Saboneteiras ovais', quantity: 2 },
  },
  contextSnapshot: {
    currentBuyerTurn: {
      text: 'Oi Pode enviar hj, por favor? 2 pretas',
      messageCount: 3,
      lastIndex: 2,
    },
    lastBuyerMessage: {
      text: '2 pretas',
      kind: 'text',
    },
  },
};
result = validateSuggestionPayload({
  raw: payload([
    'Oi! Vi que voce abriu saboneteiras ovais. Me fala o que quer confirmar que eu vejo certinho.',
    'Posso orientar sobre medidas, uso ou detalhes de saboneteiras ovais.',
    'Fico por aqui para ajudar com esse produto.',
  ]),
  plan: basePlan('order_preference'),
  context: splitPreferenceContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('split preference misses quantity', result, 'missing_known_quantity');
assertIssue('split preference misses send today', result, 'missing_requested_send_today');
assertIssue('split preference misses commitment', result, 'weak_order_preference_commitment');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('order_preference'),
  context: splitPreferenceContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('split preference fallback quantity', fallback, '2 unidades');
assertIncludes('split preference fallback color', fallback, 'preta');
assertIncludes('split preference fallback today', fallback, 'hoje');
if (/qual duvida|qual ponto|me fala o que quer confirmar/i.test(fallback)) {
  throw new Error(`split preference fallback should not ask product-card question: ${fallback}`);
}

const sentDraftContext: SuggestionQualityContext = {
  ...splitPreferenceContext,
  customInstruction: 'fizemos o envio hoje',
};
result = validateSuggestionPayload({
  raw: payload([
    'Pode deixar! Vamos separar 2 unidades na cor preta e priorizar o envio hoje.',
    'Entendi: vou tentar enviar hoje.',
    'Certo, caso nao seja possivel separar, aviso antes.',
  ]),
  plan: basePlan('order_preference'),
  context: sentDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('sent draft should not become future action', result, 'missing_sent_confirmation');
assertIssue('sent draft should not become future separation', result, 'sent_draft_changed_to_future');
result = validateSuggestionPayload({
  raw: payload([
    'Oi! Vi seu pedido do Kit 2 Saboneteiras e te aviso que ele já foi enviado ontem. Então, por aqui não consigo alterar o envio agora. A preferência por 2 pretas fica registrada.',
    'Entendi direitinho: 2 unidades na cor preta. Vou deixar preparado para tentar seguir com o envio hoje e aviso antes se tiver qualquer problema.',
    'Certo, vamos priorizar 2 unidades na cor preta no envio de hoje.',
  ]),
  plan: basePlan('order_preference'),
  context: sentDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('sent today draft catches prepared future wording', result, 'sent_draft_changed_to_future');
assertIssue('sent today draft should not retain late preference', result, 'sent_draft_kept_late_preference');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('order_preference'),
  context: sentDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('sent draft fallback preserves sent', fallback, 'Ja foi enviado');
if (/2 unidades|preta|prefer[eê]ncia|registrad|alterar|mudar|vamos separar|priorizar o envio|tentar enviar|caso nao seja possivel separar/i.test(fallback)) {
  throw new Error(`sent draft fallback should not turn into future action: ${fallback}`);
}

const colorAlternativeDraftContext: SuggestionQualityContext = {
  intent: 'order_preference',
  customInstruction: 'temos a cor bege',
  messages: [{ role: 'user', content: 'Tem branco' }],
  product: { title: 'Kit 6 Vasos de Parede Plástico Resistente' },
};
result = validateSuggestionPayload({
  raw: payload([
    'Pode deixar! Vamos separar na cor branco para o seu pedido.',
    'Temos branco e vamos enviar branco.',
    'Certo, vou preparar na cor branca.',
  ]),
  plan: basePlan('order_preference'),
  context: colorAlternativeDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('draft color must be preserved', result, 'missing_draft_color');
assertIssue('buyer color should not override draft color', result, 'buyer_color_overrode_draft');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('order_preference'),
  context: colorAlternativeDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('color alternative fallback keeps draft color', fallback, 'bege');
assertIncludes('color alternative fallback references requested color', fallback, 'branco');
if (/vamos separar na cor branco|preparar na cor branco|enviar branco/i.test(fallback)) {
  throw new Error(`color alternative fallback should not promise requested unavailable color: ${fallback}`);
}

const deniedWhiteContext: SuggestionQualityContext = {
  intent: 'order_preference',
  messages: [
    {
      role: 'assistant',
      content:
        'No branco, no momento não temos, mas temos na cor bege. Posso ajudar com essa cor se ela servir.',
    },
    { role: 'user', content: 'Estava querendo branco' },
  ],
  product: { title: 'Kit 6 Vasos de Parede 3,4L Plástico Resistente' },
};
result = validateSuggestionPayload({
  raw: payload([
    'Pode deixar! Vamos separar na cor branco para o seu pedido.',
    'Entendi, vou enviar branco se tiver no estoque.',
    'Certo, vamos preparar na cor branco.',
  ]),
  plan: basePlan('order_preference'),
  context: deniedWhiteContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('denied white should be acknowledged', result, 'missing_denied_color_ack');
assertIssue('denied white should not be promised', result, 'denied_color_promised');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('order_preference'),
  context: deniedWhiteContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('denied white fallback keeps white', fallback, 'branco');
assertIncludes('denied white fallback says no stock', fallback, 'nao temos');
if (/vamos separar|enviar branco|mandar branco|preparar.*branco|temos branco/i.test(fallback)) {
  throw new Error(`denied white fallback should not promise unavailable color: ${fallback}`);
}

const availabilityQuestionContext: SuggestionQualityContext = {
  intent: 'yes_no_question',
  messages: [{ role: 'user', content: 'Tem branco' }],
  product: { title: 'Kit 6 Vasos de Parede 3,4L Plástico Resistente' },
};
result = validateSuggestionPayload({
  raw: payload([
    'Me fala qual duvida voce tem sobre esse produto.',
    'Temos branco em estoque.',
    'Qual ponto voce quer confirmar?',
  ]),
  plan: basePlan('product_question'),
  context: availabilityQuestionContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue(
  'availability question must mention requested color',
  result,
  'availability_missing_requested_subject',
);
assertIssue(
  'availability question should not ask generic product question',
  result,
  'availability_asked_generic_question',
);
assertIssue(
  'availability question should not assert unverified stock',
  result,
  'availability_asserts_unverified_stock',
);
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('product_question'),
  context: availabilityQuestionContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('availability fallback keeps requested color', fallback, 'branco');
assertIncludes('availability fallback verifies before asserting', fallback, 'verificar');
if (/me fala qual|qual duvida|qual ponto|temos branco em estoque/i.test(fallback)) {
  throw new Error(`availability fallback should not be generic or assert stock: ${fallback}`);
}

const namedPartContext: SuggestionQualityContext = {
  intent: 'product_usage',
  messages: [{ role: 'user', content: 'Ola, voce vende essa haste igual desse vaso?' }],
  product: { title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho' },
};
result = validateSuggestionPayload({
  raw: payload([
    'Só me confirma se você quer a haste/gancho do próprio vaso cuia.',
    'Qual peça você precisa para esse vaso?',
    'Me fala qual parte que eu vejo certinho.',
  ]),
  plan: basePlan('product_usage'),
  context: namedPartContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('named part should not ask again', result, 'named_part_asked_again');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('product_usage'),
  context: namedPartContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('named part fallback mentions haste', fallback, 'haste');
if (/me confirma|qual peça|qual peca|qual parte/i.test(fallback)) {
  throw new Error(`named part fallback should not ask what part was requested: ${fallback}`);
}

const gratitudeContext: SuggestionQualityContext = {
  intent: 'gratitude',
  messages: [{ role: 'user', content: 'Muito obrigada, deu certo 🙏' }],
};
result = validateSuggestionPayload({
  raw: payload([
    'Que bom! A fruteira segue disponivel e o cupom esta pronto.',
    'Pode acompanhar o pedido pelo app.',
    'Se quiser, vejo a peca avulsa.',
  ]),
  plan: basePlan('thanks_close'),
  context: gratitudeContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('gratitude leaks context', result, 'close_leaks_context');

const productCardContext: SuggestionQualityContext = {
  intent: 'product_card_only',
  product: { title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho' },
  messages: [{ role: 'user', content: '[Produto]' }],
};
result = validateSuggestionPayload({
  raw: payload([
    'Claro! Esse produto esta disponivel no catalogo.',
    'Entendi, temos estoque.',
    'Perfeito, posso vender para voce.',
  ]),
  plan: basePlan('product_card_only'),
  context: productCardContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('product card wrong opener', result, 'product_card_wrong_opener');
assertIssue('product card availability', result, 'product_card_invents_availability');
assertIssue('product card missing product reference', result, 'product_card_missing_product_reference');
result = validateSuggestionPayload({
  raw: payload([
    'Oi, boa noite! Vi que você está olhando os pratinhos. Me fala sua dúvida que eu te ajudo por aqui.',
    'Sobre os pratinhos, você quer confirmar medida ou algum detalhe?',
    'Pode mandar sua dúvida sobre os pratinhos.',
  ]),
  plan: basePlan('product_card_only'),
  context: {
    intent: 'product_card_only',
    product: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue' },
    order: {
      status: 'A Enviar',
      item: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue' },
    },
    messages: [{ role: 'user', content: '[produto enviado sem mensagem]' }],
  },
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('product card must not infer title part', result, 'product_card_inferred_title_part');
result = validateSuggestionPayload({
  raw: payload([
    'Oi, boa noite! Vi que você está olhando o kit de vasos. Me fala sua dúvida que eu te ajudo por aqui.',
    'Sobre o kit de vasos, você quer confirmar medida ou algum detalhe?',
    'Pode mandar sua dúvida sobre o kit de vasos.',
  ]),
  plan: basePlan('product_card_only'),
  context: {
    intent: 'product_card_only',
    product: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue' },
    order: {
      status: 'A Enviar',
      item: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue' },
    },
    messages: [{ role: 'user', content: '[produto enviado sem mensagem]' }],
  },
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('product card must not say looking', result, 'product_card_awkward_phrase');

result = validateSuggestionPayload({
  raw: payload([
    'Oi, boa noite! Vi que voce chamou atencao para o porta escovas. Qual ponto dele voce quer confirmar primeiro?',
    'Posso te orientar sobre o porta escovas sem complicar. Por onde quer comecar?',
    'Fico por aqui pra te ajudar com o porta escovas. Respondo de forma bem direta.',
  ]),
  plan: basePlan('product_card_only'),
  context: {
    intent: 'product_card_only',
    product: { title: 'Porta Escovas de Dente e Pasta com Tampa Plástico' },
  },
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('product card awkward wording', result, 'product_card_awkward_phrase');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('product_card_only'),
  context: productCardContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('product card fallback', fallback, 'vasos cuia');
if (/qual ponto|por onde quer comecar|chamou atencao|sem complicar|forma bem direta/i.test(fallback)) {
  throw new Error(`product card fallback should sound natural: ${fallback}`);
}
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('product_card_only'),
  context: {
    intent: 'product_card_only',
    product: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue' },
    order: {
      status: 'A Enviar',
      item: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato Anti-Dengue' },
    },
    messages: [{ role: 'user', content: '[produto enviado sem mensagem]' }],
  },
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('product card order fallback mentions kit', fallback, 'pedido do kit de vasos');
if (/pratinhos?|pratos?|olhando/i.test(fallback)) {
  throw new Error(`product card order fallback should not infer accessory part: ${fallback}`);
}

result = validateSuggestionPayload({
  raw: payload([
    'Oi, bom dia! Me fala qual e sua duvida sobre esse produto que eu te ajudo.',
    'Posso orientar sobre esse item se voce quiser.',
    'Fico a disposicao para ajudar com esse produto.',
  ]),
  plan: basePlan('product_card_only'),
  context: {
    intent: 'product_card_only',
    product: { title: 'Kit 2 Vasos 7,3L e 2 Vasos 3,6L com Prato Anti-Dengue' },
  },
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('generic product card must mention short product', result, 'product_card_missing_product_reference');

fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('product_card_only'),
  context: {
    intent: 'product_card_only',
    product: { title: 'Porta Talheres com Tampa 6 Divisórias para Gaveta' },
  },
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('porta talheres fallback', fallback, 'porta talheres');

const marmitaContext: SuggestionQualityContext = {
  intent: 'complaint',
  product: { title: 'Marmita 900ml com Divisorias' },
  messages: [{ role: 'user', content: 'Produto nao fecha direito. Nao gostei.' }],
};
result = validateSuggestionPayload({
  raw: payload([
    'Ja te envio o link do pratinho avulso.',
    'A rodinha fica embaixo do vaso.',
    'Vamos verificar a fruteira.',
  ]),
  plan: basePlan('complaint_store_solution'),
  context: marmitaContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('stale product leak', result, 'stale_product_or_topic');
result = validateSuggestionPayload({
  raw: payload([
    'Sinto muito pelo problema. Solicite devolucao pelo app da Shopee.',
    'Pode abrir devolucao direto no pedido.',
    'Se preferir, peca reembolso pela Shopee.',
  ]),
  plan: basePlan('complaint_store_solution'),
  context: marmitaContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('complaint should not jump to return', result, 'complaint_sent_to_return_too_early');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('complaint_store_solution'),
  context: marmitaContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('complaint fallback asks evidence', fallback, 'video');
if (/devolu|reembolso|estorno/i.test(fallback)) {
  throw new Error(`complaint fallback should not mention return/refund: ${fallback}`);
}

const openedReturnDraftContext: SuggestionQualityContext = {
  intent: 'complaint',
  customInstruction: 'Sentimos muito, vimos que já abriu um pedido de devolução',
  product: { title: 'Fruteira de Chão 4 Andares' },
  messages: [
    {
      role: 'user',
      content: 'Recebi essa fruteira está faltando uma peça e veio com um dos pés quebrado',
    },
  ],
};
result = validateSuggestionPayload({
  raw: payload([
    'Sinto muito pelo ocorrido. Se puder, me envie uma foto da peça faltando.',
    'Vou verificar internamente e te retorno.',
    'Me manda um vídeo do pé quebrado para eu avaliar.',
  ]),
  plan: basePlan('return_or_broken_transport'),
  context: openedReturnDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('opened return must be preserved', result, 'missing_open_return_reference');
assertIssue('opened return should not ask evidence', result, 'opened_return_asks_evidence');
result = validateSuggestionPayload({
  raw: payload([
    'Oi, sinto muito. Vi que voce ja abriu a solicitacao de devolucao pelo app da Shopee e vou ficar acompanhando por aqui.',
    'Sinto muito, como a devolucao ja foi aberta, fico atenta por aqui.',
    'Vi que ja abriu o pedido de devolucao, vou seguir acompanhando com cuidado.',
  ]),
  plan: basePlan('return_or_broken_transport'),
  context: openedReturnDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue(
  'opened return should not promise seller followup',
  result,
  'opened_return_promises_seller_followup',
);
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('return_or_broken_transport'),
  context: openedReturnDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('opened return fallback preserves request', fallback, 'ja abriu');
if (/foto|video|vídeo|reembolso|estorno|vou\s+(?:ficar\s+)?acompanh|fico\s+atenta/i.test(fallback)) {
  throw new Error(`opened return fallback should not ask evidence, mention refund or promise active followup: ${fallback}`);
}

const missingItemRefundContext: SuggestionQualityContext = {
  intent: 'complaint',
  customInstruction:
    'verificamos aqui e vimos mesmo que foi faltando 1 vaso, consegue solicitar o reembolso parcial no valor de R$ 18,45 ou solicitar a devolucao do kit faltante?',
  product: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato' },
  order: {
    status: 'A Enviar',
    item: { title: 'Kit 1 Vaso 7,3L e 1 Vaso 3,6L com Prato', quantity: 1 },
  },
  messages: [
    {
      role: 'assistant',
      content:
        'Sinto muito, vimos que realmente faltou 1 vaso no pedido. Pode solicitar o reembolso parcial de R$ 18,45 pela Shopee.',
    },
    {
      role: 'user',
      content: 'Eu nao consigo selecionar o valor de 18,45 no reembolso pq era um kit',
    },
    { role: 'user', content: 'Como faco' },
  ],
  contextSnapshot: {
    currentBuyerTurn: {
      text: 'Eu nao consigo selecionar o valor de 18,45 no reembolso pq era um kit. Como faco',
    },
  },
};
result = validateSuggestionPayload({
  raw: payload([
    'Sinto muito pelo transtorno. Como faltou 1 vaso do kit e o app nao permite ajustar o valor de R$ 18,45, o melhor caminho e seguir pela solicitacao ja aberta na Shopee e falar com o suporte pelo botao que enviamos.',
    'Desculpe por isso. Como faltou 1 vaso do kit e a Shopee nao deixa escolher o valor de R$ 18,45 no app, fale com o suporte pelo link enviado e explique que e sobre o item faltante.',
    'Pedimos desculpas pelo 1 vaso faltante. Nesse caso, siga pelo atendimento da Shopee no app para ajustar a solicitacao de reembolso de R$ 18,45 do kit.',
  ]),
  plan: basePlan('missing_item_refund_followup'),
  context: missingItemRefundContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
if (!result.ok) {
  throw new Error(
    `missing item refund valid response should pass: ${result.issues
      .map((issue) => issue.code)
      .join(', ')}`,
  );
}
result = validateSuggestionPayload({
  raw: payload([
    'Sinto muito pela avaria no transporte. Me envia uma foto ou video do produto quebrado para eu verificar.',
    'Como chegou quebrado, solicite a devolucao pelo app da Shopee.',
    'Me manda uma imagem do que chegou para eu avaliar por aqui.',
  ]),
  plan: basePlan('missing_item_refund_followup'),
  context: missingItemRefundContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue(
  'missing item refund must not be treated as transport damage',
  result,
  'missing_item_refund_misclassified_as_transport',
);
assertIssue(
  'missing item refund must not ask media again',
  result,
  'missing_item_refund_asks_media_again',
);
result = validateSuggestionPayload({
  raw: payload([
    'Sinto muito pelo 1 vaso faltante. Siga pelo suporte da Shopee para ajustar o reembolso de R$35,56.',
    'Desculpe pelo 1 vaso faltante. Fale com a Shopee pelo botao enviado para ajustar o valor parcial.',
    'Pedimos desculpas pelo 1 vaso faltante. O atendimento da Shopee consegue orientar o reembolso do kit.',
  ]),
  plan: basePlan('missing_item_refund_followup'),
  context: missingItemRefundContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('missing item refund must preserve seller amount', result, 'missing_draft_money');
result = validateSuggestionPayload({
  raw: payload([
    'Sinto muito pelo 1 vaso faltante. Voce consegue solicitar o reembolso parcial de R$ 18,45 pelo app da Shopee?',
    'Desculpe pelo 1 vaso faltante. Pode solicitar o reembolso de R$ 18,45 no app.',
    'Pedimos desculpas pelo 1 vaso faltante. Tente pedir o reembolso de R$ 18,45 pela Shopee.',
  ]),
  plan: basePlan('missing_item_refund_followup'),
  context: missingItemRefundContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue(
  'missing item refund must not ask blocked refund again',
  result,
  'missing_item_refund_reasks_blocked_refund',
);
assertIssue(
  'missing item refund must direct to support button or link',
  result,
  'missing_item_refund_without_shopee_next_step',
);
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('missing_item_refund_followup'),
  context: missingItemRefundContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('missing item refund fallback mentions Shopee', fallback, 'Shopee');
assertIncludes('missing item refund fallback preserves amount', fallback, 'R$ 18,45');
if (/avaria|transporte|transportadora|quebrad|foto|video|vídeo|imagem/i.test(fallback)) {
  throw new Error(`missing item refund fallback should not mention transport damage or ask media: ${fallback}`);
}

const couponDraftContext: SuggestionQualityContext = {
  intent: 'gratitude',
  customInstruction: 'Criamos o cupom para voce resgatar 2 rodinhas, o cupom e AMBIH6RAS',
  product: { title: 'Fruteira de Chao 4 Andares com Rodinhas' },
  messages: [{ role: 'user', content: 'Ola vou querer mesmo assim, obrigada' }],
};
result = validateSuggestionPayload({
  raw: payload([
    'Perfeito! A fruteira segue disponivel na loja. Se precisar de algo mais, estamos a disposicao.',
    'De nada! Qualquer coisa pode chamar por aqui.',
    'Fico feliz que deu certo com seu pedido.',
  ]),
  plan: basePlan('thanks_close'),
  context: couponDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('coupon draft should preserve coupon', result, 'missing_draft_coupon');
assertIssue('coupon draft should preserve code', result, 'missing_draft_coupon_code');
assertIssue('coupon draft should preserve part', result, 'missing_draft_part');
assertIssue('coupon draft should preserve quantity', result, 'missing_draft_quantity');
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('thanks_close'),
  context: couponDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('coupon fallback mentions coupon', fallback, 'cupom');
assertIncludes('coupon fallback keeps code', fallback, 'AMBIH6RAS');
assertIncludes('coupon fallback keeps part', fallback, 'rodinhas');
assertIncludes('coupon fallback keeps quantity', fallback, '2');
if (/fruteira segue disponivel|qual peca|qual parte|devolu|reembolso/i.test(fallback)) {
  throw new Error(`coupon fallback should preserve seller draft without reopening unrelated context: ${fallback}`);
}
result = validateSuggestionPayload({
  raw: fallback,
  plan: basePlan('thanks_close'),
  context: couponDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
if (!result.ok) {
  throw new Error(`coupon fallback should pass validation: ${JSON.stringify(result.issues)}`);
}

const availabilityDraftContext: SuggestionQualityContext = {
  intent: 'product_inquiry',
  customInstruction: 'acabamos de incluir novas unidades',
  product: { title: 'Fruteira de Chão 4 Andares com Rodinhas' },
  messages: [
    {
      role: 'user',
      content: 'Bom dia, tem previsão de quando vai chegar essas rodinhas da fruteira?',
    },
  ],
};
result = validateSuggestionPayload({
  raw: payload([
    'Acabamos de incluir novas unidades das rodinhas da fruteira. Se aparecer alguma atualizacao, te aviso por aqui.',
    'As rodinhas ainda estao em acompanhamento e eu te aviso quando tiver novidade.',
    'Fico de olho nas proximas atualizacoes para te passar certinho.',
  ]),
  plan: basePlan('product_question'),
  context: availabilityDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue(
  'availability draft should not become future followup',
  result,
  'availability_draft_left_pending',
);
fallback = buildDeterministicSuggestionPayload({
  plan: basePlan('product_question'),
  context: availabilityDraftContext,
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIncludes('availability fallback mentions subject', fallback, 'rodinhas da fruteira');
assertIncludes('availability fallback invites order', fallback, 'pedido');
if (/te aviso|atualizacao|fico de olho|quando tiver|quando chegar/i.test(fallback)) {
  throw new Error(`availability fallback should not promise future update: ${fallback}`);
}

result = validateSuggestionPayload({
  raw: payload([
    'Oi, boa tarde! Me fala qual duvida surgiu sobre as floreiras que eu te ajudo.',
    'Oi, boa tarde! Me fala qual duvida surgiu sobre as floreiras que eu te ajudo.',
    'Oi, boa tarde! Me fala qual duvida surgiu sobre as floreiras que eu te ajudo.',
  ]),
  plan: basePlan('product_card_only'),
  context: {
    intent: 'product_card_only',
    product: { title: 'Kit 3 Floreiras Anti-Dengue' },
  },
  requestedStanceKeys: ['k1', 'k2', 'k3'],
});
assertIssue('low diversity', result, 'low_diversity');

console.log('[suggestion-quality] checks passed');
