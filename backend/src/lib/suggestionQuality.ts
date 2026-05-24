export type SuggestionPlanAction =
  | 'greeting'
  | 'thanks_close'
  | 'acknowledgement_close'
  | 'delivered_positive_close'
  | 'order_preference'
  | 'payment_followup'
  | 'product_question'
  | 'product_card_only'
  | 'product_usage'
  | 'binary_product_feature_question'
  | 'complaint_store_solution'
  | 'logistics_support'
  | 'missing_item_refund_followup'
  | 'return_or_broken_transport'
  | 'needs_clarification';

export interface SuggestionPlanForQuality {
  action: SuggestionPlanAction;
  last_buyer_meaning: string;
  facts_to_use: string[];
  forbidden_topics: string[];
  safe_next_step: string;
  confidence?: number;
}

export interface SuggestionQualityContext {
  intent?: string;
  customInstruction?: string | null;
  messages?: Array<{
    role?: string;
    content?: string;
  }>;
  product?: {
    title?: string;
    desc?: string;
  } | null;
  order?: {
    status?: string;
    item?: {
      title?: string;
      variant?: string;
      sku?: string;
      quantity?: number;
      price?: string;
    };
    facts?: string[];
  } | null;
  contextSnapshot?: {
    lastBuyerMessage?: {
      text?: string;
      kind?: string;
      productTitle?: string;
    } | null;
    currentBuyerTurn?: {
      text?: string;
      messageCount?: number;
      lastIndex?: number;
    };
    quality?: {
      status?: string;
      score?: number;
      blockers?: string[];
      warnings?: string[];
      summary?: string;
    };
  };
}

export interface SuggestionQualityIssue {
  code: string;
  message: string;
  severity: 'warn' | 'error';
  stanceKey?: string;
}

export interface ParsedSuggestionStance {
  key: string;
  text: string;
}

export interface SuggestionValidationResult {
  ok: boolean;
  issues: SuggestionQualityIssue[];
  stances: ParsedSuggestionStance[];
}

const PRODUCT_TERMS = [
  'fruteira',
  'floreira',
  'vaso',
  'vasos',
  'marmita',
  'marmitas',
  'tenis',
  'sapato',
  'escorredor',
  'porta escovas',
  'porta-escovas',
  'tabua',
  'tabuas',
  'rodinha',
  'rodinhas',
  'pezinho',
  'pezinhos',
  'pratinho',
  'pratinhos',
  'prato',
  'pratos',
  'tampa',
  'tampas',
  'cesto',
  'cestos',
  'gancho',
  'ganchos',
  'haste',
  'hastes',
  'peca avulsa',
  'pecas de reposicao',
];

const COLOR_TERMS = [
  'amarelo',
  'amarela',
  'azul',
  'bege',
  'branco',
  'branca',
  'cinza',
  'dourado',
  'grafite',
  'laranja',
  'marrom',
  'preto',
  'preta',
  'rosa',
  'roxo',
  'sortida',
  'transparente',
  'verde',
  'vermelho',
  'vermelha',
  'violeta',
  'aleatoria',
  'aleatorio',
];

const PART_TERMS = [
  'gancho',
  'ganchos',
  'haste',
  'hastes',
  'pezinho',
  'pezinhos',
  'pratinho',
  'pratinhos',
  'prato',
  'pratos',
  'rodinha',
  'rodinhas',
  'tampa',
  'tampas',
  'trava',
  'travas',
];

const STOPWORDS = new Set([
  'com',
  'para',
  'por',
  'das',
  'dos',
  'uma',
  'uns',
  'nas',
  'nos',
  'que',
  'esse',
  'essa',
  'este',
  'esta',
  'kit',
  'produto',
  'pedido',
  'loja',
  'shopee',
]);

function normalize(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s>\/-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compact(value: string | null | undefined, max = 240): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function parseSuggestionPayload(raw: string): ParsedSuggestionStance[] {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '');
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return [];
  const parsed = JSON.parse(match[0]) as {
    stances?: Array<{ key?: unknown; text?: unknown }>;
  };
  return (parsed.stances ?? [])
    .filter((stance): stance is { key: string; text: string } => {
      return typeof stance.key === 'string' && typeof stance.text === 'string';
    })
    .map((stance) => ({ key: stance.key, text: stance.text.trim() }))
    .filter((stance) => stance.text.length > 0);
}

function lastBuyerText(context: SuggestionQualityContext | null | undefined): string {
  return (
    context?.contextSnapshot?.lastBuyerMessage?.text?.replace(/\s+/g, ' ').trim() ||
    [...(context?.messages ?? [])]
      .reverse()
      .find((message) => message.role === 'user')
      ?.content?.replace(/\s+/g, ' ')
      .trim() || ''
  );
}

function isNonTypedBuyerContent(text: string): boolean {
  const compactText = compact(text, 800);
  return (
    /^\[produto enviado sem mensagem\]$/i.test(compactText) ||
    /^\[comprador enviou\/selecionou o produto sem pergunta escrita\]$/i.test(compactText) ||
    /^\[produto\]$/i.test(compactText)
  );
}

function currentBuyerTurnText(context: SuggestionQualityContext | null | undefined): string {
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

function customInstructionText(context: SuggestionQualityContext | null | undefined): string {
  return context?.customInstruction?.replace(/\s+/g, ' ').trim() || '';
}

function contextText(context: SuggestionQualityContext | null | undefined): string {
  return normalize(
    [
      context?.intent,
      context?.customInstruction ?? '',
      context?.contextSnapshot?.currentBuyerTurn?.text ?? '',
      context?.contextSnapshot?.lastBuyerMessage?.text ?? '',
      context?.product?.title ?? '',
      context?.product?.desc ?? '',
      context?.order?.status ?? '',
      context?.order?.item?.title ?? '',
      context?.order?.item?.variant ?? '',
      context?.order?.item?.sku ?? '',
      context?.order?.item?.price ?? '',
      ...(context?.order?.facts ?? []),
      ...(context?.messages ?? []).map((message) => message.content ?? ''),
    ].join(' '),
  );
}

function draftMentionsOpenedReturn(
  context: SuggestionQualityContext | null | undefined,
): boolean {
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

function draftConfirmsAvailability(
  context: SuggestionQualityContext | null | undefined,
): boolean {
  const draft = normalize(customInstructionText(context));
  if (!draft) return false;
  const availability =
    /\b(?:acabamos|acabei|ja|foram|foi|esta|estao|temos|chegaram|chegou|voltou|voltaram|incluimos|incluidas|incluido)\b.{0,80}\b(?:unidades?|estoque|disponivel|disponiveis|disponibilidade)\b/.test(
      draft,
    ) ||
    /\b(?:unidades?|estoque|disponivel|disponiveis|disponibilidade)\b.{0,80}\b(?:chegaram|chegou|voltou|voltaram|incluimos|incluidas|incluido|temos|ja)\b/.test(
      draft,
    );
  const orderCta = /\b(?:fazer|finalizar|fechar|seguir)\b.{0,40}\b(?:pedido|compra)\b/.test(
    draft,
  );
  return availability || orderCta;
}

function draftConfirmsShipment(
  context: SuggestionQualityContext | null | undefined,
): boolean {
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
    ) ||
    /\b(?:pedido|produto|item)\b.{0,50}\b(?:saiu|foi\s+(?:enviad[oa]|despachad[oa]|postad[oa]))\b/.test(
      draft,
    ) ||
    /\b(?:pedido|produto|item)\b.{0,50}\b(?:ja|j[aá])\s+(?:foi\s+)?(?:enviad[oa]|despachad[oa]|postad[oa])\b/.test(
      draft,
    )
  );
}

function draftShipmentMentionsToday(
  context: SuggestionQualityContext | null | undefined,
): boolean {
  const draft = normalize(customInstructionText(context));
  if (!draft) return false;
  return (
    /\b(?:hoje|hj)\b/.test(draft) &&
    /\b(?:enviad[oa]|envio|enviamos|enviei|despachad[oa]|despacho|despachamos|postad[oa]|postagem|postamos|fizemos)\b/.test(
      draft,
    )
  );
}

function contextMentionsFormalReturn(
  context: SuggestionQualityContext | null | undefined,
): boolean {
  return /\b(?:devolucao|devolver|pedido de devolucao|solicitacao de devolucao)\b/.test(
    contextText(context),
  );
}

function significantWords(value: string): string[] {
  return normalize(value)
    .split(' ')
    .filter((word) => word.length >= 4 && !STOPWORDS.has(word));
}

function shortProductName(context: SuggestionQualityContext | null | undefined): string {
  const title = context?.order?.item?.title || context?.product?.title || '';
  const normalized = normalize(title);
  if (/vasos?\s+cuia/.test(normalized)) return 'vasos cuia';
  if (/\bkit\b.{0,80}\bvasos?\b|\bvasos?\b.{0,80}\bkit\b/.test(normalized)) {
    return 'kit de vasos';
  }
  if (/\bvasos?\b/.test(normalized)) return 'vasos';
  if (normalized.includes('fruteira')) return 'fruteira';
  if (normalized.includes('floreira')) return 'floreiras';
  if (normalized.includes('marmita')) return 'marmita';
  if (normalized.includes('escorredor')) return 'escorredor';
  if (normalized.includes('porta talheres') || normalized.includes('porta-talheres')) {
    return 'porta talheres';
  }
  if (normalized.includes('porta escovas') || normalized.includes('porta-escovas')) {
    return 'porta escovas';
  }
  if (normalized.includes('tenis')) return 'tenis';
  if (normalized.includes('rodinha')) return 'rodinhas';
  if (normalized.includes('pezinho')) return 'pezinhos';
  if (normalized.includes('pecas de reposicao')) return 'pecas de reposicao';
  const words = significantWords(title).slice(0, 2);
  return words.length ? words.join(' ') : 'esse produto';
}

