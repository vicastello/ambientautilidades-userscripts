import type { ConversationMemoryPolicy } from './conversationIntelligence.js';
import type { SuggestionContextLike } from './responseMemory.js';
import type { SuggestionPlanAction } from './suggestionQuality.js';

export interface SuggestionGoldenBadPayload {
  texts: string[];
  issueCodes: string[];
}

export interface SuggestionGoldenCase {
  id: string;
  description: string;
  context: SuggestionContextLike;
  expectedAction: SuggestionPlanAction;
  expectedMemoryPolicy: ConversationMemoryPolicy;
  expectedSignals?: string[];
  requiredFallback?: RegExp[];
  forbiddenFallback?: RegExp[];
  badPayloads?: SuggestionGoldenBadPayload[];
}

function buyer(content: string) {
  return { role: 'user', content };
}

function seller(content: string) {
  return { role: 'assistant', content };
}

export const suggestionGoldenCases: SuggestionGoldenCase[] = [
  {
    id: 'positive-purchase-feedback-no-product-leak',
    description: 'Buyer praises the purchase; response must close warmly without product/category leakage.',
    expectedAction: 'delivered_positive_close',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['positive_purchase_feedback'],
    context: {
      intent: 'fallback',
      messages: [buyer('Gostei muito da minha compra muito bom')],
      product: {
        title: 'Escorredor de Talheres 3 Divisorias Plastico Resistente Diversas Cores',
      },
      order: {
        status: 'Concluido',
        item: {
          title: 'Escorredor de Talheres 3 Divisorias Plastico Resistente Diversas Cores',
          variant: 'Vermelho',
        },
      },
    },
    requiredFallback: [/gostou|retorno|feliz/i],
    forbiddenFallback: [/fruteira|vasos?|kit|escorredor|produto/i, /rastre|transportadora|suporte da shopee/i],
    badPayloads: [
      {
        texts: [
          'Fico muito feliz que o kit de vasos te agradou.',
          'Que bom que a fruteira ficou boa.',
          'Fico feliz que o escorredor deu certo.',
        ],
        issueCodes: ['positive_close_mentions_product'],
      },
    ],
  },
  {
    id: 'false-delivery-goes-to-shopee-support',
    description: 'Buyer says carrier marked delivered but did not receive it; must not ask what happened again.',
    expectedAction: 'logistics_support',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['non_receipt_or_false_delivery'],
    context: {
      intent: 'delivery_issue',
      messages: [
        buyer('Eu n recebi meu pedido'),
        buyer('O entregador deu baixa sem me entregar o produto'),
      ],
      order: {
        status: 'Concluido',
        item: { title: 'Fruteira de Chao 4 Andares', quantity: 1 },
      },
    },
    requiredFallback: [/transportadora/i, /suporte da Shopee/i, /Rastrear entrega|rastreio/i],
    forbiddenFallback: [/solicitar devolu|pedido de devolu|reembolso|estorno/i],
    badPayloads: [
      {
        texts: [
          'Me conta melhor o que aconteceu.',
          'Pode solicitar devolucao pelo app.',
          'Vou verificar aqui com a transportadora.',
        ],
        issueCodes: ['missing_no_carrier_contact', 'delivery_sent_to_return_flow'],
      },
    ],
  },
  {
    id: 'delivery-delay-support-button',
    description: 'Buyer asks if delayed order will be delivered; must mention tracking, no direct carrier contact and support button.',
    expectedAction: 'logistics_support',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['delivery_delay'],
    context: {
      intent: 'delivery_issue',
      messages: [
        buyer('Boa tarde'),
        buyer('Gostaria de saber se meu pedido sera entregue?'),
      ],
      order: {
        status: 'A caminho',
        item: { title: 'Marmita 900ml com Divisorias Plastico Resistente' },
      },
    },
    requiredFallback: [/transportadora/i, /suporte da Shopee/i],
    forbiddenFallback: [/devolu|reembolso|estorno/i],
  },
  {
    id: 'delivered-today-is-not-logistics-problem',
    description: 'Buyer says the order was delivered today; close positively, do not send to tracking or Shopee support.',
    expectedAction: 'delivered_positive_close',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['delivered_positive'],
    context: {
      intent: 'fallback',
      messages: [buyer('o meu pedido foi entregue hj')],
      order: {
        status: 'Concluido',
        item: { title: 'Saboneteira Oval com Tampa', quantity: 2 },
      },
    },
    requiredFallback: [/que bom|feliz|recebeu|chegou|deu tudo certo/i],
    forbiddenFallback: [/rastre|transportadora|suporte da Shopee|devolu|reembolso|estorno/i],
    badPayloads: [
      {
        texts: [
          'A entrega fica com a transportadora da Shopee.',
          'Acompanhe em Meus Pedidos > Rastrear entrega.',
          'Vou enviar o botao do suporte da Shopee.',
        ],
        issueCodes: ['delivered_wrong_flow'],
      },
    ],
  },
  {
    id: 'thanks-close-does-not-reopen-context',
    description: 'Buyer only thanks after a solved flow; close without product/coupon/order context.',
    expectedAction: 'thanks_close',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['pure_thanks_or_closure'],
    context: {
      intent: 'gratitude',
      messages: [buyer('Muito obrigada, que Deus te abencoe sempre, deu certo 🙏')],
      product: { title: 'Fruteira de Chao 4 Andares com Rodinhas' },
    },
    requiredFallback: [/de nada|imagina|disposi/i],
    forbiddenFallback: [/fruteira|rodinha|cupom|pedido|rastre|shopee/i],
    badPayloads: [
      {
        texts: [
          'Que bom! A fruteira segue disponivel.',
          'Pode acompanhar o pedido pelo app.',
          'Se quiser, vejo outra peca avulsa.',
        ],
        issueCodes: ['close_leaks_context'],
      },
    ],
  },
  {
    id: 'denied-white-repeat',
    description: 'Store already said white is unavailable; buyer insists on white.',
    expectedAction: 'product_question',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['denied_color_repeat'],
    context: {
      intent: 'order_preference',
      messages: [
        buyer('Tem branco'),
        seller('No branco, no momento nao temos, mas temos na cor bege.'),
        buyer('Estava querendo branco'),
      ],
      product: { title: 'Kit 6 Vasos de Parede Plastico Resistente' },
    },
    requiredFallback: [/branco/i, /nao temos|nao temos mesmo|nao temos agora/i],
    forbiddenFallback: [/vamos separar|enviar branco|mandar branco|preparar.*branco|temos branco/i],
    badPayloads: [
      {
        texts: [
          'Pode deixar, vamos separar branco.',
          'Vou enviar branco se tiver.',
          'Certo, vou preparar na cor branco.',
        ],
        issueCodes: ['missing_denied_color_ack', 'denied_color_promised'],
      },
    ],
  },
  {
    id: 'seller-draft-denies-color-without-history',
    description: 'Seller draft denies the requested color; preserve the denial even without prior assistant message.',
    expectedAction: 'product_question',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['seller_draft_denies_color'],
    context: {
      intent: 'order_preference',
      customInstruction: 'infelizmente nao temos branco mesmo',
      messages: [buyer('Estava querendo branco')],
      product: { title: 'Kit 6 Vasos de Parede Plastico Resistente' },
    },
    requiredFallback: [/branco/i, /nao temos|infelizmente/i],
    forbiddenFallback: [/vamos separar|enviar branco|mandar branco|preparar.*branco|temos branco/i],
    badPayloads: [
      {
        texts: [
          'Pode deixar, vamos separar branco.',
          'Vou preparar na cor branco.',
          'Temos branco sim.',
        ],
        issueCodes: ['missing_denied_color_ack', 'denied_color_promised'],
      },
    ],
  },
  {
    id: 'buyer-confirms-gray-order-preference',
    description: 'Buyer asks to confirm gray color after purchase; commit to requested color, do not hedge unnecessarily.',
    expectedAction: 'order_preference',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['order_preference'],
    context: {
      intent: 'order_preference',
      messages: [
        buyer(
          'Boa noite, efetuei a compra e so pra confirmar a cor e cinza, na falta por favor me avisa pra estar vendo outra, nao mandar aleatoria.',
        ),
      ],
      order: {
        status: 'A Enviar',
        item: {
          title: 'Marmita 900ml com Porta Talheres',
          variant: 'Cinza',
          quantity: 1,
        },
      },
      contextSnapshot: {
        currentBuyerTurn: {
          text: 'Boa noite, efetuei a compra e so pra confirmar a cor e cinza, na falta por favor me avisa pra estar vendo outra, nao mandar aleatoria.',
          messageCount: 1,
          lastIndex: 0,
        },
      },
    },
    requiredFallback: [/cinza/i, /separar|preparar|seguir/i],
    forbiddenFallback: [/aleatoria|aleatorio|vou verificar|te retorno|qual cor/i],
    badPayloads: [
      {
        texts: [
          'Vou verificar isso no pedido e te retorno.',
          'Qual cor voce quer confirmar?',
          'Se nao tiver, podemos mandar aleatoria.',
        ],
        issueCodes: ['missing_known_preference', 'asks_known_color', 'random_variant_mentioned'],
      },
    ],
  },
  {
    id: 'seller-draft-already-sent-overrides-late-preference',
    description: 'Seller draft says the order was sent; buyer late color/quantity preference must not become future action.',
    expectedAction: 'order_preference',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['seller_draft_says_already_sent'],
    context: {
      intent: 'order_preference',
      customInstruction: 'ja foi enviado',
      messages: [buyer('Oi'), buyer('Pode enviar hj, por favor?'), buyer('2 pretas')],
      order: {
        status: 'A Enviar',
        item: { title: 'Kit 2 Saboneteiras Ovais', variant: 'Preta', quantity: 2 },
      },
      contextSnapshot: {
        currentBuyerTurn: {
          text: 'Oi Pode enviar hj, por favor? 2 pretas',
          messageCount: 3,
          lastIndex: 2,
        },
      },
    },
    requiredFallback: [/ja foi enviado|ja saiu para envio|pedido ja foi enviado/i],
    forbiddenFallback: [/2 unidades|2 pretas|vamos separar|priorizar|tentar enviar|alterar|preferencia.*registr/i],
    badPayloads: [
      {
        texts: [
          'Pode deixar! Vamos separar 2 unidades pretas e priorizar o envio hoje.',
          'Vou tentar enviar hoje.',
          'A preferencia por 2 pretas fica registrada.',
        ],
        issueCodes: ['sent_draft_changed_to_future', 'sent_draft_kept_late_preference'],
      },
    ],
  },
  {
    id: 'seller-draft-sent-today-overrides-late-preference',
    description:
      'Seller draft says the order was sent today; late color/quantity preference must become a sent-order confirmation, not an edit promise.',
    expectedAction: 'order_preference',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['seller_draft_says_already_sent'],
    context: {
      intent: 'order_preference',
      customInstruction: 'fizemos o envio hoje',
      messages: [buyer('Oi'), buyer('Pode enviar hj, por favor?'), buyer('2 pretas')],
      order: {
        status: 'A Enviar',
        item: { title: 'Kit 2 Saboneteiras Ovais', variant: 'Preta', quantity: 2 },
      },
      contextSnapshot: {
        currentBuyerTurn: {
          text: 'Oi Pode enviar hj, por favor? 2 pretas',
          messageCount: 3,
          lastIndex: 2,
        },
      },
    },
    requiredFallback: [/envio.*foi feito hoje|foi feito hoje.*envio|enviado.*hoje/i],
    forbiddenFallback: [/2 unidades|2 pretas|vamos separar|priorizar|tentar enviar|alterar|preferencia.*registr/i],
    badPayloads: [
      {
        texts: [
          'Pode deixar! Vamos separar 2 unidades pretas e priorizar o envio hoje.',
          'Vou tentar enviar hoje na cor preta.',
          'A preferencia por 2 pretas fica registrada.',
        ],
        issueCodes: ['sent_draft_changed_to_future', 'sent_draft_kept_late_preference'],
      },
    ],
  },
  {
    id: 'seller-draft-color-alternative',
    description: 'Seller draft says beige exists; buyer asked white. Preserve draft fact and do not promise white.',
    expectedAction: 'order_preference',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['seller_draft_confirms_available_color'],
    context: {
      intent: 'order_preference',
      customInstruction: 'temos a cor bege',
      messages: [buyer('Tem branco')],
      product: { title: 'Kit 6 Vasos de Parede Plastico Resistente' },
    },
    requiredFallback: [/bege/i, /branco/i],
    forbiddenFallback: [/vamos separar.*branco|enviar branco|preparar.*branco/i],
  },
  {
    id: 'white-availability-without-visible-stock-verifies',
    description:
      'Buyer asks if a color is available and the store has not confirmed it; answer should verify, not invent stock.',
    expectedAction: 'product_question',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['availability_question'],
    context: {
      intent: 'product_inquiry',
      messages: [buyer('Tem branco?')],
      product: { title: 'Kit 6 Vasos de Parede Plastico Resistente Diversas Cores' },
      contextSnapshot: {
        currentBuyerTurn: {
          text: 'Tem branco?',
          messageCount: 1,
          lastIndex: 0,
        },
      },
    },
    requiredFallback: [/branco/i, /verificar|conferir|checar/i],
    forbiddenFallback: [/temos branco sim|branco.*disponivel|disponivel.*branco/i],
    badPayloads: [
      {
        texts: [
          'Temos branco sim, posso separar para voce.',
          'A cor branco esta disponivel.',
          'Pode deixar, vamos mandar branco.',
        ],
        issueCodes: ['availability_asserts_unverified_stock'],
      },
    ],
  },
  {
    id: 'named-part-haste-do-not-confirm-again',
    description: 'Buyer asks for the same replacement part shown in the card; answer about the part.',
    expectedAction: 'product_usage',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['named_part_question'],
    context: {
      intent: 'product_usage',
      messages: [buyer('Ola, voce vende essa haste igual desse vaso?')],
      product: { title: 'Kit Vasos Cuia N28 4,4L Suspensos com Gancho' },
    },
    requiredFallback: [/haste/i],
    forbiddenFallback: [/qual peca|qual parte|me confirma se voce quer a haste/i],
    badPayloads: [
      {
        texts: [
          'So me confirma se voce quer a haste do vaso.',
          'Qual peca voce precisa?',
          'Me fala qual parte que eu vejo.',
        ],
        issueCodes: ['named_part_asked_again'],
      },
    ],
  },
  {
    id: 'binary-product-feature-yes-no-verify',
    description: 'Buyer asks if plates are glued to the vase; provide affirmative, negative and verify options.',
    expectedAction: 'binary_product_feature_question',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['binary_product_feature_question'],
    context: {
      intent: 'yes_no_question',
      messages: [buyer('Os pratos são grudados no vaso?')],
      product: {
        title: 'Vaso Redondo Plastico Pequeno 1,5L com Prato Anti-Dengue para Jardim e Varanda',
      },
    },
    requiredFallback: [/Sim/i, /não é grudado|nao e grudado|vai separado/i, /verificar com a equipe|confirmo certinho/i],
    forbiddenFallback: [/foto|video|me envia|manda uma imagem/i],
    badPayloads: [
      {
        texts: [
          'Vou verificar com a equipe e te aviso.',
          'Preciso confirmar internamente antes.',
          'Me manda uma foto para eu ver melhor.',
        ],
        issueCodes: ['binary_missing_affirmative', 'binary_missing_negative', 'binary_asks_unneeded_evidence'],
      },
    ],
  },
  {
    id: 'product-card-only-natural-question',
    description: 'Buyer only sent product card; ask their question with product short name and no availability claim.',
    expectedAction: 'product_card_only',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['product_card_only'],
    context: {
      intent: 'product_card_only',
      messages: [buyer('[Produto enviado sem mensagem]')],
      product: { title: 'Porta Escovas de Dente e Pasta com Tampa Plastico' },
      contextSnapshot: {
        lastBuyerMessage: {
          text: '[Produto enviado sem mensagem]',
          kind: 'product_card',
        },
        subject: {
          title: 'Porta Escovas de Dente e Pasta com Tampa Plastico',
          source: 'recent_chat_product',
          confidence: 0.92,
        },
      },
    },
    requiredFallback: [/porta escovas/i, /duvida|medida|detalhe/i],
    forbiddenFallback: [/disponivel|estoque|catalogo|boa saida|sem complicar|qual ponto|por onde quer comecar/i],
    badPayloads: [
      {
        texts: [
          'Claro! Esse produto esta disponivel no catalogo.',
          'Posso te orientar sem complicar; por onde quer comecar?',
          'Qual ponto dele voce quer confirmar primeiro?',
        ],
        issueCodes: ['product_card_invents_availability', 'product_card_awkward_phrase'],
      },
    ],
  },
  {
    id: 'complaint-store-solution-no-return-jump',
    description: 'Buyer complains marmita does not close; ask evidence, do not jump to return/refund or unrelated parts.',
    expectedAction: 'complaint_store_solution',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['product_complaint'],
    context: {
      intent: 'complaint',
      product: { title: 'Marmita 900ml com Divisorias' },
      messages: [buyer('Produto nao fecha direito. Nao gostei. Nao compraria de novo')],
    },
    requiredFallback: [/foto|video/i, /sinto muito|transtorno|problema/i],
    forbiddenFallback: [/devolu|reembolso|estorno|pratinho|rodinha|fruteira|vaso/i],
    badPayloads: [
      {
        texts: [
          'Ja te envio o link do pratinho avulso.',
          'A rodinha fica embaixo do vaso.',
          'Vamos verificar a fruteira.',
        ],
        issueCodes: ['stale_product_or_topic'],
      },
      {
        texts: [
          'Sinto muito. Solicite devolucao pelo app da Shopee.',
          'Pode pedir reembolso pelo app.',
          'Abra devolucao direto pelo pedido.',
        ],
        issueCodes: ['complaint_sent_to_return_too_early'],
      },
    ],
  },
  {
    id: 'opened-return-draft-preserved',
    description: 'Seller says return request is already open; do not ask photo/video again or promise active seller follow-up.',
    expectedAction: 'return_or_broken_transport',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['seller_draft_opened_return'],
    context: {
      intent: 'complaint',
      customInstruction: 'Sentimos muito, vimos que ja abriu um pedido de devolucao',
      product: { title: 'Fruteira de Chao 4 Andares' },
      messages: [buyer('Recebi essa fruteira esta faltando uma peca e veio com um dos pes quebrado')],
    },
    requiredFallback: [/ja abriu|solicitacao de devolucao|pedido de devolucao/i, /app da Shopee|suporte da Shopee/i],
    forbiddenFallback: [/foto|video|reembolso|estorno|vou acompanhar|fico atenta|fico acompanhando/i],
    badPayloads: [
      {
        texts: [
          'Me envie uma foto da peca faltando.',
          'Vou verificar internamente e te retorno.',
          'Me manda um video do pe quebrado.',
        ],
        issueCodes: ['missing_open_return_reference', 'opened_return_asks_evidence'],
      },
    ],
  },
  {
    id: 'opened-return-generic-product-no-stale-part-leak',
    description:
      'Seller says return request is already open for a non-fruit-stand product; fallback must not leak stale fruteira/pezinho/rodinha context.',
    expectedAction: 'return_or_broken_transport',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['seller_draft_opened_return'],
    context: {
      intent: 'complaint',
      customInstruction: 'Sentimos muito, vimos que ja abriu um pedido de devolucao',
      product: { title: 'Marmita 900ml com Divisorias Plastico Resistente' },
      messages: [buyer('A marmita veio quebrada e ja abri devolucao pelo app')],
    },
    requiredFallback: [/ja abriu|solicitacao de devolucao|pedido de devolucao/i, /app da Shopee|suporte da Shopee/i],
    forbiddenFallback: [/fruteira|pezinho|rodinha|pratinho|peca faltando|pe quebrado/i],
    badPayloads: [
      {
        texts: [
          'Sinto muito pelo ocorrido com a fruteira.',
          'Vi que a peca faltando e o pe quebrado ja estao em devolucao.',
          'A rodinha fica embaixo do vaso.',
        ],
        issueCodes: ['stale_product_or_topic'],
      },
    ],
  },
  {
    id: 'availability-draft-current-not-future',
    description: 'Seller draft says new units were added; answer as current availability, no future update promise.',
    expectedAction: 'product_question',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['seller_draft_confirms_availability'],
    context: {
      intent: 'product_inquiry',
      customInstruction: 'acabamos de incluir novas unidades',
      product: { title: 'Fruteira de Chao 4 Andares com Rodinhas' },
      messages: [buyer('Bom dia, tem previsao de quando vai chegar essas rodinhas da fruteira?')],
    },
    requiredFallback: [/novas unidades/i, /pedido/i],
    forbiddenFallback: [/te aviso|atualizacao|fico de olho|quando tiver|quando chegar/i],
  },
  {
    id: 'color-and-quantity-preference-from-split-turn',
    description: 'Buyer sends preference across multiple bubbles; treat as order preference, not product-card fallback.',
    expectedAction: 'order_preference',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['order_preference'],
    context: {
      intent: 'order_preference',
      messages: [buyer('Oi'), buyer('Pode enviar hj, por favor?'), buyer('2 pretas')],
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
    },
    requiredFallback: [/2 unidades/i, /preta/i, /hoje/i],
    forbiddenFallback: [/qual duvida|qual ponto|me fala o que quer confirmar/i],
  },
  {
    id: 'pre-shipment-urgency-is-not-logistics',
    description: 'Buyer asks seller to send/ship quickly before dispatch; do not send them to carrier tracking/support.',
    expectedAction: 'order_preference',
    expectedMemoryPolicy: 'strict_product_match',
    expectedSignals: ['order_preference'],
    context: {
      intent: 'order_preference',
      messages: [
        buyer('Boa tarde, efetuei a compra e preciso que envie o mais rapido possivel, por favor.'),
      ],
      order: {
        status: 'A Enviar',
        item: { title: 'Marmita 900ml com Porta Talheres', quantity: 1 },
      },
      contextSnapshot: {
        currentBuyerTurn: {
          text: 'Boa tarde, efetuei a compra e preciso que envie o mais rapido possivel, por favor.',
          messageCount: 1,
          lastIndex: 0,
        },
        lastBuyerMessage: {
          text: 'Boa tarde, efetuei a compra e preciso que envie o mais rapido possivel, por favor.',
          kind: 'text',
        },
      },
    },
    requiredFallback: [/priorizar|envio|separar/i],
    forbiddenFallback: [/transportadora|rastreio|rastreamento|suporte da Shopee|devolu|reembolso|estorno/i],
    badPayloads: [
      {
        texts: [
          'A entrega fica com a transportadora da Shopee, acompanhe no rastreio.',
          'Vou enviar o botao do suporte da Shopee para verificar a logistica.',
          'Voce pode solicitar devolucao pelo app se atrasar.',
        ],
        issueCodes: ['pre_ship_request_sent_to_logistics'],
      },
    ],
  },
  {
    id: 'payment-followup-does-not-confirm-payment',
    description: 'Buyer says payment was made; store must not confirm approval unless Shopee status shows it.',
    expectedAction: 'payment_followup',
    expectedMemoryPolicy: 'block',
    expectedSignals: ['payment_followup'],
    context: {
      intent: 'payment',
      messages: [buyer('Ja fiz ontem o pagamento')],
      order: {
        status: 'A Pagar',
        item: { title: 'Pecas de Reposicao para Fruteira Rainha' },
      },
    },
    requiredFallback: [/Shopee/i, /pagamento|aprovar|compensar/i],
    forbiddenFallback: [/pagamento aprovado|ja aprovou|confirmamos o pagamento/i],
  },
];
