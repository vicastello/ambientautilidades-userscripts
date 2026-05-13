import type { ChatMessage } from './providers/openai.js';
import type { SuggestionContextLike } from './responseMemory.js';
import type { SuggestionPlanForQuality, SuggestionPlanAction } from './suggestionQuality.js';

export type ConversationMemoryPolicy = 'block' | 'strict_product_match' | 'allow';

export interface ConversationIntelligenceState {
  action: SuggestionPlanAction;
  confidence: number;
  lastBuyerText: string;
  currentBuyerTurn: string;
  subjectTitle: string | null;
  subjectSource: string | null;
  buyerColors: string[];
  deniedColors: string[];
  buyerPart: string | null;
  signals: string[];
  factsToUse: string[];
  forbiddenTopics: string[];
  safeNextStep: string;
  memoryPolicy: ConversationMemoryPolicy;
}

const COLOR_TERMS = [
  'bege',
  'branco',
  'branca',
  'cinza',
  'preto',
  'preta',
  'marrom',
  'azul',
  'verde',
  'vermelho',
  'vermelha',
  'rosa',
  'amarelo',
  'amarela',
  'grafite',
  'transparente',
];

const COLOR_PATTERN =
  '(?:bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)';

function compact(value: string | null | undefined, max = 500): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normalize(value: string | null | undefined): string {
  return compact(value, 900)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s>/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isNonTypedBuyerContent(text: string): boolean {
  const value = compact(text, 800);
  return (
    /^\[produto enviado sem mensagem\]$/i.test(value) ||
    /^\[comprador enviou\/selecionou o produto sem pergunta escrita\]$/i.test(value) ||
    /^\[produto\]$/i.test(value)
  );
}

function currentBuyerTurnText(context: SuggestionContextLike | null): string {
  const fromSnapshot = compact(context?.contextSnapshot?.currentBuyerTurn?.text, 700);
  if (fromSnapshot) return fromSnapshot;

  const parts: string[] = [];
  for (let i = (context?.messages ?? []).length - 1; i >= 0; i -= 1) {
    const message = context?.messages?.[i];
    if (!message) continue;
    if (message.role === 'assistant') break;
    if (message.role !== 'user') continue;
    const text = compact(message.content, 500);
    if (!text || isNonTypedBuyerContent(text)) continue;
    parts.unshift(text);
  }
  return compact(parts.join(' '), 700);
}

function lastBuyerMessage(context: SuggestionContextLike | null): string {
  const fromSnapshot = compact(context?.contextSnapshot?.lastBuyerMessage?.text, 500);
  if (fromSnapshot) return fromSnapshot;
  const text = [...(context?.messages ?? [])]
    .reverse()
    .find((message) => message.role === 'user')
    ?.content;
  return compact(text, 500);
}

function focusBuyerText(context: SuggestionContextLike | null): string {
  return currentBuyerTurnText(context) || lastBuyerMessage(context);
}

function customInstructionText(context: SuggestionContextLike | null): string {
  return compact(context?.customInstruction, 500);
}

function buyerColorsFrom(context: SuggestionContextLike | null): string[] {
  const buyer = normalize(focusBuyerText(context));
  const variant = normalize(context?.order?.item?.variant);
  const haystack = [buyer, variant].filter(Boolean).join(' ');
  return COLOR_TERMS.filter((color) => new RegExp(`\\b${color}\\b`).test(haystack));
}

function assistantDeniedColors(context: SuggestionContextLike | null): string[] {
  const denied = new Set<string>();
  const assistantMessages = (context?.messages ?? []).filter(
    (message) => message.role === 'assistant',
  );
  for (const message of assistantMessages) {
    const text = normalize(message.content);
    if (!text) continue;
    for (const color of COLOR_TERMS) {
      const colorPattern = color.replace(/\s+/g, '\\s+');
      const colorBeforeDenial = new RegExp(
        `\\b(?:no|na|em|cor|na cor)?\\s*${colorPattern}\\b.{0,90}\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b`,
      );
      const denialBeforeColor = new RegExp(
        `\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b.{0,90}\\b${colorPattern}\\b`,
      );
      if (colorBeforeDenial.test(text) || denialBeforeColor.test(text)) denied.add(color);
    }
  }
  return [...denied];
}

function deniedColorsInText(text: string): string[] {
  const denied = new Set<string>();
  const normalized = normalize(text);
  if (!normalized) return [];
  for (const color of COLOR_TERMS) {
    const colorPattern = color.replace(/\s+/g, '\\s+');
    const colorBeforeDenial = new RegExp(
      `\\b(?:no|na|em|cor|na cor)?\\s*${colorPattern}\\b.{0,90}\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b`,
    );
    const denialBeforeColor = new RegExp(
      `\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b.{0,90}\\b${colorPattern}\\b`,
    );
    if (colorBeforeDenial.test(normalized) || denialBeforeColor.test(normalized)) {
      denied.add(color);
    }
  }
  return [...denied];
}

function draftDeniedColors(context: SuggestionContextLike | null): string[] {
  return deniedColorsInText(customInstructionText(context));
}

function buyerPartFrom(context: SuggestionContextLike | null): string | null {
  const buyer = normalize(focusBuyerText(context));
  const match = buyer.match(
    /\b(haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|pratinho|pratinhos|tampa|tampas|trava|travas)\b/,
  );
  const part = match?.[1];
  if (!part) return null;
  if (part === 'hastes') return 'haste';
  if (part === 'ganchos') return 'gancho';
  if (part === 'pezinhos') return 'pezinho';
  if (part === 'rodinhas') return 'rodinha';
  if (part === 'pratinhos') return 'pratinho';
  if (part === 'tampas') return 'tampa';
  if (part === 'travas') return 'trava';
  return part;
}

function draftConfirmsShipment(context: SuggestionContextLike | null): boolean {
  const draft = normalize(customInstructionText(context));
  if (!draft) return false;
  return (
    /\b(?:ja|j[aá])\s+(?:foi\s+)?(?:enviad[oa]|despachad[oa]|postad[oa])\b/.test(draft) ||
    /\b(?:foi\s+)?(?:enviad[oa]|despachad[oa]|postad[oa])\b.{0,40}\b(?:hoje|hj)\b/.test(
      draft,
    ) ||
    /\b(?:enviamos|enviei|despachamos|despachei|postamos|postei)\b.{0,50}\b(?:hoje|hj|pedido|produto|item)?\b/.test(
      draft,
    ) ||
    /\b(?:fizemos|realizamos|concluimos|feito|realizado|concluido)\b.{0,50}\b(?:envio|postagem|despacho)\b/.test(
      draft,
    ) ||
    /\b(?:envio|postagem|despacho)\b.{0,50}\b(?:feito|realizado|concluido|fizemos|realizamos|hoje|hj)\b/.test(
      draft,
    )
  );
}

function draftConfirmsColorAvailability(context: SuggestionContextLike | null): boolean {
  const draft = normalize(customInstructionText(context));
  if (!draft) return false;
  if (draftDeniedColors(context).length) return false;
  return (
    new RegExp(
      `\\b(?:temos|tem|tenho|trabalhamos|disponivel|disponiveis)\\b.{0,80}\\b(?:cor|cores|${COLOR_PATTERN})\\b`,
    ).test(draft) ||
    new RegExp(
      `\\b(?:cor|cores|${COLOR_PATTERN})\\b.{0,80}\\b(?:temos|tem|tenho|trabalhamos|disponivel|disponiveis)\\b`,
    ).test(draft)
  );
}

function draftConfirmsAvailability(context: SuggestionContextLike | null): boolean {
  const draft = normalize(customInstructionText(context));
  if (!draft) return false;
  return (
    /\b(?:acabamos|acabei|ja|foram|foi|esta|estao|temos|chegaram|chegou|voltou|voltaram|incluimos|incluidas|incluido)\b.{0,80}\b(?:unidades?|estoque|disponivel|disponiveis|disponibilidade)\b/.test(
      draft,
    ) ||
    /\b(?:fazer|finalizar|fechar|seguir)\b.{0,40}\b(?:pedido|compra)\b/.test(draft)
  );
}

function draftMentionsOpenedReturn(context: SuggestionContextLike | null): boolean {
  const draft = normalize(customInstructionText(context));
  if (!draft || !draft.includes('devolucao')) return false;
  return (
    /\b(?:ja|abriu|aberta|aberto|pedido|solicitacao|solicitou)\b.{0,100}\bdevolucao\b/.test(
      draft,
    ) ||
    /\bdevolucao\b.{0,100}\b(?:ja|abriu|aberta|aberto|pedido|solicitacao|solicitou)\b/.test(
      draft,
    )
  );
}

function isPureThanksOrClosure(text: string): boolean {
  const value = normalize(text);
  if (!value || value.length > 140) return false;
  const thanks = /\b(obrigad[ao]s?|obg|brigad[ao]s?|valeu|vlw|agradeco|gratidao)\b/.test(
    value,
  );
  const resolved = /\b(deu certo|funcionou|consegui|resolvid[ao]|deus te abencoe|deus abencoe)\b/.test(
    value,
  );
  const asksMore = /\b(como|faco|fazer|resgatar|problema|duvida|quebrad|faltou|nao|n)\b/.test(
    value.replace(/\bdeu certo\b/g, ''),
  );
  return thanks && (resolved || !asksMore);
}

function isPureAcknowledgement(text: string): boolean {
  const value = normalize(text);
  return (
    value.length > 0 &&
    value.length < 60 &&
    /^(?:ok|okay|blz|beleza|certo|certinho|ta|ta bom|tudo bem|td bem|show|combinado|fechado|tranquilo|tranquila|perfeito)(?:\s+(?:entao|obrigad[ao]|obg|valeu|vlw))*$/.test(
      value,
    )
  );
}

function isPositivePurchaseFeedback(text: string): boolean {
  const value = normalize(text);
  if (!value || value.length > 180) return false;
  const praise =
    /\b(gostei|amei|adorei|muito bom|muito boa|otimo|otima|excelente|perfeito|perfeita|maravilhoso|maravilhosa)\b/.test(
      value,
    );
  const purchase = /\b(compra|pedido|produto|item|recebi|chegou)\b/.test(value);
  const complaint = /\b(nao|n|ruim|defeito|quebrad|faltou|faltando|demora|atras|devolu|reembolso|estorno|problema)\b/.test(
    value,
  );
  return praise && purchase && !complaint;
}

function isPreShipmentSendRequest(text: string): boolean {
  const value = normalize(text);
  if (!value) return false;
  const sendVerb = '(?:enviar|envie|enviem|envia|envio|enviado|mandar|mande|mandem|postar|poste|postem|postagem|despachar|despache|despachem|despacho|separar|separe|separem)';
  const urgency = '(?:hoje|hj|rapido|mais rapido|urgente|quanto antes|assim que possivel|o quanto antes)';
  return (
    new RegExp(`\\b(?:pode|consegue|conseguem|tem como|favor|por favor|preciso|queria|quero|gostaria)\\b.{0,120}\\b${sendVerb}\\b`).test(
      value,
    ) ||
    new RegExp(`\\b${sendVerb}\\b.{0,120}\\b${urgency}\\b`).test(value) ||
    new RegExp(`\\b${urgency}\\b.{0,120}\\b${sendVerb}\\b`).test(value) ||
    /\b(?:mandar|postar|despachar|enviar)\b.{0,80}\b(?:logo|cedo|rapido)\b/.test(value)
  );
}

function isProductCardOnly(context: SuggestionContextLike | null, currentTurn: string): boolean {
  return (
    !currentTurn &&
    (context?.contextSnapshot?.lastBuyerMessage?.kind === 'product_card' ||
      context?.intent === 'product_card_only')
  );
}

function isBinaryProductFeatureQuestion(text: string): boolean {
  const value = normalize(text);
  if (!value || value.length > 220) return false;
  const hasSubject =
    /\b(pratos?|pratinhos?|vasos?|tampas?|hastes?|ganchos?|rodinhas?|pezinhos?|cestos?|pecas?|partes?|produto|item)\b/.test(
      value,
    );
  const hasFeatureRelation =
    /\b(grudad\w*|fix\w*|separad\w*|solt\w*|encaix\w*|removiveis?|vem com|junto|preso|serve|cabe|compativel|anti dengue)\b/.test(
      value,
    );
  const isAvailabilityOrSale = /\b(vende|vender|valor|preco|estoque|disponivel)\b/.test(value);
  return hasSubject && hasFeatureRelation && !isAvailabilityOrSale;
}

function isAvailabilityQuestion(text: string): boolean {
  const value = normalize(text);
  if (!value || value.length > 180 || isPreShipmentSendRequest(value)) return false;
  const asksAvailability =
    /\b(?:tem|t[eê]m|possui|possuem|vende|vendem|trabalha|trabalham|disponivel|disponiveis|estoque)\b/.test(
      value,
    );
  const hasSpecificSubject =
    new RegExp(`\\b(?:${COLOR_PATTERN}|haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|pratinho|pratinhos|tampa|tampas|pe[cç]a|pecas|reposição|reposicao|avulsa|avulso)\\b`).test(
      value,
    );
  return asksAvailability && hasSpecificSubject;
}

function subjectTitle(context: SuggestionContextLike | null): string | null {
  return (
    compact(context?.contextSnapshot?.subject?.title, 240) ||
    compact(context?.product?.title, 240) ||
    compact(context?.order?.item?.title, 240) ||
    null
  );
}

function memoryPolicyFor(action: SuggestionPlanAction, hasSellerDraft: boolean): ConversationMemoryPolicy {
  if (hasSellerDraft) return 'block';
  if (
    action === 'product_question' ||
    action === 'product_usage' ||
    action === 'binary_product_feature_question' ||
    action === 'complaint_store_solution' ||
    action === 'order_preference'
  ) {
    return 'strict_product_match';
  }
  return action === 'needs_clarification' ? 'allow' : 'block';
}

function baseFacts(params: {
  lastBuyerText: string;
  subject: string | null;
  context: SuggestionContextLike | null;
  buyerPart: string | null;
  buyerColors: string[];
}): string[] {
  return [
    params.lastBuyerText ? `Ultima mensagem real do comprador: ${compact(params.lastBuyerText, 240)}` : '',
    params.subject ? `Assunto corrente: ${params.subject}` : '',
    params.context?.order?.status ? `Status visivel do pedido: ${compact(params.context.order.status, 80)}` : '',
    params.context?.order?.item?.variant
      ? `Variacao/cor visivel: ${compact(params.context.order.item.variant, 120)}`
      : '',
    params.buyerPart ? `Peca mencionada pelo comprador: ${params.buyerPart}` : '',
    params.buyerColors.length ? `Cores mencionadas/visiveis: ${params.buyerColors.join(', ')}` : '',
  ].filter(Boolean);
}

export function deriveConversationIntelligence(
  context: SuggestionContextLike | null,
): ConversationIntelligenceState {
  const currentTurn = currentBuyerTurnText(context);
  const lastBuyer = focusBuyerText(context);
  const lower = normalize(lastBuyer);
  const draft = normalize(customInstructionText(context));
  const subject = subjectTitle(context);
  const buyerColors = buyerColorsFrom(context);
  const deniedColors = [...new Set([...assistantDeniedColors(context), ...draftDeniedColors(context)])];
  const deniedBuyerColor = deniedColors.find((color) => buyerColors.includes(color)) ?? null;
  const buyerPart = buyerPartFrom(context);
  const signals: string[] = [];

  const hasSellerDraft = !!customInstructionText(context);
  const shipmentDraft = draftConfirmsShipment(context);
  const colorAvailabilityDraft = draftConfirmsColorAvailability(context);
  const availabilityDraft = draftConfirmsAvailability(context);
  const openedReturnDraft = draftMentionsOpenedReturn(context);
  const nonReceipt =
    /\b(?:nao|n)\s+(?:recebi|recebeu|chegou)\b/.test(lower) ||
    /\bsem\s+(?:me\s+)?entregar\b/.test(lower) ||
    /\bdeu baixa\b.{0,80}\b(?:sem|nao|n)\b.{0,32}\bentreg/.test(lower) ||
    /\bentregador\b.{0,80}\b(?:sem|nao|n)\b.{0,32}\bentreg/.test(lower);
  const deliveryDelay =
    nonReceipt ||
    /\b(entrega atrasad|demora na entrega|demorando na entrega|atrasou|atrasad[ao]|rastreio|rastreamento|transportadora|nao chegou|n chegou|sera entregue|ser[aá] entregue)\b/.test(
      lower,
    );
  const futureDeliveryQuestion =
    /\b(?:sera|vai ser|ser entregue|sera entregue|vai chegar|chega|chegar)\b.{0,40}\b(?:pedido|produto|entregue|entrega)\b/.test(
      lower,
    ) ||
    /\b(?:pedido|produto|entrega)\b.{0,60}\b(?:sera|vai ser|ser entregue|sera entregue|vai chegar|chega|chegar)\b/.test(
      lower,
    ) ||
    /\b(?:gostaria|queria|quero|preciso)\b.{0,80}\b(?:saber|ver)\b.{0,80}\b(?:entregue|entrega|chegar)\b/.test(
      lower,
    );
  const deliveredPositive =
    isPositivePurchaseFeedback(lastBuyer) ||
    (!nonReceipt &&
      !futureDeliveryQuestion &&
      (/\b(?:pedido|produto|compra|encomenda)\b.{0,60}\b(?:foi|esta|ta|consta|aparece|apareceu|chegou)?\s*(?:entregue|chegou)\b/.test(
        lower,
      ) ||
        /\b(?:chegou|entregue)\b.{0,32}\b(?:hoje|hj|certinho|certo|com sucesso)?\b/.test(
          lower,
        )));
  const orderPreference =
    (/\b(cor|cinza|preto|preta|pretos|pretas|branco|branca|marrom|azul|verde|vermelho|vermelha|rosa|aleator|sortid|\d{1,3})\b/.test(
      lower,
    ) &&
      /\b(confirmar|confirma|mandar|enviar|envio|separar|postar|falta|preferencia|preferência|menino|menina|hoje|hj)\b/.test(
        lower,
      )) ||
    /\b(?:pode|consegue|conseguem|tem como|favor|por favor|quero|queria|preciso)\b.{0,80}\b(?:enviar|mandar|separar|postar)\b/.test(
      lower,
    ) ||
    isPreShipmentSendRequest(lower);
  const payment =
    /\b(paguei|pago|pagou|pagamento|fiz.{0,24}pagamento|pix|boleto|cartao)\b/.test(lower) ||
    /\ba pagar\b/.test(normalize(context?.order?.status));
  const returnOrBroken =
    openedReturnDraft ||
    /\b(reembols|devolu|estorno)\b/.test(lower) ||
    /\b(devolu|pedido de devolucao|solicitacao de devolucao)\b/.test(draft) ||
    /\b(?:veio|chegou|recebi|entregou)\b.{0,50}\b(?:quebrad|avariad|danificad)\b/.test(
      lower,
    );
  const complaint =
    /\b(nao fecha|nao gostei|nao compraria|defeit|estragad|veio diferent|produto ruim|faltou|faltando|quebrou)\b/.test(
      lower,
    );
  const partQuestion =
    !!buyerPart && /\b(vende|vender|tem|igual|separado|avuls|avulsa|avulso|repor|reposicao|reposi[cç][aã]o)\b/.test(
      lower,
    );
  const binaryProductFeatureQuestion = isBinaryProductFeatureQuestion(lastBuyer);
  const availabilityQuestion = isAvailabilityQuestion(lastBuyer) && !partQuestion;
  const productCardOnly = isProductCardOnly(context, currentTurn);

  let action: SuggestionPlanAction = 'needs_clarification';
  let confidence = 0.72;
  let safeNextStep = 'responder diretamente a ultima mensagem usando somente fatos visiveis';
  let forbiddenTopics = ['inventar dados nao visiveis'];

  if (deniedBuyerColor) {
    signals.push(draftDeniedColors(context).includes(deniedBuyerColor) ? 'seller_draft_denies_color' : 'denied_color_repeat');
    action = 'product_question';
    confidence = 0.97;
    safeNextStep = `reconhecer que ${deniedBuyerColor} infelizmente nao temos mesmo, nao prometer separar/enviar essa cor e fechar oferecendo ajuda com outra opcao`;
    forbiddenTopics = [
      'vamos separar',
      `enviar ${deniedBuyerColor}`,
      `mandar ${deniedBuyerColor}`,
      `preparar ${deniedBuyerColor}`,
    ];
  } else if (shipmentDraft) {
    signals.push('seller_draft_says_already_sent');
    action = 'order_preference';
    confidence = 0.98;
    safeNextStep =
      'informar que o pedido/produto ja foi enviado; nao retomar preferencia nova do comprador, nao falar em alterar pedido e nao transformar em acao futura';
    forbiddenTopics = [
      'vamos separar',
      'vou separar',
      'priorizar envio',
      'tentar enviar',
      'caso nao seja possivel separar',
      'preferencia fica registrada',
      'alterar pedido',
      'mudar o envio',
    ];
  } else if (colorAvailabilityDraft) {
    signals.push('seller_draft_confirms_available_color');
    action = 'order_preference';
    confidence = 0.95;
    safeNextStep =
      'informar a cor/variacao disponivel no rascunho do vendedor; se o comprador pediu outra cor, apresentar a alternativa do rascunho e nao prometer a cor pedida pelo comprador';
    forbiddenTopics = [
      'seguir cor pedida pelo comprador se o rascunho trouxe outra cor',
      'inventar disponibilidade de outra cor',
    ];
  } else if (availabilityDraft) {
    signals.push('seller_draft_confirms_availability');
    action = 'product_question';
    confidence = 0.94;
    safeNextStep =
      'informar que as novas unidades ja estao disponiveis/incluidas e convidar o comprador a fazer ou finalizar o pedido, sem prometer avisar atualizacao futura';
    forbiddenTopics = [
      'avisar quando atualizar',
      'acompanhar atualizacao',
      'deixar por dentro',
      'estoque pendente',
    ];
  } else if (isPureThanksOrClosure(lastBuyer)) {
    signals.push('pure_thanks_or_closure');
    action = 'thanks_close';
    confidence = 0.96;
    safeNextStep = 'responder ao agradecimento e fechar com disponibilidade curta';
    forbiddenTopics = ['produto', 'pedido', 'rastreio', 'transportadora', 'Shopee', 'devolucao'];
  } else if (isPureAcknowledgement(lastBuyer)) {
    signals.push('pure_acknowledgement');
    action = 'acknowledgement_close';
    confidence = 0.94;
    safeNextStep = 'fechar de forma curta, sem puxar assunto novo';
    forbiddenTopics = ['produto', 'pedido', 'rastreio', 'transportadora', 'Shopee', 'devolucao'];
  } else if (deliveredPositive) {
    signals.push(isPositivePurchaseFeedback(lastBuyer) ? 'positive_purchase_feedback' : 'delivered_positive');
    action = 'delivered_positive_close';
    confidence = 0.96;
    safeNextStep = isPositivePurchaseFeedback(lastBuyer)
      ? 'agradecer o elogio e fechar com disponibilidade curta, sem citar produto especifico'
      : 'dizer que bom que chegou, agradecer o aviso e fechar com disponibilidade curta';
    forbiddenTopics = ['produto especifico', 'rastreio', 'transportadora', 'suporte da Shopee', 'devolucao'];
  } else if (availabilityQuestion) {
    signals.push('availability_question');
    action = 'product_question';
    confidence = 0.9;
    safeNextStep =
      'responder diretamente sobre a cor/peca perguntada; se a disponibilidade nao estiver visivel, dizer que vai verificar antes de confirmar';
    forbiddenTopics = ['perguntar qual duvida', 'ignorar a cor/peca perguntada', 'afirmar estoque sem dado visivel'];
  } else if (orderPreference) {
    signals.push('order_preference');
    action = 'order_preference';
    confidence = 0.92;
    safeNextStep = isPreShipmentSendRequest(lower)
      ? 'confirmar que a loja vai separar/priorizar o envio conforme o pedido do comprador e avisar antes se houver impossibilidade; nao tratar como rastreio, transportadora ou suporte da Shopee'
      : 'confirmar que a loja vai separar/enviar a cor ou variacao pedida e avisar antes se houver impossibilidade';
    forbiddenTopics = isPreShipmentSendRequest(lower)
      ? ['transportadora', 'rastreio', 'suporte da Shopee', 'devolucao']
      : ['pedir confirmacao da preferencia ja informada', 'envio aleatorio'];
  } else if (deliveryDelay) {
    signals.push(nonReceipt ? 'non_receipt_or_false_delivery' : 'delivery_delay');
    action = 'logistics_support';
    confidence = 0.96;
    safeNextStep =
      'pedir desculpas, orientar rastreio no app, explicar que a loja nao tem contato direto com a transportadora e enviar o botao do suporte da Shopee';
    forbiddenTopics = ['devolucao', 'reembolso', 'estorno', 'Solicitar devolucao'];
  } else if (returnOrBroken) {
    signals.push(openedReturnDraft ? 'seller_draft_opened_return' : 'return_or_broken_transport');
    action = 'return_or_broken_transport';
    confidence = 0.93;
    safeNextStep = openedReturnDraft
      ? 'pedir desculpas, reconhecer que a solicitacao de devolucao ja foi aberta pelo app da Shopee e orientar acompanhar pelo app/suporte da Shopee'
      : 'pedir desculpas pela avaria e orientar solicitacao de devolucao pelo app da Shopee ou suporte da Shopee';
    forbiddenTopics = openedReturnDraft
      ? ['reembolso', 'estorno', 'pedir foto ou video', 'voltar para diagnostico']
      : ['reembolso', 'estorno', 'culpar o comprador'];
  } else if (payment) {
    signals.push('payment_followup');
    action = 'payment_followup';
    confidence = 0.86;
    safeNextStep = 'informar que a Shopee confirma o pagamento no sistema e que o pedido atualiza quando aprovar';
    forbiddenTopics = ['confirmar aprovacao sem aparecer no sistema', 'inventar prazo'];
  } else if (complaint) {
    signals.push('product_complaint');
    action = 'complaint_store_solution';
    confidence = 0.9;
    safeNextStep = 'pedir desculpas e solicitar foto ou video curto do problema para orientar a solucao pela loja';
    forbiddenTopics = ['devolucao automatica', 'reembolso', 'estorno', 'culpar o comprador'];
  } else if (binaryProductFeatureQuestion) {
    signals.push('binary_product_feature_question');
    action = 'binary_product_feature_question';
    confidence = 0.91;
    safeNextStep =
      'gerar tres opcoes de decisao para a pergunta binaria: uma confirmando como sim, uma negando como nao e uma neutra dizendo que vai verificar com a equipe antes de afirmar';
    forbiddenTopics = [
      'pedir foto',
      'pedir confirmacao do que ja foi perguntado',
      'responder todas as opcoes como vou verificar',
    ];
  } else if (productCardOnly) {
    signals.push('product_card_only');
    action = 'product_card_only';
    confidence = 0.9;
    safeNextStep = `perguntar de forma natural qual duvida o comprador tem sobre ${subject ?? 'esse produto'}`;
    forbiddenTopics = ['estoque', 'disponibilidade', 'catalogo', 'venda garantida', 'peca interna sem ser perguntada'];
  } else if (partQuestion) {
    signals.push('named_part_question');
    action = 'product_usage';
    confidence = 0.94;
    safeNextStep = `responder sobre ${buyerPart} ja mencionada pelo comprador, sem pedir confirmacao da peca novamente`;
    forbiddenTopics = ['pedir confirmacao da peca ja mencionada', 'qual parte', 'qual peca'];
  }

  let factsToUse = baseFacts({
    lastBuyerText: lastBuyer,
    subject,
    context,
    buyerPart,
    buyerColors,
  }).slice(0, 12);
  if (
    action === 'thanks_close' ||
    action === 'acknowledgement_close' ||
    action === 'delivered_positive_close'
  ) {
    factsToUse = lastBuyer
      ? [`Ultima mensagem real do comprador: ${compact(lastBuyer, 240)}`]
      : [];
  }

  return {
    action,
    confidence,
    lastBuyerText: lastBuyer,
    currentBuyerTurn: currentTurn,
    subjectTitle: subject,
    subjectSource: context?.contextSnapshot?.subject?.source ?? null,
    buyerColors,
    deniedColors,
    buyerPart,
    signals,
    factsToUse,
    forbiddenTopics,
    safeNextStep,
    memoryPolicy: memoryPolicyFor(action, hasSellerDraft),
  };
}

export function applyConversationIntelligenceToPlan(
  plan: SuggestionPlanForQuality,
  intelligence: ConversationIntelligenceState,
): SuggestionPlanForQuality {
  const shouldOverride =
    intelligence.confidence >= 0.86 ||
    intelligence.signals.some((signal) =>
      [
        'denied_color_repeat',
        'seller_draft_says_already_sent',
        'positive_purchase_feedback',
        'non_receipt_or_false_delivery',
        'named_part_question',
        'binary_product_feature_question',
      ].includes(signal),
    );

  if (!shouldOverride || intelligence.action === 'needs_clarification') {
    return {
      ...plan,
      facts_to_use: [...intelligence.factsToUse, ...plan.facts_to_use].slice(0, 12),
      forbidden_topics: [...new Set([...plan.forbidden_topics, ...intelligence.forbiddenTopics])].slice(0, 12),
      confidence: Math.max(plan.confidence ?? 0, intelligence.confidence - 0.15),
    };
  }

  return {
    ...plan,
    action: intelligence.action,
    facts_to_use: [...intelligence.factsToUse, ...plan.facts_to_use].slice(0, 12),
    forbidden_topics: [...new Set([...intelligence.forbiddenTopics, ...plan.forbidden_topics])].slice(0, 12),
    safe_next_step: intelligence.safeNextStep,
    confidence: Math.max(plan.confidence ?? 0, intelligence.confidence),
  };
}

export function buildConversationIntelligenceMessages(
  intelligence: ConversationIntelligenceState,
): ChatMessage[] {
  const lines = [
    'ESTADO SEMANTICO DA CONVERSA:',
    `Acao segura: ${intelligence.action}`,
    `Confianca: ${intelligence.confidence.toFixed(2)}`,
    intelligence.signals.length ? `Sinais detectados: ${intelligence.signals.join(', ')}` : '',
    intelligence.lastBuyerText
      ? `Ultima mensagem/turno real do comprador: ${compact(intelligence.lastBuyerText, 500)}`
      : '',
    intelligence.subjectTitle
      ? `Assunto corrente: ${intelligence.subjectTitle}${intelligence.subjectSource ? ` (fonte: ${intelligence.subjectSource})` : ''}`
      : '',
    intelligence.buyerPart ? `Peca mencionada: ${intelligence.buyerPart}` : '',
    intelligence.buyerColors.length ? `Cores mencionadas/visiveis: ${intelligence.buyerColors.join(', ')}` : '',
    intelligence.deniedColors.length ? `Cores ja negadas pela loja: ${intelligence.deniedColors.join(', ')}` : '',
    intelligence.factsToUse.length ? `Fatos obrigatorios: ${intelligence.factsToUse.join(' | ')}` : '',
    intelligence.forbiddenTopics.length
      ? `Assuntos proibidos: ${intelligence.forbiddenTopics.join(' | ')}`
      : '',
    `Proximo passo seguro: ${intelligence.safeNextStep}`,
    `Politica de memoria aprendida: ${intelligence.memoryPolicy}`,
    'Se este estado semantico conflitar com exemplo antigo ou memoria aprendida, ignore o exemplo antigo.',
  ].filter(Boolean);

  return [
    {
      role: 'system',
      content: lines.join('\n'),
    },
  ];
}