function productDeReference(product: string): string {
  const normalized = normalize(product);
  if (!normalized || normalized === 'esse produto') return 'desse produto';
  if (normalized.startsWith('kit ')) return `do ${product}`;
  if (normalized.startsWith('vasos') || normalized.startsWith('pratos')) return `dos ${product}`;
  if (normalized.startsWith('pecas') || normalized.startsWith('peças')) return `das ${product}`;
  return `de ${product}`;
}

function mentionsShortProductName(
  text: string,
  context: SuggestionQualityContext | null | undefined,
): boolean {
  const product = shortProductName(context);
  if (!product || product === 'esse produto') return true;
  const output = normalize(text);
  const normalizedProduct = normalize(product);
  if (output.includes(normalizedProduct)) return true;
  return significantWords(product).some((word) => output.includes(word));
}

function inferredTitlePartsInProductCardOutput(
  text: string,
  context: SuggestionQualityContext | null | undefined,
): string[] {
  if (currentBuyerTurnText(context)) return [];
  const lastBuyer = lastBuyerText(context);
  if (lastBuyer && !isNonTypedBuyerContent(lastBuyer)) return [];

  const output = normalize(text);
  const allowedProduct = normalize(shortProductName(context));
  const parts = [
    { label: 'pratinho', pattern: /\bpratinhos?\b|\bpratos?\b/ },
    { label: 'rodinha', pattern: /\brodinhas?\b/ },
    { label: 'pezinho', pattern: /\bpezinhos?\b/ },
    { label: 'haste', pattern: /\bhastes?\b/ },
    { label: 'gancho', pattern: /\bganchos?\b/ },
    { label: 'tampa', pattern: /\btampas?\b/ },
    { label: 'trava', pattern: /\btravas?\b/ },
  ];

  return parts
    .filter(({ pattern }) => pattern.test(output) && !pattern.test(allowedProduct))
    .map(({ label }) => label);
}

function buyerKnownColors(context: SuggestionQualityContext | null | undefined): string[] {
  const buyer = normalize(currentBuyerTurnText(context) || lastBuyerText(context));
  const variant = normalize(context?.order?.item?.variant);
  const haystack = [buyer, variant].filter(Boolean).join(' ');
  return COLOR_TERMS.filter((color) => haystack.includes(color));
}

function assistantDeniedColors(context: SuggestionQualityContext | null | undefined): string[] {
  const denied = new Set<string>();
  const assistantMessages = (context?.messages ?? []).filter((message) => message.role === 'assistant');
  for (const message of assistantMessages) {
    const text = normalize(message.content);
    if (!text) continue;
    for (const color of COLOR_TERMS) {
      const colorPattern = color.replace(/\s+/g, '\\s+');
      const beforeDenial = new RegExp(
        `\\b(?:no|na|em|cor|na cor)?\\s*${colorPattern}\\b.{0,90}\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b`,
      );
      const denialBefore = new RegExp(
        `\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b.{0,90}\\b${colorPattern}\\b`,
      );
      if (beforeDenial.test(text) || denialBefore.test(text)) denied.add(color);
    }
  }
  return [...denied];
}

function deniedColorsInText(text: string | null | undefined): string[] {
  const denied = new Set<string>();
  const normalized = normalize(text);
  if (!normalized) return [];
  for (const color of COLOR_TERMS) {
    const colorPattern = color.replace(/\s+/g, '\\s+');
    const beforeDenial = new RegExp(
      `\\b(?:no|na|em|cor|na cor)?\\s*${colorPattern}\\b.{0,90}\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b`,
    );
    const denialBefore = new RegExp(
      `\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b.{0,90}\\b${colorPattern}\\b`,
    );
    if (beforeDenial.test(normalized) || denialBefore.test(normalized)) denied.add(color);
  }
  return [...denied];
}

function draftDeniedColors(context: SuggestionQualityContext | null | undefined): string[] {
  return deniedColorsInText(customInstructionText(context));
}

function repeatedDeniedBuyerColor(context: SuggestionQualityContext | null | undefined): string | null {
  const buyerColors = buyerKnownColors(context);
  if (!buyerColors.length) return null;
  const deniedColors = [...new Set([...assistantDeniedColors(context), ...draftDeniedColors(context)])];
  return deniedColors.find((color) => buyerColors.includes(color)) ?? null;
}

function buyerKnownParts(context: SuggestionQualityContext | null | undefined): string[] {
  const buyer = normalize(currentBuyerTurnText(context) || lastBuyerText(context));
  return PART_TERMS.filter((part) => new RegExp(`\\b${part}\\b`).test(buyer));
}

function normalizePartTerm(part: string | null | undefined): string | null {
  if (!part) return null;
  if (part === 'ganchos') return 'gancho';
  if (part === 'hastes') return 'haste';
  if (part === 'pezinhos') return 'pezinho';
  if (part === 'pratinhos' || part === 'pratos') return 'pratinho';
  if (part === 'rodinhas') return 'rodinha';
  if (part === 'tampas') return 'tampa';
  if (part === 'travas') return 'trava';
  return part;
}

function buyerPrimaryPart(context: SuggestionQualityContext | null | undefined): string | null {
  return normalizePartTerm(buyerKnownParts(context)[0]);
}

function draftKnownParts(context: SuggestionQualityContext | null | undefined): string[] {
  const draft = normalize(customInstructionText(context));
  if (!draft) return [];
  return PART_TERMS.filter((part) => new RegExp(`\\b${part}\\b`).test(draft));
}

function draftPrimaryPart(context: SuggestionQualityContext | null | undefined): string | null {
  return normalizePartTerm(draftKnownParts(context)[0]);
}

function binaryFeatureSubject(context: SuggestionQualityContext | null | undefined): {
  confirm: string;
  deny: string;
  verify: string;
} {
  const buyer = normalize(currentBuyerTurnText(context) || lastBuyerText(context));
  if (/\bpratos?\b|\bpratinhos?\b/.test(buyer) && /\bvasos?\b/.test(buyer)) {
    return {
      confirm: 'o prato vai grudado/fixo no vaso',
      deny: 'o prato não é grudado no vaso; ele vai separado ou apenas encaixado',
      verify: 'o prato desse modelo é grudado no vaso ou vai separado',
    };
  }
  if (/\btampas?\b/.test(buyer)) {
    return {
      confirm: 'a tampa fica fixa/encaixada no produto',
      deny: 'a tampa não é fixa; ela vai separada para encaixar',
      verify: 'a tampa desse modelo é fixa ou separada',
    };
  }
  if (/\bhastes?\b|\bganchos?\b/.test(buyer)) {
    return {
      confirm: 'essa haste/gancho faz parte do conjunto',
      deny: 'essa haste/gancho não vai junto nesse conjunto',
      verify: 'a haste/gancho desse modelo acompanha o conjunto',
    };
  }
  const product = shortProductName(context);
  return {
    confirm: `essa característica aparece como parte de ${product}`,
    deny: `essa característica não aparece como parte de ${product}`,
    verify: `essa característica de ${product} está correta`,
  };
}

function draftKnownColors(context: SuggestionQualityContext | null | undefined): string[] {
  const draft = normalize(customInstructionText(context));
  if (!draft) return [];
  return COLOR_TERMS.filter((color) => new RegExp(`\\b${color}\\b`).test(draft));
}

function draftMentionsCoupon(context: SuggestionQualityContext | null | undefined): boolean {
  return /\bcupom\b/.test(normalize(customInstructionText(context)));
}

function draftCouponCodes(context: SuggestionQualityContext | null | undefined): string[] {
  const draft = customInstructionText(context);
  if (!draft || !/\b(cupom|c[oó]digo)\b/i.test(draft)) return [];
  const codes = new Set<string>();
  for (const match of draft.toUpperCase().matchAll(/\b[A-Z0-9]{5,16}\b/g)) {
    const code = match[0];
    if (/[A-Z]/.test(code) && /\d/.test(code)) codes.add(code);
  }
  return [...codes].slice(0, 3);
}

function draftMentionsFreight(context: SuggestionQualityContext | null | undefined): boolean {
  return /\bfrete\b/.test(normalize(customInstructionText(context)));
}

function draftConfirmsColorAvailability(
  context: SuggestionQualityContext | null | undefined,
): boolean {
  const draft = normalize(customInstructionText(context));
  if (!draft || !draftKnownColors(context).length) return false;
  if (draftDeniedColors(context).length) return false;
  return (
    /\b(?:temos|tem|disponivel|disponiveis|tenho|trabalhamos)\b.{0,80}\b(?:cor|cores|bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)\b/.test(
      draft,
    ) ||
    /\b(?:cor|cores|bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)\b.{0,80}\b(?:temos|tem|disponivel|disponiveis|tenho|trabalhamos)\b/.test(
      draft,
    )
  );
}

function knownQuantitiesFromText(text: string): string[] {
  const normalized = normalize(text);
  const quantities = new Set<string>();
  for (const match of normalized.matchAll(/\b(\d{1,3})\s*(?:unidades?|unid\.?|un\b|pe[cç]as?|p[cç]s?)?\b/g)) {
    const value = match[1];
    if (value && Number(value) > 0) quantities.add(value);
  }
  return [...quantities].slice(0, 3);
}

function buyerKnownQuantities(context: SuggestionQualityContext | null | undefined): string[] {
  return knownQuantitiesFromText(currentBuyerTurnText(context) || lastBuyerText(context));
}

function draftKnownQuantities(context: SuggestionQualityContext | null | undefined): string[] {
  return knownQuantitiesFromText(customInstructionText(context));
}

function buyerAskedSendToday(context: SuggestionQualityContext | null | undefined): boolean {
  const buyer = normalize(currentBuyerTurnText(context) || lastBuyerText(context));
  return (
    /\b(?:pode|consegue|conseguem|tem como|favor|por favor|quero|queria|preciso)\b.{0,80}\b(?:enviar|mandar|separar|postar)\b/.test(
      buyer,
    ) &&
    /\b(?:hoje|hj)\b/.test(buyer)
  );
}

function buyerAskedPreShipmentSend(context: SuggestionQualityContext | null | undefined): boolean {
  const buyer = normalize(currentBuyerTurnText(context) || lastBuyerText(context));
  if (!buyer) return false;
  const sendVerb = '(?:enviar|envie|enviem|envia|envio|enviado|mandar|mande|mandem|postar|poste|postem|postagem|despachar|despache|despachem|despacho|separar|separe|separem)';
  const urgency = '(?:hoje|hj|rapido|mais rapido|urgente|quanto antes|assim que possivel|o quanto antes)';
  return (
    new RegExp(`\\b(?:pode|consegue|conseguem|tem como|favor|por favor|preciso|queria|quero|gostaria)\\b.{0,120}\\b${sendVerb}\\b`).test(
      buyer,
    ) ||
    new RegExp(`\\b${sendVerb}\\b.{0,120}\\b${urgency}\\b`).test(buyer) ||
    new RegExp(`\\b${urgency}\\b.{0,120}\\b${sendVerb}\\b`).test(buyer) ||
    /\b(?:mandar|postar|despachar|enviar)\b.{0,80}\b(?:logo|cedo|rapido)\b/.test(
      buyer,
    )
  );
}

function buyerAskedAvailability(context: SuggestionQualityContext | null | undefined): boolean {
  const buyer = normalize(currentBuyerTurnText(context) || lastBuyerText(context));
  if (!buyer || buyer.length > 180 || buyerAskedPreShipmentSend(context)) return false;
  const asksAvailability =
    /\b(?:tem|t[eê]m|possui|possuem|vende|vendem|trabalha|trabalham|disponivel|disponiveis|estoque)\b/.test(
      buyer,
    );
  const asksSpecificColor = buyerKnownColors(context).length > 0;
  const asksSpecificPart = buyerPrimaryPart(context) !== null;
  return asksAvailability && (asksSpecificColor || asksSpecificPart);
}

function quantityMentionedInText(quantity: string, normalizedText: string): boolean {
  if (new RegExp(`\\b${quantity}\\b`).test(normalizedText)) return true;
  const words: Record<string, string[]> = {
    '1': ['uma', 'um'],
    '2': ['duas', 'dois'],
    '3': ['tres'],
    '4': ['quatro'],
    '5': ['cinco'],
    '6': ['seis'],
    '7': ['sete'],
    '8': ['oito'],
    '9': ['nove'],
    '10': ['dez'],
  };
  return (words[quantity] ?? []).some((word) => new RegExp(`\\b${word}\\b`).test(normalizedText));
}

function moneyAmountsFromText(value: string | null | undefined): string[] {
  const text = value ?? '';
  const matches = text.match(/(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}/gi) ?? [];
  const seen = new Set<string>();
  const amounts: string[] = [];
  for (const match of matches) {
    const amount = match.replace(/\s+/g, ' ').trim();
    const key = amount.replace(/\D/g, '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    amounts.push(/^R\$/i.test(amount) ? amount.replace(/^r\$/i, 'R$') : amount);
  }
  return amounts;
}

function draftMoneyAmounts(context: SuggestionQualityContext | null | undefined): string[] {
  return moneyAmountsFromText(customInstructionText(context));
}

function moneyAmountMentionedInText(amount: string, text: string): boolean {
  const target = amount.replace(/\D/g, '');
  if (!target) return false;
  return moneyAmountsFromText(text).some((candidate) => candidate.replace(/\D/g, '') === target);
}

function availabilitySubject(context: SuggestionQualityContext | null | undefined): string {
  const haystack = contextText(context);
  if (/\bhastes?\b/.test(haystack)) return 'haste';
  if (/\bganchos?\b/.test(haystack)) return 'gancho';
  if (/\brodinhas?\b/.test(haystack)) return 'rodinhas da fruteira';
  if (/\bp[eé]zinhos?\b|\bpezinhos?\b/.test(haystack)) return 'pezinhos da fruteira';
  if (/\bpratinhos?\b/.test(haystack)) return 'pratinhos';
  return shortProductName(context);
}

function forbiddenProductLeaks(
  text: string,
  context: SuggestionQualityContext | null | undefined,
): string[] {
  const output = normalize(text);
  const allowed = contextText(context);
  return PRODUCT_TERMS.filter((term) => output.includes(term) && !allowed.includes(term));
}

function uniqueNormalizedTexts(stances: ParsedSuggestionStance[]): string[] {
  return stances.map((stance) =>
    normalize(stance.text)
      .replace(/^(oi|ola|olá|bom dia|boa tarde|boa noite)\s+/i, '')
      .replace(/\b(entendi|claro|perfeito|sem problema|poxa)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function similarity(a: string, b: string): number {
  const aWords = new Set(a.split(' ').filter((word) => word.length > 3));
  const bWords = new Set(b.split(' ').filter((word) => word.length > 3));
  if (!aWords.size || !bWords.size) return 0;
  let overlap = 0;
  for (const word of aWords) if (bWords.has(word)) overlap += 1;
  return overlap / Math.max(aWords.size, bWords.size);
}

function hasAny(text: string, pattern: RegExp): boolean {
  return pattern.test(normalize(text));
}

function binaryStanceKind(stanceKey: string): 'confirm' | 'deny' | 'verify' | 'unknown' {
  const key = normalize(stanceKey);
  if (['positiva', 'sim', 'confirmar', 'confirm_feature', 'yes', 'k1', 'option_1'].includes(key)) {
    return 'confirm';
  }
  if (['negativa', 'nao', 'não', 'negar', 'deny', 'k2', 'option_2'].includes(key)) {
    return 'deny';
  }
  if (['alternativa', 'verificar', 'neutra', 'verify', 'k3', 'option_3'].includes(key)) {
    return 'verify';
  }
  return 'unknown';
}

function isPositivePurchaseFeedbackContext(
  context: SuggestionQualityContext | null | undefined,
): boolean {
  const buyer = normalize(currentBuyerTurnText(context) || lastBuyerText(context));
  if (!buyer || buyer.length > 180) return false;
  const praise =
    /\b(gostei|amei|adorei|muito bom|muito boa|otimo|otima|excelente|perfeito|perfeita|maravilhoso|maravilhosa)\b/.test(
      buyer,
    );
  const purchase = /\b(compra|pedido|produto|item|recebi|chegou)\b/.test(buyer);
  const complaint = /\b(nao|n|ruim|defeito|quebrad|faltou|faltando|demora|atras|devolu|reembolso|estorno|problema)\b/.test(
    buyer,
  );
  return praise && purchase && !complaint;
}

function pushIssue(
  issues: SuggestionQualityIssue[],
  code: string,
  message: string,
  severity: 'warn' | 'error' = 'error',
  stanceKey?: string,
) {
  issues.push({ code, message, severity, stanceKey });
}

function validateActionSpecificText(params: {
  text: string;
  stanceKey: string;
  plan: SuggestionPlanForQuality;
  context: SuggestionQualityContext | null | undefined;
  issues: SuggestionQualityIssue[];
}) {
  const { text, stanceKey, plan, context, issues } = params;
  const normalized = normalize(text);
  const shipmentDraft = draftConfirmsShipment(context);
  const deniedBuyerColor = repeatedDeniedBuyerColor(context);
  const buyerPart = buyerPrimaryPart(context);
  const draft = customInstructionText(context);
  const draftCodes = draftCouponCodes(context);
  const draftPart = draftPrimaryPart(context);
  const draftQuantities = draftKnownQuantities(context);
  const draftMoney = draftMoneyAmounts(context);

  for (const forbidden of plan.forbidden_topics ?? []) {
    if (forbidden && normalize(forbidden) && normalized.includes(normalize(forbidden))) {
      pushIssue(
        issues,
        'plan_forbidden_topic',
        `Resposta menciona assunto proibido pelo plano: ${forbidden}`,
        'error',
        stanceKey,
      );
    }
  }

  if (draft) {
    if (draftMentionsCoupon(context) && !hasAny(text, /\bcupom\b/)) {
      pushIssue(
        issues,
        'missing_draft_coupon',
        'Rascunho menciona cupom; a resposta precisa preservar cupom em vez de trocar para outro caminho.',
        'error',
        stanceKey,
      );
    }
    if (
      draftCodes.length &&
      !draftCodes.some((code) => normalized.includes(normalize(code)))
    ) {
      pushIssue(
        issues,
        'missing_draft_coupon_code',
        `Rascunho trouxe codigo de cupom (${draftCodes.join(', ')}); a resposta precisa preservar o codigo.`,
        'error',
        stanceKey,
      );
    }
    if (draftMentionsFreight(context) && !hasAny(text, /\bfrete\b/)) {
      pushIssue(
        issues,
        'missing_draft_freight',
        'Rascunho menciona frete; a resposta precisa preservar esse aviso.',
        'error',
        stanceKey,
      );
    }
    if (draftPart && !normalized.includes(draftPart)) {
      pushIssue(
        issues,
        'missing_draft_part',
        `Rascunho menciona a peca "${draftPart}"; a resposta precisa preservar essa peca.`,
        'error',
        stanceKey,
      );
    }
    if (
      draftQuantities.length &&
      !draftQuantities.some((quantity) => quantityMentionedInText(quantity, normalized))
    ) {
      pushIssue(
        issues,
        'missing_draft_quantity',
        `Rascunho menciona quantidade (${draftQuantities.join(', ')}); a resposta precisa preservar essa quantidade.`,
        'error',
        stanceKey,
      );
    }
    const missingMoney = draftMoney.filter((amount) => !moneyAmountMentionedInText(amount, text));
    if (missingMoney.length) {
      pushIssue(
        issues,
        'missing_draft_money',
        `Rascunho menciona valor (${missingMoney.join(', ')}); a resposta precisa preservar esse valor.`,
        'error',
        stanceKey,
      );
    }
  }

  const leaks = forbiddenProductLeaks(text, context);
  if (leaks.length) {
    pushIssue(
      issues,
      'stale_product_or_topic',
      `Resposta menciona item que nao aparece no contexto atual: ${leaks.join(', ')}`,
      'error',
      stanceKey,
    );
  }

  if (
    /\b(me confirma|confirma pra mim|pode confirmar|qual cor|cor certa)\b/i.test(normalized) &&
    buyerKnownColors(context).length
  ) {
    pushIssue(
      issues,
      'asks_known_color',
      'Resposta pede confirmacao de cor/variacao que ja aparece na conversa ou pedido.',
      'error',
      stanceKey,
    );
  }

  if (
    plan.action !== 'return_or_broken_transport' &&
    plan.action !== 'missing_item_refund_followup' &&
    hasAny(text, /\breembolso\b/)
  ) {
    pushIssue(
      issues,
      'refund_mentioned_outside_allowed_flow',
      'Resposta menciona reembolso sem necessidade. Use devolucao pelo app ou suporte da Shopee quando couber.',
      'error',
      stanceKey,
    );
  }

  if (draftMentionsOpenedReturn(context)) {
    if (
      !hasAny(
        text,
        /\b(?:ja abriu|abriu|aberta|aberto|pedido de devolucao|solicitacao de devolucao|devolucao pelo app|suporte da shopee)\b/,
      )
    ) {
      pushIssue(
        issues,
        'missing_open_return_reference',
        'Rascunho informa que o comprador ja abriu pedido/solicitacao de devolucao; a resposta precisa preservar esse fato.',
        'error',
        stanceKey,
      );
    }
    if (hasAny(text, /\b(?:vou|vamos|fico|sigo|seguirei)\b.{0,60}\b(?:acompanh|atent)/)) {
      pushIssue(
        issues,
        'opened_return_promises_seller_followup',
        'Quando a devolucao ja foi aberta pelo app da Shopee, nao prometa acompanhamento ativo pela loja; oriente acompanhar pelo app/suporte da Shopee.',
        'error',
        stanceKey,
      );
    }
    if (hasAny(text, /\b(foto|video|imagem|mostrar|manda|me envia|verificar|avaliar)\b/)) {
      pushIssue(
        issues,
        'opened_return_asks_evidence',
        'Se o rascunho diz que a devolucao ja foi aberta, nao peca foto/video nem volte para diagnostico.',
        'error',
        stanceKey,
      );
    }
  }

  if (draftConfirmsAvailability(context)) {
    if (
      !hasAny(
        text,
        /\b(?:incluimos|incluidas|incluido|chegaram|disponivel|disponiveis|temos|unidades?|estoque|fazer o pedido|finalizar o pedido|fechar o pedido|fique a vontade)\b/,
      )
    ) {
      pushIssue(
        issues,
        'missing_availability_draft',
        'Rascunho informa disponibilidade/novas unidades; a resposta precisa preservar isso e convidar o comprador a seguir com o pedido.',
        'error',
        stanceKey,
      );
    }
    if (
      hasAny(
        text,
        /\b(?:te aviso|aviso por aqui|avisar por aqui|se aparecer|qualquer atualizacao|atualizacao|acompanhar|fico de olho|deixar por dentro|quando tiver|quando chegar)\b/,
      )
    ) {
      pushIssue(
        issues,
        'availability_draft_left_pending',
        'Quando o vendedor informa que novas unidades ja chegaram/foram incluidas, nao trate como pendente nem prometa avisar atualizacao futura.',
        'error',
        stanceKey,
      );
    }
  }
  if (draftConfirmsColorAvailability(context)) {
    const draftColors = draftKnownColors(context);
    const buyerColors = buyerKnownColors(context).filter((color) => !draftColors.includes(color));
    if (draftColors.length && !draftColors.some((color) => normalized.includes(color))) {
      pushIssue(
        issues,
        'missing_draft_color',
        `Rascunho informou cor disponivel (${draftColors.join(', ')}); a resposta precisa preservar essa cor.`,
        'error',
        stanceKey,
      );
    }
    if (
      buyerColors.length &&
      buyerColors.some((color) => normalized.includes(color)) &&
      !draftColors.some((color) => normalized.includes(color))
    ) {
      pushIssue(
        issues,
        'buyer_color_overrode_draft',
        `Resposta seguiu cor do comprador (${buyerColors.join(', ')}) e ignorou a alternativa do vendedor (${draftColors.join(', ')}).`,
        'error',
        stanceKey,
      );
    }
  }
  if (deniedBuyerColor) {
    const colorPattern = new RegExp(`\\b${deniedBuyerColor}\\b`);
    if (
      !colorPattern.test(normalized) ||
      !hasAny(
        text,
        /\b(?:infelizmente|no momento|realmente|mesmo|nao temos|nao tem|sem estoque|indisponivel|nao esta disponivel)\b/,
      )
    ) {
      pushIssue(
        issues,
        'missing_denied_color_ack',
        `A loja ja informou que nao tem ${deniedBuyerColor}; a resposta precisa reconhecer essa negativa em vez de tratar como pedido novo.`,
        'error',
        stanceKey,
      );
    }
    if (
      hasAny(
        text,
        new RegExp(
          `\\b(?:vamos|vou|iremos|deixo|deixar|seguiremos|pode deixar)\\b.{0,70}\\b(?:separar|enviar|mandar|preparar|seguir|priorizar)\\b.{0,70}\\b${deniedBuyerColor}\\b|\\b${deniedBuyerColor}\\b.{0,70}\\b(?:vamos|vou|iremos|deixo|deixar|seguiremos)\\b.{0,70}\\b(?:separar|enviar|mandar|preparar|seguir|priorizar)\\b`,
        ),
      )
    ) {
      pushIssue(
        issues,
        'denied_color_promised',
        `Resposta prometeu separar/enviar ${deniedBuyerColor}, mas o historico ja negou essa cor.`,
        'error',
        stanceKey,
      );
    }
  }
  if (shipmentDraft) {
    if (!hasAny(text, /\b(ja foi enviado|ja enviado|ja enviamos|foi enviado|enviado hoje|enviamos hoje|fizemos o envio|envio foi feito|envio feito|pedido ja saiu|pedido saiu|despachad|postad)\b/)) {
      pushIssue(
        issues,
        'missing_sent_confirmation',
        'Rascunho dizia que ja foi enviado; a resposta precisa preservar envio concluido.',
        'error',
        stanceKey,
      );
    }
    if (
      hasAny(
        text,
        /\b(?:vamos|vou|iremos|deixo|deixar|seguiremos)\b.{0,60}\b(?:separar|priorizar|tentar|preparar|seguir com o envio|envio hoje)\b|\bcaso nao seja possivel separar\b/,
      )
    ) {
      pushIssue(
        issues,
        'sent_draft_changed_to_future',
        'Rascunho de envio concluido nao pode virar promessa futura de separar/priorizar/tentar enviar.',
        'error',
        stanceKey,
      );
    }
    if (
      hasAny(
        text,
        /\b(?:alterar|mudar|ajustar|trocar)\b.{0,40}\b(?:pedido|envio|cor|preferencia|preferência)\b|\b(?:preferencia|preferência)\b.{0,40}\b(?:registrad|anotad|considerad)\b|\b(?:2\s+pretas?|2\s+unidades?\s+na\s+cor\s+preta|na\s+cor\s+preta)\b/,
      )
    ) {
      pushIssue(
        issues,
        'sent_draft_kept_late_preference',
        'Quando o rascunho informa que ja foi enviado, nao retome preferencia nova do comprador nem fale em alterar/registrar pedido.',
        'error',
        stanceKey,
      );
    }
  }

  switch (plan.action) {
    case 'thanks_close':
    case 'acknowledgement_close': {
      if (
        !customInstructionText(context) &&
        hasAny(text, /\b(produto|fruteira|floreira|marmita|vaso|cupom|pedido|rastre|transportadora|shopee|devolucao|reembolso)\b/)
      ) {
        pushIssue(
          issues,
          'close_leaks_context',
          'Fechamento simples retomou produto, pedido ou logistica sem o comprador pedir.',
          'error',
          stanceKey,
        );
      }
      if (text.includes('?')) {
        pushIssue(
          issues,
          'close_opens_new_question',
          'Fechamento simples nao deve abrir nova pergunta.',
          'warn',
          stanceKey,
        );
      }
      break;
    }
    case 'delivered_positive_close': {
      if (
        hasAny(
          text,
          /\b(fruteira|floreira|vasos?|marmitas?|tenis|sapato|escorredor|porta escovas|porta talheres|rodinhas?|pezinhos?|pratinhos?|hastes?|ganchos?|kit)\b/,
        )
      ) {
        pushIssue(
          issues,
          'positive_close_mentions_product',
          'Fechamento positivo/elogio nao deve citar produto especifico; isso evita reaproveitar contexto antigo ou item errado.',
          'error',
          stanceKey,
        );
      }
      if (hasAny(text, /\b(rastre|transportadora|suporte da shopee|devolucao|reembolso)\b/)) {
        pushIssue(
          issues,
          'delivered_wrong_flow',
          'Comprador disse que chegou/foi entregue; nao trate como problema logistico.',
          'error',
          stanceKey,
        );
      }
      if (
        hasAny(
          text,
          /\b(se notar|se perceber|qualquer coisa no produto|problema no produto|defeito|avaria|quebrad)\b/,
        )
      ) {
        pushIssue(
          issues,
          'delivered_reopens_problem',
          'Comprador avisou que chegou; nao reabra hipotese de defeito/problema no produto.',
          'error',
          stanceKey,
        );
      }
      break;
    }
    case 'order_preference': {
      if (shipmentDraft || deniedBuyerColor) {
        break;
      }
      const draftColors = draftKnownColors(context);
      const colors = draftColors.length ? draftColors : buyerKnownColors(context);
      const quantities = buyerKnownQuantities(context);
      const askedSendToday = buyerAskedSendToday(context);
      const askedPreShipmentSend = buyerAskedPreShipmentSend(context);
      if (colors.length && !colors.some((color) => normalized.includes(color))) {
        pushIssue(
          issues,
          'missing_known_preference',
          `Resposta nao usa a preferencia ja informada: ${colors.join(', ')}`,
          'error',
          stanceKey,
        );
      }
      if (
        quantities.length &&
        !quantities.some((quantity) => quantityMentionedInText(quantity, normalized))
      ) {
        pushIssue(
          issues,
          'missing_known_quantity',
          `Resposta nao usa a quantidade ja informada: ${quantities.join(', ')}`,
          'error',
          stanceKey,
        );
      }
      if (
        askedSendToday &&
        !hasAny(text, /\b(hoje|hj|priorizar|priorizo|separar|separo|postagem|envio|enviar)\b/)
      ) {
        pushIssue(
          issues,
          'missing_requested_send_today',
          'Resposta precisa tratar o pedido de envio hoje sem transformar em duvida de produto.',
          'error',
          stanceKey,
        );
      }
      if (
        askedPreShipmentSend &&
        hasAny(text, /\b(transportadora|rastreio|rastreamento|suporte da shopee|chat da shopee|devolucao|reembolso|estorno)\b/)
      ) {
        pushIssue(
          issues,
          'pre_ship_request_sent_to_logistics',
          'Pedido para enviar/separar antes do despacho nao deve virar rastreio, transportadora, suporte Shopee ou devolucao.',
          'error',
          stanceKey,
        );
      }
      const hasCommitment = shipmentDraft
        ? hasAny(text, /\b(ja foi enviado|ja enviado|ja enviamos|foi enviado|enviado hoje|enviamos hoje|fizemos o envio|envio foi feito|envio feito|pedido ja saiu|pedido saiu|despachad|postad)\b/)
        : hasAny(
            text,
            /\b(vamos|vou|iremos|deixo|deixar|seguiremos|posso)\b.{0,48}\b(enviar|mandar|separar|seguir|priorizar|preparar)\b|\b(enviar|mandar|separar|priorizar|preparar)\b.{0,32}\b(cor|variacao)\b/,
          );
      if ((colors.length || quantities.length || askedSendToday || askedPreShipmentSend) && !hasCommitment) {
        pushIssue(
          issues,
          'weak_order_preference_commitment',
          'Preferencia de cor/quantidade/envio precisa confirmar acao concreta: enviar/separar/seguir o que foi pedido.',
          'error',
          stanceKey,
        );
      }
      if (colors.length && hasAny(text, /\b(considerar|observad[oa]|anotar|registrar)\b/) && !hasCommitment) {
        pushIssue(
          issues,
          'order_preference_only_observed',
          'Nao basta dizer que vai considerar/anotar; confirme que vai separar/enviar na cor pedida ou avisar antes.',
          'error',
          stanceKey,
        );
      }
      if (hasAny(text, /\b(aleatoria|aleatorio|sortida|sortido)\b/)) {
        pushIssue(
          issues,
          'random_variant_mentioned',
          'Resposta nao deve sugerir envio aleatorio quando comprador pediu cor especifica.',
          'error',
          stanceKey,
        );
      }
      break;
    }
    case 'product_question': {
      if (buyerAskedAvailability(context)) {
        const colors = buyerKnownColors(context);
        const part = buyerPrimaryPart(context);
        const hasSpecificReference =
          colors.some((color) => normalized.includes(color)) ||
          Boolean(part && normalized.includes(part));
        if (!hasSpecificReference) {
          pushIssue(
            issues,
            'availability_missing_requested_subject',
            'Pergunta de disponibilidade precisa mencionar a cor ou peca que o comprador perguntou.',
            'error',
            stanceKey,
          );
        }
        if (hasAny(text, /\b(qual duvida|qual ponto|me fala mais|me conta melhor|sobre esse produto)\b/)) {
          pushIssue(
            issues,
            'availability_asked_generic_question',
            'Comprador ja perguntou disponibilidade de cor/peca; nao responda com pergunta generica.',
            'error',
            stanceKey,
          );
        }
        const hasVisibleAvailability =
          draftConfirmsColorAvailability(context) ||
          draftConfirmsAvailability(context) ||
          colors.some((color) => normalize(context?.order?.item?.variant).includes(color));
        if (
          !hasVisibleAvailability &&
          hasAny(text, /\b(?:temos|tem|disponivel|disponiveis|em estoque)\b/) &&
          !hasAny(text, /\b(?:vou verificar|vou conferir|preciso verificar|confirmar certinho|ver certinho|checar)\b/)
        ) {
          pushIssue(
            issues,
            'availability_asserts_unverified_stock',
            'Sem estoque/variante visivel, a resposta deve verificar disponibilidade em vez de afirmar que tem.',
            'error',
            stanceKey,
          );
        }
      }
      break;
    }
    case 'binary_product_feature_question': {
      const kind = binaryStanceKind(stanceKey);
      if (
        kind === 'confirm' &&
        !hasAny(text, /\b(sim|isso mesmo|correto|confere|vai grudado|e grudado|é grudado|fica fixo|fica junto|acompanha|faz parte)\b/)
      ) {
        pushIssue(
          issues,
          'binary_missing_affirmative',
          'Pergunta binaria precisa ter uma opcao que responda como SIM/confirmacao.',
          'error',
          stanceKey,
        );
      }
      if (
        kind === 'confirm' &&
        hasAny(text, /\b(vou verificar|vamos verificar|vou confirmar|vou checar|equipe)\b/)
      ) {
        pushIssue(
          issues,
          'binary_confirm_is_neutral',
          'A opcao afirmativa nao deve virar resposta neutra de verificacao.',
          'error',
          stanceKey,
        );
      }
      if (kind === 'deny' && !hasAny(text, /\b(nao|infelizmente nao|nao e|nao sao|nao vai|nao vem)\b/)) {
        pushIssue(
          issues,
          'binary_missing_negative',
          'Pergunta binaria precisa ter uma opcao que responda como NAO/negacao.',
          'error',
          stanceKey,
        );
      }
      if (
        kind === 'verify' &&
        !hasAny(text, /\b(verificar|confirmar|checar|conferir)\b/) &&
        !hasAny(text, /\b(equipe|anuncio|anúncio|internamente|fornecedor)\b/)
      ) {
        pushIssue(
          issues,
          'binary_missing_verify_option',
          'Pergunta binaria precisa ter uma opcao neutra dizendo que vai verificar antes de afirmar.',
          'error',
          stanceKey,
        );
      }
      if (hasAny(text, /\b(foto|video|imagem|manda|me envia)\b/)) {
        pushIssue(
          issues,
          'binary_asks_unneeded_evidence',
          'Pergunta binaria clara nao deve pedir foto/video; ofereca sim, nao ou verificacao pela equipe.',
          'error',
          stanceKey,
        );
      }
      break;
    }
    case 'product_usage': {
      if (buyerPart) {
        if (!normalized.includes(buyerPart)) {
          pushIssue(
            issues,
            'missing_named_part_reference',
            `Comprador ja mencionou a peça "${buyerPart}"; a resposta precisa usar esse fato.`,
            'error',
            stanceKey,
          );
        }
        if (
          hasAny(
            text,
            /\b(?:me confirma|confirma pra mim|pode confirmar|so confirma|só confirma|qual parte|qual peca|qual peça|qual delas|qual item)\b/,
          )
        ) {
          pushIssue(
            issues,
            'named_part_asked_again',
            'Comprador ja mencionou a peça; nao peça confirmacao generica da peça/parte novamente.',
            'error',
            stanceKey,
          );
        }
      }
      break;
    }
    case 'logistics_support': {
      if (buyerAskedPreShipmentSend(context)) {
        pushIssue(
          issues,
          'pre_ship_request_wrong_logistics_flow',
          'Comprador pediu envio/separacao antes do despacho; isso deve ser order_preference, nao logistica/transportadora.',
          'error',
          stanceKey,
        );
      }
      if (hasAny(text, /\b(solicitar devolucao|abrir devolucao|pedir devolucao|reembolso)\b/)) {
        pushIssue(
          issues,
          'delivery_sent_to_return_flow',
          'Atraso/nao recebido deve ir para rastreio/suporte Shopee, nao para devolucao.',
          'error',
          stanceKey,
        );
      }
      if (!hasAny(text, /\b(nao tem contato direto|sem contato direto|nao conseguimos falar direto|transportadora)\b/)) {
        pushIssue(
          issues,
          'missing_no_carrier_contact',
          'Resposta de logistica deve explicar que a loja nao tem contato direto com a transportadora.',
          'error',
          stanceKey,
        );
      }
      if (!hasAny(text, /\b(meus pedidos|rastrear|rastreamento|rastreio|ver detalhes)\b/)) {
        pushIssue(
          issues,
          'missing_tracking_step',
          'Resposta de logistica deve orientar acompanhar/rastrear pelo app da Shopee.',
          'error',
          stanceKey,
        );
      }
      if (!hasAny(text, /\b(suporte da shopee|chat da shopee|botao|botao abaixo)\b/)) {
        pushIssue(
          issues,
          'missing_shopee_support_button',
          'Resposta de logistica deve dizer que enviara o botao/contato do suporte da Shopee.',
          'error',
          stanceKey,
        );
      }
      break;
    }
    case 'return_or_broken_transport': {
      if (hasAny(text, /\breembolso\b/)) {
        pushIssue(
          issues,
          'refund_mentioned_in_return_flow',
          'Para avaria/devolucao, nao mencione reembolso; oriente devolucao pelo app ou suporte da Shopee.',
          'error',
          stanceKey,
        );
      }
      if (
        !hasAny(
          text,
          /\b(devolucao pelo app|devolucao\b.{0,40}\bapp|solicitacao de devolucao|pedido de devolucao|solicitar devolucao|meus pedidos|suporte da shopee)\b/,
        )
      ) {
        pushIssue(
          issues,
          'missing_return_app_step',
          'Avaria/devolucao deve mencionar pedido de devolucao pelo app ou suporte da Shopee.',
          'error',
          stanceKey,
        );
      }
      break;
    }
    case 'missing_item_refund_followup': {
      if (hasAny(text, /\b(avaria|avariado|avariada|transporte|transportadora|quebrad[oa])\b/)) {
        pushIssue(
          issues,
          'missing_item_refund_misclassified_as_transport',
          'Item faltante com reembolso em andamento nao deve ser tratado como avaria/transporte/produto quebrado.',
          'error',
          stanceKey,
        );
      }
      if (hasAny(text, /\b(foto|video|imagem|mostrar|manda|me envia|verificar o que chegou)\b/)) {
        pushIssue(
          issues,
          'missing_item_refund_asks_media_again',
          'Comprador ja enviou midia/contexto de item faltante; nao peça foto ou video novamente.',
          'error',
          stanceKey,
        );
      }
      if (!hasAny(text, /\b(sinto muito|pedimos desculpas|desculpa|desculpe)\b/)) {
        pushIssue(
          issues,
          'missing_item_refund_without_apology',
          'Item faltante e erro da loja deve começar ou conter pedido de desculpas humano.',
          'error',
          stanceKey,
        );
      }
      if (!hasAny(text, /\b(suporte|atendimento|botao|botão|link|chat da shopee)\b/)) {
        pushIssue(
          issues,
          'missing_item_refund_without_shopee_next_step',
          'Quando o app nao permite valor parcial do kit, oriente suporte/atendimento da Shopee pelo botao ou link enviado.',
          'error',
          stanceKey,
        );
      }
      if (hasAny(text, /\b(consegue|pode)\b.{0,50}\bsolicitar\b.{0,80}\breembolso\b/)) {
        pushIssue(
          issues,
          'missing_item_refund_reasks_blocked_refund',
          'Comprador ja disse que nao consegue selecionar o valor parcial; nao pergunte de novo se consegue solicitar reembolso.',
          'error',
          stanceKey,
        );
      }
      break;
    }
    case 'complaint_store_solution': {
      if (
        !contextMentionsFormalReturn(context) &&
        hasAny(text, /\b(solicitar devolucao|abrir devolucao|pedido de devolucao|reembolso|estorno)\b/)
      ) {
        pushIssue(
          issues,
          'complaint_sent_to_return_too_early',
          'Reclamacao de uso/defeito sem pedido formal deve tentar solucao pela loja antes de empurrar devolucao.',
          'error',
          stanceKey,
        );
      }
      if (
        !contextMentionsFormalReturn(context) &&
        !hasAny(text, /\b(foto|video|vídeo|imagem|mostrar|verificar|avaliar|orientar)\b/)
      ) {
        pushIssue(
          issues,
          'complaint_missing_evidence_step',
          'Reclamacao de defeito deve pedir evidencia curta ou dizer que vai verificar para orientar a solucao.',
          'warn',
          stanceKey,
        );
      }
      break;
    }
    case 'product_card_only': {
      if (/^(claro|perfeito|entendi|certo|sem problema)\b/i.test(normalized)) {
        pushIssue(
          issues,
          'product_card_wrong_opener',
          'Produto sem pergunta nao deve comecar concordando com algo que o comprador nao pediu.',
          'error',
          stanceKey,
        );
      }
      if (!mentionsShortProductName(text, context)) {
        pushIssue(
          issues,
          'product_card_missing_product_reference',
          'Produto sem pergunta deve citar o nome curto do produto em vez de responder apenas "esse produto" ou "item".',
          'error',
          stanceKey,
        );
      }
      const inferredParts = inferredTitlePartsInProductCardOutput(text, context);
      if (inferredParts.length) {
        pushIssue(
          issues,
          'product_card_inferred_title_part',
          `Produto/pedido sem pergunta escrita nao deve tratar "${inferredParts.join(', ')}" do titulo como duvida do comprador.`,
          'error',
          stanceKey,
        );
      }
      if (hasAny(text, /\b(disponivel|estoque|catalogo|boa saida|temos esse produto|confirmo que temos)\b/)) {
        pushIssue(
          issues,
          'product_card_invents_availability',
          'Produto sem pergunta nao deve confirmar estoque/disponibilidade/catalogo.',
          'error',
          stanceKey,
        );
      }
      if (
        hasAny(
          text,
          /\b(chamou atencao|qual ponto|por onde quer comecar|sem complicar|forma bem direta|fico por aqui pra te ajudar|olhando)\b/,
        )
      ) {
        pushIssue(
          issues,
          'product_card_awkward_phrase',
          'Produto sem pergunta deve soar como chat humano simples, sem frases artificiais ou de roteiro.',
          'error',
          stanceKey,
        );
      }
      break;
    }
    default:
      break;
  }
}

export function validateSuggestionPayload(params: {
  raw: string;
  plan: SuggestionPlanForQuality;
  context?: SuggestionQualityContext | null;
  requestedStanceKeys?: string[];
}): SuggestionValidationResult {
  const issues: SuggestionQualityIssue[] = [];
  let stances: ParsedSuggestionStance[] = [];
  try {
    stances = parseSuggestionPayload(params.raw);
  } catch {
    pushIssue(issues, 'invalid_json', 'Resposta final nao e JSON valido.');
  }

  if (!stances.length) {
    pushIssue(issues, 'missing_stances', 'Resposta final nao trouxe stances utilizaveis.');
  }

  const requested = new Set((params.requestedStanceKeys ?? []).filter(Boolean));
  if (requested.size) {
    const actual = new Set(stances.map((stance) => stance.key));
    for (const key of requested) {
      if (!actual.has(key)) {
        pushIssue(issues, 'missing_requested_stance', `Resposta nao trouxe a stance esperada "${key}".`);
      }
    }
  }

  for (const stance of stances) {
    validateActionSpecificText({
      text: stance.text,
      stanceKey: stance.key,
      plan: params.plan,
      context: params.context,
      issues,
    });
  }

  const normalizedTexts = uniqueNormalizedTexts(stances);
  for (let i = 0; i < normalizedTexts.length; i += 1) {
    for (let j = i + 1; j < normalizedTexts.length; j += 1) {
      if (
        normalizedTexts[i] &&
        normalizedTexts[j] &&
        (normalizedTexts[i] === normalizedTexts[j] ||
          similarity(normalizedTexts[i], normalizedTexts[j]) >= 0.86)
      ) {
        pushIssue(
          issues,
          'low_diversity',
          'As sugestoes estao muito parecidas entre si.',
          'error',
        );
      }
    }
  }

  return {
    ok: issues.every((issue) => issue.severity !== 'error'),
    issues,
    stances,
  };
}

export function hasSevereSuggestionIssues(result: SuggestionValidationResult): boolean {
  return result.issues.some((issue) => issue.severity === 'error');
}

export function extractRequestedStanceKeys(messages: Array<{ content: string }>): string[] {
  const joined = messages.map((message) => message.content).join('\n');
  const keys = new Set<string>();
  for (const match of joined.matchAll(/key:\s*"([^"]+)"/g)) {
    if (match[1]) keys.add(match[1]);
  }
  return [...keys].slice(0, 3);
}

export function buildSuggestionRepairPrompt(params: {
  plan: SuggestionPlanForQuality;
  validation: SuggestionValidationResult;
  requestedStanceKeys: string[];
}): string {
  const issues = params.validation.issues
    .map((issue, index) => `${index + 1}. ${issue.code}${issue.stanceKey ? ` (${issue.stanceKey})` : ''}: ${issue.message}`)
    .join('\n');
  return [
    'A resposta anterior falhou na validacao automatica de qualidade.',
    'Reescreva as 3 sugestoes em JSON valido, preservando exatamente as mesmas keys solicitadas.',
    params.requestedStanceKeys.length ? `Keys obrigatorias: ${params.requestedStanceKeys.join(', ')}` : '',
    `Acao correta do plano: ${params.plan.action}`,
    `Sentido da ultima mensagem: ${params.plan.last_buyer_meaning}`,
    params.plan.facts_to_use.length ? `Fatos que devem guiar a resposta: ${params.plan.facts_to_use.join(' | ')}` : '',
    params.plan.forbidden_topics.length ? `Assuntos proibidos: ${params.plan.forbidden_topics.join(' | ')}` : '',
    `Proximo passo seguro: ${params.plan.safe_next_step}`,
    'Problemas encontrados:',
    issues,
    'Corrija de forma natural e humana, sem criar assunto novo.',
    'Responda apenas: {"stances":[{"key":"...","text":"..."},{"key":"...","text":"..."},{"key":"...","text":"..."}]}',
  ]
    .filter(Boolean)
    .join('\n');
}

function ensureThreeKeys(keys: string[]): string[] {
  return [keys[0] ?? 'option_1', keys[1] ?? 'option_2', keys[2] ?? 'option_3'];
}

function payloadFromTexts(keys: string[], texts: string[]): string {
  const finalKeys = ensureThreeKeys(keys);
  return JSON.stringify({
    stances: finalKeys.map((key, index) => ({
      key,
      text: texts[index] ?? texts[0] ?? '',
    })),
  });
}

export function buildDeterministicSuggestionPayload(params: {
  plan: SuggestionPlanForQuality;
  context?: SuggestionQualityContext | null;
  requestedStanceKeys: string[];
}): string {
  const product = shortProductName(params.context);
  const availableSubject = availabilitySubject(params.context);
  const draftColors = draftKnownColors(params.context);
  const buyerColors = buyerKnownColors(params.context);
  const colors = draftColors.length ? draftColors : buyerColors;
  const color = colors[0];
  const draftQuantities = draftKnownQuantities(params.context);
  const quantities = draftQuantities.length ? draftQuantities : buyerKnownQuantities(params.context);
  const quantity = quantities[0];
  const draftMoney = draftMoneyAmounts(params.context)[0];
  const askedSendToday =
    buyerAskedSendToday(params.context) || buyerAskedPreShipmentSend(params.context);
  const preferenceParts = [
    quantity ? `${quantity} ${Number(quantity) === 1 ? 'unidade' : 'unidades'}` : '',
    color ? `na cor ${color}` : '',
  ].filter(Boolean);
  const preference = preferenceParts.length
    ? preferenceParts.join(' ')
    : 'do jeito que voce pediu';
  const openedReturn = draftMentionsOpenedReturn(params.context);
  const shipmentDraft = draftConfirmsShipment(params.context);
  const shipmentDraftToday = draftShipmentMentionsToday(params.context);
  const colorAvailabilityDraft = draftConfirmsColorAvailability(params.context);
  const deniedBuyerColor = repeatedDeniedBuyerColor(params.context);
  const buyerPart = buyerPrimaryPart(params.context);
  const draftPart = draftPrimaryPart(params.context);
  const couponCodes = draftCouponCodes(params.context);
  const couponCode = couponCodes[0];
  const couponSubject = draftPart
    ? `${quantity ? `${quantity} ` : ''}${draftPart}${quantity && Number(quantity) > 1 ? 's' : ''}`
    : 'a peca';
  const positiveFeedback = isPositivePurchaseFeedbackContext(params.context);
  const binaryFeature = binaryFeatureSubject(params.context);
  const affectedItem = product === 'esse produto' ? 'o produto' : product;
  const affectedIssue = buyerPart
    ? `com ${buyerPart}`
    : affectedItem === 'o produto'
      ? 'com o produto'
      : `com ${affectedItem}`;

  if (draftMentionsCoupon(params.context) || couponCode) {
    const codeClause = couponCode ? ` O codigo e ${couponCode}.` : '';
    const freightClause = draftMentionsFreight(params.context)
      ? ' Pode haver frete cobrado pela Shopee no pedido.'
      : '';
    return payloadFromTexts(params.requestedStanceKeys, [
      `Perfeito! O cupom para resgatar ${couponSubject} ja esta pronto.${codeClause}${freightClause} Se precisar de algo mais, estamos a disposicao.`,
      `Deixei o cupom de ${couponSubject} pronto para voce usar.${codeClause}${freightClause} Qualquer duvida, pode chamar por aqui.`,
      `Prontinho, o cupom para ${couponSubject} esta liberado.${codeClause}${freightClause} Se precisar de ajuda, estou por aqui.`,
    ]);
  }

  if (colorAvailabilityDraft && color) {
    const requestedColor = buyerColors.find((buyerColor) => buyerColor !== color);
    const requestedClause = requestedColor
      ? `No ${requestedColor}, no momento não temos, mas temos na cor ${color}.`
      : `Temos na cor ${color}.`;
    return payloadFromTexts(params.requestedStanceKeys, [
      `Oi! ${requestedClause} Se quiser, posso seguir com essa opção para você.`,
      `${requestedClause} Se essa cor servir, posso seguir com ela para você.`,
      `Temos a opção ${color} disponível por aqui. Se você quiser, posso seguir com essa cor.`,
    ]);
  }

  if (deniedBuyerColor) {
    return payloadFromTexts(params.requestedStanceKeys, [
      `Infelizmente ${deniedBuyerColor} nao temos mesmo no momento. Se precisar de ajuda com outra opcao, estou a disposicao.`,
      `No ${deniedBuyerColor}, realmente nao temos agora. Se outra cor servir ou se precisar de outra ajuda, posso te atender por aqui.`,
      `Entendo. ${deniedBuyerColor} infelizmente nao temos no momento; qualquer coisa, sigo a disposicao para ajudar.`,
    ]);
  }

  if (shipmentDraft) {
    const sentOpening = shipmentDraftToday
      ? 'Ja foi enviado hoje'
      : 'O pedido ja foi enviado';
    return payloadFromTexts(params.requestedStanceKeys, [
      `Oi! ${sentOpening}. Agora ele segue pelo fluxo de entrega da Shopee. Se precisar de algo mais, pode me chamar.`,
      `${sentOpening}, tá? A partir daqui, é só acompanhar a entrega pelo app da Shopee.`,
      `Confirmando por aqui: ${sentOpening.toLowerCase()}. Qualquer coisa, sigo à disposição.`,
    ]);
  }

  if (draftConfirmsAvailability(params.context)) {
    return payloadFromTexts(params.requestedStanceKeys, [
      `Oi! Acabamos de incluir novas unidades de ${availableSubject}. Fique a vontade para fazer seu pedido.`,
      `Ja temos novas unidades de ${availableSubject} disponiveis. Pode finalizar o pedido quando quiser; se precisar de algo mais, estou a disposicao.`,
      `As novas unidades de ${availableSubject} ja foram incluidas. Se quiser, pode seguir com o pedido por aqui.`,
    ]);
  }

  switch (params.plan.action) {
    case 'thanks_close':
      return payloadFromTexts(params.requestedStanceKeys, [
        'Imagina! Fico feliz que deu certo. Se precisar de algo mais, estamos a disposicao.',
        'De nada! Qualquer coisa que precisar, pode chamar por aqui.',
        'Magina! Seguimos a disposicao para ajudar no que precisar.',
      ]);
    case 'acknowledgement_close':
      return payloadFromTexts(params.requestedStanceKeys, [
        'Perfeito. Se precisar de mais alguma coisa, estamos a disposicao.',
        'Combinado! Qualquer coisa, pode chamar por aqui.',
        'Certo, seguimos a disposicao para ajudar no que precisar.',
      ]);
    case 'delivered_positive_close':
      return positiveFeedback
        ? payloadFromTexts(params.requestedStanceKeys, [
            'Que bom saber disso! Fico muito feliz que tenha gostado. Se precisar de algo mais, estou por aqui.',
            'Fico feliz demais em saber que gostou da compra. Obrigado por contar pra gente!',
            'Que ótimo receber esse retorno! Qualquer coisa que precisar depois, pode chamar por aqui.',
          ])
        : payloadFromTexts(params.requestedStanceKeys, [
            'Que bom que chegou! Fico feliz que deu tudo certo. Se precisar de mais alguma coisa, estamos a disposicao.',
            'Perfeito, que bom saber que recebeu certinho. Qualquer coisa, pode chamar por aqui.',
            'Otima noticia! Fico feliz que tenha dado certo. Seguimos a disposicao.',
          ]);
    case 'order_preference':
      return payloadFromTexts(params.requestedStanceKeys, [
        askedSendToday
          ? `Combinado, vamos separar ${preference} e priorizar o envio hoje. Se houver qualquer impedimento antes do envio, te aviso por aqui.`
          : `Combinado, vamos separar ${preference} para o seu pedido. Se houver qualquer impedimento antes do envio, te aviso por aqui.`,
        askedSendToday
          ? `Vou deixar ${preference} preparado para seguir com o envio hoje. Se não der para separar assim, eu aviso antes.`
          : `Vou seguir com ${preference} no pedido. Se não for possível separar assim, eu aviso antes.`,
        askedSendToday
          ? `Pode deixar, vamos priorizar ${preference} no envio de hoje. Se tiver qualquer problema com essa opção, te aviso.`
          : `Pode deixar, vamos preparar ${preference}. Se tiver qualquer problema com essa opção, te aviso.`,
      ]);
    case 'binary_product_feature_question':
      return payloadFromTexts(params.requestedStanceKeys, [
        `Sim, ${binaryFeature.confirm}. Se quiser, te ajudo com mais algum detalhe desse modelo.`,
        `Não, ${binaryFeature.deny}. Assim você já consegue escolher com mais segurança.`,
        `Para te passar com certeza, vou verificar com a equipe se ${binaryFeature.verify} e te confirmo certinho.`,
      ]);
    case 'product_question':
      if (buyerAskedAvailability(params.context)) {
        const subject = color || buyerPart || product;
        return payloadFromTexts(params.requestedStanceKeys, [
          `Oi! Vou verificar se temos ${subject} para te passar certinho.`,
          `Vou conferir a disponibilidade de ${subject} e te confirmo por aqui.`,
          `Deixa eu checar ${subject} antes de te afirmar, pra não te passar informação errada.`,
        ]);
      }
      return payloadFromTexts(params.requestedStanceKeys, [
        `Oi! Vou verificar ${product} para te orientar certinho.`,
        `Certo, vou conferir essa informação de ${product} antes de te passar.`,
        `Me deixa checar esse detalhe de ${product} para responder com segurança.`,
      ]);
    case 'logistics_support':
      return payloadFromTexts(params.requestedStanceKeys, [
        'Poxa, sinto muito por essa situacao. A entrega e as atualizacoes ficam com a logistica da Shopee, e a loja nao tem contato direto com a transportadora. Voce pode acompanhar em Meus Pedidos > Ver detalhes/Rastrear entrega, e vou enviar abaixo o botao do suporte da Shopee para verificarem com voce.',
        'Entendo sua preocupacao. Como a transportadora e o rastreio sao gerenciados pela Shopee, a loja nao consegue falar direto com a transportadora. Acompanhe pelo app em Meus Pedidos > Ver detalhes/Rastrear entrega; tambem vou te mandar o botao para falar com o suporte da Shopee.',
        'Sinto muito pela demora. Nesse caso, o melhor caminho e acompanhar o rastreio pelo app da Shopee e falar com o suporte deles, porque a loja nao tem contato direto com a transportadora. Vou enviar o botao abaixo para facilitar.',
      ]);
    case 'missing_item_refund_followup':
      return payloadFromTexts(params.requestedStanceKeys, [
        `Sinto muito pelo transtorno. Como faltou item do kit e o app não permite ajustar ${draftMoney ? `o valor de ${draftMoney}` : 'esse valor parcial'}, o melhor caminho é seguir pela solicitação já aberta na Shopee e falar com o suporte pelo botão que enviamos, explicando que é sobre o item faltante.`,
        `Entendo, sinto muito por isso. Como era um kit, pode ser que a Shopee não libere selecionar exatamente ${draftMoney ? `o valor de ${draftMoney}` : 'o valor parcial'}. Nesse caso, siga pelo atendimento da Shopee pelo botão enviado e informe que a solicitação é por item faltante no pedido.`,
        `Poxa, sinto muito pelo item faltante. Se o app não deixa selecionar ${draftMoney ? `o valor de ${draftMoney}` : 'o valor parcial do kit'}, fale com o suporte da Shopee pelo botão que mandamos para eles ajustarem a solicitação pelo fluxo correto.`,
      ]);
    case 'return_or_broken_transport':
      if (openedReturn) {
        return payloadFromTexts(params.requestedStanceKeys, [
          `Poxa, sinto muito pelo ocorrido ${affectedIssue}. Vi que voce ja abriu a solicitacao de devolucao pelo app da Shopee; agora e importante acompanhar por la. Tambem vou enviar abaixo o botao do suporte da Shopee para facilitar.`,
          'Sinto muito mesmo pelo transtorno. Como a solicitacao de devolucao ja foi aberta pelo app da Shopee, o acompanhamento fica por esse fluxo. Se precisar falar direto com o suporte, vou deixar o botao abaixo.',
          `Entendi, sinto muito pelo problema ${affectedIssue}. Vi que voce ja abriu o pedido de devolucao pelo app da Shopee; acompanhe por la e use o botao do suporte da Shopee abaixo se precisar.`,
        ]);
      }
      return payloadFromTexts(params.requestedStanceKeys, [
        'Poxa, sinto muito que tenha chegado assim. Esse tipo de avaria costuma acontecer no transporte. Voce pode abrir o pedido de devolucao pelo app da Shopee em Meus Pedidos, ou falar com o suporte da Shopee; vou enviar o botao abaixo para facilitar.',
        'Sinto muito pelo transtorno. Como chegou avariado, o caminho correto e solicitar a devolucao pelo app da Shopee ou falar direto com o suporte deles. Vou te mandar o botao abaixo para seguir por la.',
        'Entendo a chateacao, sinto muito mesmo. Para esse tipo de avaria no transporte, a Shopee centraliza o atendimento pelo app. Voce pode solicitar a devolucao em Meus Pedidos, e eu envio abaixo o botao do suporte da Shopee.',
      ]);
    case 'product_card_only':
      return params.context?.order
        ? payloadFromTexts(params.requestedStanceKeys, [
            `Oi! Vi seu pedido ${productDeReference(product)}. Me fala o que você precisa confirmar que eu verifico certinho por aqui.`,
            `Sobre esse pedido ${productDeReference(product)}, você quer confirmar envio, item ou algum detalhe? Pode me mandar sua dúvida.`,
            `Pode mandar sua dúvida sobre o pedido ${productDeReference(product)}. Eu vejo com calma e te respondo certinho.`,
          ])
        : payloadFromTexts(params.requestedStanceKeys, [
            `Oi! Vi que você abriu ${product}. Me fala sua dúvida que eu te ajudo.`,
            `Sobre ${product}, você quer confirmar medida, material ou algum detalhe? Me fala que eu vejo certinho pra você.`,
            `Pode mandar sua dúvida sobre ${product}. Eu te ajudo por aqui.`,
          ]);
    case 'payment_followup':
      return payloadFromTexts(params.requestedStanceKeys, [
        'Oi! Vi sua mensagem. Assim que o pagamento compensar na Shopee, o pedido segue o fluxo normal por la.',
        'Entendi. A confirmacao do pagamento aparece direto pelo sistema da Shopee; quando aprovar, o pedido atualiza automaticamente.',
        'Certo, vou acompanhar por aqui. A Shopee confirma o pagamento no proprio pedido assim que ele for aprovado.',
      ]);
    case 'complaint_store_solution':
      return payloadFromTexts(params.requestedStanceKeys, [
        `Poxa, sinto muito pelo problema com ${product}. Voce pode me enviar uma foto ou video curto mostrando o que aconteceu? Assim eu verifico e te oriento pelo melhor caminho.`,
        `Entendi, sinto muito pelo transtorno. Me manda uma imagem ou video rapido do defeito para eu avaliar certinho e te passar a solucao mais adequada.`,
        `Vamos resolver com cuidado. Se puder, envie uma foto ou video do problema com ${product}; com isso eu consigo verificar e orientar o proximo passo pela loja.`,
      ]);
    case 'product_usage':
      if (buyerPart) {
        return payloadFromTexts(params.requestedStanceKeys, [
          `Oi! Entendi, você quer ${buyerPart} desse modelo. Vou verificar o link certinho da peça e te envio por aqui.`,
          `Vou conferir a opção correta de ${buyerPart} compatível com esse produto para não te mandar a peça errada.`,
          `Certo, vou verificar ${buyerPart} desse modelo e te mando a opção certa por aqui.`,
        ]);
      }
      return payloadFromTexts(params.requestedStanceKeys, [
        `Oi! Me fala o detalhe que voce quer confirmar sobre ${product} que eu vejo certinho.`,
        `Posso te orientar sobre ${product}. Me manda a duvida principal que eu verifico para voce.`,
        `Certo, vou te ajudar com ${product}. Me diz o que voce precisa confirmar.`,
      ]);
    default:
      return payloadFromTexts(params.requestedStanceKeys, [
        `Entendi. Me fala um pouco mais sobre ${product} para eu te orientar certinho.`,
        `Certo, vou te ajudar. Qual ponto voce quer confirmar sobre ${product}?`,
        `Me manda so o detalhe que falta sobre ${product}, que eu vejo a melhor forma de te orientar.`,
      ]);
  }
}
