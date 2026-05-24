/**
 * Volt — prompt builder.
 *
 * Constrói o array de messages a enviar pro backend a partir do que o DOM
 * scraper extraiu (alternância buyer/seller, contexto de produto, sidebar de
 * pedido, gênero do atendente, saudação por horário, instruções comportamentais).
 *
 * IMPORTANT: backend Zod schema só aceita `role: 'user' | 'assistant'` —
 * NÃO aceita `system`. Tudo que precisa instruir o modelo vai como prefixo
 * de uma mensagem `user` no início.
 */

import type { Length, MessageRole } from '@/shared/types';
import type {
  ScrapedMessage,
  ScrapedOrder,
  ScrapedProduct,
} from '../dom/shopee';

/**
 * Token budget tunables. Lowered from defaults to cut cost — we send 3
 * parallel calls (Sim/Não/Alt) and the backend ALSO loads the buyer
 * history from DB on its end, so duplicating 30 msgs from the client was
 * pure waste.
 */
const MAX_MSGS = 12;       // was 30 — backend already has DB history
const MAX_SIDEBAR = 250;   // was 600 — sidebar text is verbose

/**
 * `Stance` is the GENERIC variation slot. Each intent provides 3 stances
 * with their own labels + instructions. The user sees the labels in the
 * SuggestionDeck card headers (e.g. "Sim · Confirma" / "Detalhes" / "Empatia").
 */
export type Stance = string;
export type AttendantGender = 'masculino' | 'feminino' | 'neutro';

/**
 * Intent of the buyer's most recent turn. Drives WHICH stance triplet we
 * generate. Replaces the old hard-coded "always positiva/negativa/alternativa"
 * which hallucinated "não temos esse item" when the buyer just shared a
 * product card from our own catalog.
 */
export type Intent =
  | 'greeting'
  | 'gratitude'
  | 'acknowledgement'
  | 'product_inquiry'
  | 'product_card_only'
  | 'product_usage'
  | 'repeat_customer'
  | 'payment_confirmation'
  | 'order_delivered_confirmation'
  | 'order_preference'
  | 'yes_no_question'
  | 'specs_question'
  | 'image_only'
  | 'complaint'
  | 'delivery_issue'
  | 'shopee_redirect'
  | 'confused'
  | 'open_question'
  | 'fallback';

export interface StanceMeta {
  value: Stance;
  /** Short label shown in the card header (uppercase). */
  label: string;
  /** Tiny subtitle under the label for context. */
  subtitle: string;
  /** Single-char hint shown before the label. */
  emoji: string;
  /** Instruction injected into the prompt for this stance. */
  instruction: string;
}

export interface BuildArgs {
  scraped: ScrapedMessage[];
  product: ScrapedProduct | null;
  order: ScrapedOrder | null;
  buyerName?: string;
  customInstruction?: string;
  /** Pre-computed stance with full metadata (label + instruction). */
  stance?: StanceMeta;
  /** Detected intent — passed to the model as a guardrail. */
  intent?: Intent;
  gender?: AttendantGender;
  /** Hard length cap to enforce in the user-facing instruction. */
  length?: Length;
  /** Allow / disallow emoji usage in the response. */
  useEmojis?: boolean;
  /** ISO datetime to derive greeting from. Defaults to now. */
  now?: Date;
  /** Per-generation style nudge. Changes on regenerate so outputs do not converge. */
  variationProfile?: string;
}

/**
 * Hard word caps per length tier. Backend's `targetWordsForLength` only sets
 * a soft "alvo ~N palavras" hint that the model often blows past. We
 * additionally inject a HARD ceiling here as a behavioral rule.
 */
function lengthInstruction(length: Length): string {
  switch (length) {
    case 'curto':
      return 'TAMANHO: NO MÁXIMO 55 palavras. Curto, mas humano: abertura/conector + reconhecimento do contexto + próximo passo. Evite mensagem seca de só uma pergunta.';
    case 'longo':
      return 'TAMANHO: até 180 palavras, com explicação detalhada quando agregar valor. Não invente conteúdo só pra estender.';
    case 'medio':
    default:
      return 'TAMANHO: NO MÁXIMO 90 palavras. Concisa mas com a informação completa.';
  }
}

function getGreeting(now: Date): 'bom dia' | 'boa tarde' | 'boa noite' {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'bom dia';
  if (h >= 12 && h < 18) return 'boa tarde';
  return 'boa noite';
}

function isAutomatedSellerMessage(text: string): boolean {
  const normalized = normalizeIntentText(text);
  return (
    /resposta automatica/.test(normalized) ||
    /voce esta falando com a equipe/.test(normalized) ||
    /envie sua pergunta ou pedido/.test(normalized) ||
    /retornaremos o mais rapido possivel/.test(normalized)
  );
}

function isFirstHumanSellerReply(scraped: ScrapedMessage[]): boolean {
  return scraped.every(
    (m) => m.role !== 'seller' || isAutomatedSellerMessage(m.text ?? ''),
  );
}

function normalizeIntentText(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function isPreShipmentSendRequestText(value: string): boolean {
  const text = normalizeIntentText(value)
    .replace(/[^a-z0-9\s>/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return false;
  const sendVerb =
    '(?:enviar|envie|enviem|envia|envio|enviado|enviada|mandar|mande|mandem|postar|poste|postem|postagem|despachar|despache|despachem|despacho|separar|separe|separem)';
  const requestWord =
    '(?:pode|podem|poderia|poderiam|consegue|conseguem|tem como|favor|por favor|preciso|queria|quero|gostaria)';
  const urgency =
    '(?:hoje|hj|rapido|mais rapido|urgente|urgencia|quanto antes|assim que possivel|o quanto antes|logo|cedo)';
  return (
    new RegExp(`\\b${requestWord}\\b.{0,120}\\b${sendVerb}\\b`).test(text) ||
    new RegExp(`\\b${sendVerb}\\b.{0,120}\\b${urgency}\\b`).test(text) ||
    new RegExp(`\\b${urgency}\\b.{0,120}\\b${sendVerb}\\b`).test(text)
  );
}

function isPreShipmentOrderStatus(value?: string | null): boolean {
  const status = normalizeIntentText(value ?? '').replace(/\s+/g, ' ').trim();
  return /\b(a enviar|para enviar|aguardando envio|preparando|preparacao|separando|separacao|em separacao)\b/i.test(
    status,
  );
}

function isPreShipmentDispatchQuestionText(value: string): boolean {
  const text = normalizeIntentText(value)
    .replace(/[^a-z0-9\s>/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return false;
  if (
    /\b(entrega|rastreio|rastreamento|transportadora|recebi|receber|chegou|entregador|baixa)\b/.test(
      text,
    )
  ) {
    return false;
  }
  const dispatchVerb =
    '(?:despachar|despache|despacho|enviar|envie|envio|enviado|enviada|mandar|postar|postagem|separar|sair)';
  const delayOrWhen =
    '(?:demora|demorar|ainda|quando|previsao|prazo|data|vai|sera que|consegue|hoje|hj|rapido|urgente|urgencia)';
  return (
    new RegExp(`\\b${delayOrWhen}\\b.{0,90}\\b${dispatchVerb}\\b`).test(text) ||
    new RegExp(`\\b${dispatchVerb}\\b.{0,90}\\b${delayOrWhen}\\b`).test(text)
  );
}

function titleKeywords(value: string): string[] {
  const stopwords = new Set([
    'kit',
    'produto',
    'com',
    'para',
    'de',
    'do',
    'da',
    'dos',
    'das',
    'e',
    'o',
    'a',
    'os',
    'as',
    'anti',
    'diversas',
    'diversos',
    'pequeno',
    'pequena',
    'grande',
    'principal',
  ]);
  return normalizeIntentText(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length >= 4 && !stopwords.has(word) && !/^\d+$/.test(word));
}

function titlesLookRelated(a?: string | null, b?: string | null): boolean {
  const aText = (a ?? '').trim();
  const bText = (b ?? '').trim();
  if (!aText || !bText) return true;
  const normalizedA = normalizeIntentText(aText).replace(/\s+/g, ' ').trim();
  const normalizedB = normalizeIntentText(bText).replace(/\s+/g, ' ').trim();
  if (normalizedA.includes(normalizedB) || normalizedB.includes(normalizedA)) return true;
  const bWords = new Set(titleKeywords(bText));
  const overlap = titleKeywords(aText).filter((word) => bWords.has(word));
  return overlap.length >= 2;
}

function titleFromProductCardText(text: string): string {
  let compact = (text || '').replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const hasCardMarker =
    /Escolhemos para voc[eê]\s*-\s*compre agora!?/i.test(compact) ||
    /Voc[eê] est[aá] perguntando sobre (?:esse|este) produto/i.test(compact) ||
    /O cliente est[aá] perguntando sobre (?:esse|este) produto/i.test(compact) ||
    /^Produto\b/i.test(compact) ||
    (/R\$\s*\d/.test(compact) && /\b(?:Visualizado|x\s*\d+|Adicionar ao carrinho|Convite de Compra)\b/i.test(compact));
  if (!hasCardMarker) return '';
  compact = compact
    .replace(/^.*?Escolhemos para voc[eê]\s*-\s*compre agora!?\s*/i, '')
    .replace(/^.*?Voc[eê] est[aá] perguntando sobre (?:esse|este) produto\s*/i, '')
    .replace(/^.*?O cliente est[aá] perguntando sobre (?:esse|este) produto\s*/i, '')
    .replace(/^Produto\s*/i, '')
    .replace(/\bVisualizado\b.*$/i, '')
    .trim();
  const priceIndex = compact.search(/R\$\s*\d/);
  if (priceIndex > 0) compact = compact.slice(0, priceIndex);
  compact = compact
    .replace(/\b(?:Adicionar ao carrinho|Concluir compra|Convite de Compra)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (compact.length < 8 || compact.length > 240) return '';
  if (/^(ol[aá]|oi|boa noite|boa tarde|bom dia)\b/i.test(compact)) return '';
  return compact;
}

function subjectTitleFromRecentText(text: string): string {
  const normalized = normalizeIntentText(text);
  if (/\b(?:resgatar|cupom|link|comprar|peca|pe[cç]a|reposi[cç][aã]o|avulsa)\b.{0,80}\brodinhas?\b|\brodinhas?\b.{0,80}\b(?:resgatar|cupom|link|comprar|peca|pe[cç]a|reposi[cç][aã]o|avulsa)\b/i.test(normalized)) {
    return 'Rodinhas de reposição';
  }
  if (/\b(?:resgatar|cupom|link|comprar|peca|pe[cç]a|reposi[cç][aã]o|avulsa)\b.{0,80}\bp[eé]zinhos?\b|\bp[eé]zinhos?\b.{0,80}\b(?:resgatar|cupom|link|comprar|peca|pe[cç]a|reposi[cç][aã]o|avulsa)\b/i.test(normalized)) {
    return 'Pezinhos de reposição';
  }
  return '';
}

export function conversationSubjectProduct(
  scraped: ScrapedMessage[],
  product: ScrapedProduct | null,
  order: ScrapedOrder | null,
): ScrapedProduct | null {
  const recent = scraped.slice(-8).reverse();
  for (const message of recent) {
    const text = (message.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const cardTitle =
      message.productTitle ||
      (message.role === 'seller' ? titleFromProductCardText(text) : '');
    const inferredTitle = message.role === 'seller' ? subjectTitleFromRecentText(text) : '';
    const title = cardTitle || inferredTitle;
    if (!title) continue;
    const subject: ScrapedProduct = { img: '', title, desc: '' };
    const mention = productShortMention(subject, null);
    if (!mention) continue;
    const baseTitle = product?.title || order?.item?.title || '';
    if (!baseTitle || !titlesLookRelated(title, baseTitle) || /\brodinhas?|p[eé]zinhos?\b/i.test(normalizeIntentText(title))) {
      return subject;
    }
  }
  return null;
}

function isProductCardOnlyText(text: string): boolean {
  const compact = (text || '').replace(/\s+/g, ' ').trim();
  if (/^\[produto enviado sem mensagem\]$/i.test(compact)) return true;
  if (!compact) return false;
  const normalized = normalizeIntentText(compact);
  const startsAsProductCard =
    /^produto\b/i.test(compact) ||
    /^voce esta perguntando sobre (?:esse|este) produto\b/i.test(normalized) ||
    /^o cliente esta perguntando sobre (?:esse|este) produto\b/i.test(normalized);
  if (!startsAsProductCard) return false;
  const hasProductPayload =
    /R\$\s*\d/.test(compact) ||
    /\bvisualizar na loja\b/i.test(normalized) ||
    /\bcentral de vendas\b/i.test(normalized) ||
    compact.length > 70;
  if (!hasProductPayload) return false;
  const nonCardQuestion =
    /(^|\s)(tem|possui|possuem|vende|serve|cabe|funciona|como|qual|quais|quando|porque|por que|pode|consegue|duvida|d[uú]vida)(\s|$)|\?/i;
  return !nonCardQuestion.test(normalized);
}

function isLikelyProductTitleOnlyText(text: string, hasProduct: boolean): boolean {
  if (!hasProduct) return false;
  const compact = (text || '').replace(/\s+/g, ' ').trim();
  if (!compact || compact.includes('?')) return false;
  if (isProductCardOnlyText(compact)) return true;
  const normalized = normalizeIntentText(compact);
  const hasCustomerAction =
    /(^|\s)(comprei|comprou|veio|chegou|gostaria|queria|quero|preciso|procuro|vcs|voces|voc[eê]s|tem|t[eê]m|vende|como|faco|fa[cç]o|nao|n[aã]o|falt|quebr|trinc|defeit|paguei|pagamento|obrigad|valeu|demora|entrega|resgatar|cupom|deu certo)(\s|$)/i.test(
      normalized,
    );
  if (hasCustomerAction) return false;
  const hasTitleShape =
    /R\$\s*\d/.test(compact) ||
    /\b(?:visualizar na loja|central de vendas)\b/i.test(normalized) ||
    /^(kit|fruteira|escorredor|porta|pe[cç]as?|vasos?|vaso|marmita|t[eê]nis|organizador)\b/i.test(
      normalized,
    );
  return hasTitleShape && compact.length >= 25 && compact.length <= 260 && titleKeywords(compact).length >= 3;
}

function describeLastBuyerForPrompt(text: string): string {
  if (isProductCardOnlyText(text) || isLikelyProductTitleOnlyText(text, true)) {
    return 'o comprador enviou apenas um produto, sem escrever pergunta. Use o nome curto do produto se existir e pergunte qual é a dúvida dele de forma curta, calorosa e natural.';
  }
  return `responda especificamente à última mensagem real do comprador: "${text.slice(0, 280)}"`;
}

function buyerTypedTextForPromptFacts(text: string, hasProduct: boolean): string {
  if (isProductCardOnlyText(text) || isLikelyProductTitleOnlyText(text, hasProduct)) {
    return '';
  }
  return text;
}

function conversationHistoryTextForPrompt(message: ScrapedMessage, hasProduct: boolean): string {
  const text = (message.text ?? '').replace(/\s+/g, ' ').trim();
  if (
    message.role === 'buyer' &&
    (isProductCardOnlyText(text) || isLikelyProductTitleOnlyText(text, hasProduct))
  ) {
    return '[comprador enviou/selecionou o produto sem pergunta escrita]';
  }
  return text;
}

export function currentBuyerTurnMessages(scraped: ScrapedMessage[]): ScrapedMessage[] {
  let lastBuyerIndex = -1;
  for (let i = scraped.length - 1; i >= 0; i -= 1) {
    if (scraped[i]?.role === 'buyer') {
      lastBuyerIndex = i;
      break;
    }
  }
  if (lastBuyerIndex < 0) return [];

  const turn: ScrapedMessage[] = [];
  for (let i = lastBuyerIndex; i >= 0; i -= 1) {
    const message = scraped[i];
    if (message.role === 'seller') break;
    if (message.role === 'buyer') turn.unshift(message);
  }
  return turn;
}

export function currentBuyerTurnText(scraped: ScrapedMessage[], hasProduct: boolean): string {
  return currentBuyerTurnMessages(scraped)
    .map((message) => buyerTypedTextForPromptFacts(message.text, hasProduct))
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function productShortMention(
  product: ScrapedProduct | null,
  order: ScrapedOrder | null,
): string {
  const title = (product?.title || order?.item?.title || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title) return '';

  const normalized = normalizeIntentText(title);
  if (/\bvasos?\s+cuia\b/.test(normalized)) {
    return /\bvaso\s+cuia\b/.test(normalized) && !/\bvasos\s+cuia\b/.test(normalized)
      ? 'o vaso cuia'
      : 'os vasos cuia';
  }
  if (/\bvasos?\s+redondos?\b/.test(normalized)) {
    return /\bvaso\s+redondo\b/.test(normalized) && !/\bvasos\s+redondos\b/.test(normalized)
      ? 'o vaso redondo'
      : 'os vasos redondos';
  }
  if (/\bkit\b.{0,80}\bvasos?\b|\bvasos?\b.{0,80}\bkit\b/.test(normalized)) {
    return 'o kit de vasos';
  }
  if (/\bvasos?\b/.test(normalized)) {
    return /\bvaso\b/.test(normalized) && !/\bvasos\b/.test(normalized)
      ? 'o vaso'
      : 'os vasos';
  }
  if (
    /\brodinhas?\b/.test(normalized) &&
    (/\brodinha\s*,?\s*kit\b/.test(normalized) || /\bkit\s+com\s+\d+\b/.test(normalized))
  ) {
    return 'as rodinhas';
  }
  if (/\bp[eé]zinhos?\b/.test(normalized)) return 'os pezinhos';
  if (/\bpe[cç]as?\s+de\s+reposi[cç][aã]o\b/.test(normalized)) {
    return 'as peças de reposição';
  }
  if (/\bfloreiras?\b/.test(normalized)) {
    return /anti[-\s]?dengue/.test(normalized)
      ? 'as floreiras anti-dengue'
      : 'as floreiras';
  }
  if (/\bfruteiras?\b/.test(normalized)) return 'a fruteira';
  if (/\bmarmit(as?|eiras?)\b/.test(normalized)) return 'a marmita';
  if (/\bporta\s+talheres?\b/.test(normalized)) return 'o porta talheres';
  if (/\bporta\s+escovas?\b/.test(normalized)) return 'o porta escovas';
  if (/\bt[eê]nis\b/.test(normalized)) return 'o tênis';
  if (/\brodinhas?\b/.test(normalized)) return 'as rodinhas';
  if (/\bhastes?\b/.test(normalized)) return 'as hastes';
  if (/\bpratinhos?\b|\bpratos?\b/.test(normalized)) return 'os pratinhos';
  if (/\borganizad(or|ora|ores|oras)\b|\bcestos?\b/.test(normalized)) {
    return 'o organizador';
  }

  const stopwords = new Set([
    'kit',
    'produto',
    'com',
    'para',
    'de',
    'do',
    'da',
    'dos',
    'das',
    'e',
    'anti',
    'diversas',
    'diversos',
  ]);
  const words = normalized
    .split(/[^a-z0-9]+/i)
    .filter((word) => word.length >= 3 && !stopwords.has(word) && !/^\d+$/.test(word))
    .slice(0, 2);
  if (!words.length) return '';
  const phrase = words.join(' ');
  return phrase.endsWith('s') ? `os ${phrase}` : `o ${phrase}`;
}

export function conversationSubjectShortMention(
  scraped: ScrapedMessage[],
  product: ScrapedProduct | null,
  order: ScrapedOrder | null,
): string {
  return productShortMention(conversationSubjectProduct(scraped, product, order) ?? product, order);
}

export interface KnownBuyerFacts {
  parts: string[];
  colors: string[];
  quantities: string[];
}

const KNOWN_COLOR_WORDS = [
  'amarelo',
  'azul',
  'bege',
  'branco',
  'cinza',
  'dourado',
  'grafite',
  'laranja',
  'marrom',
  'preto',
  'rosa',
  'roxo',
  'transparente',
  'verde',
  'vermelho',
  'violeta',
] as const;

export function extractKnownBuyerFacts(scraped: ScrapedMessage[]): KnownBuyerFacts {
  const typedText = scraped
    .filter((m) => m.role === 'buyer')
    .slice(-4)
    .map((m) => buyerTypedTextForPromptFacts(m.text, true))
    .join(' ');
  const normalized = normalizeIntentText(typedText);
  const parts: string[] = [];
  const colors: string[] = [];
  const quantities: string[] = [];
  if (/\bpratinhos?\b|\bpratos?\b/.test(normalized)) parts.push('pratinho');
  if (/\bpezinhos?\b/.test(normalized)) parts.push('pezinho');
  if (/\brodinhas?\b/.test(normalized)) parts.push('rodinha');
  if (/\bhastes?\b/.test(normalized)) parts.push('haste');
  if (/\bganchos?\b/.test(normalized)) parts.push('gancho');
  if (/\btampas?\b/.test(normalized)) parts.push('tampa');
  if (/\btravas?\b/.test(normalized)) parts.push('trava');
  for (const match of normalized.matchAll(/\b(\d{1,3})\s*(?:unidades?|unid\.?|un\b|pe[cç]as?|p[cç]s?)?\b/g)) {
    const quantity = match[1];
    if (quantity && Number(quantity) > 0) quantities.push(quantity);
  }
  for (const color of KNOWN_COLOR_WORDS) {
    if (new RegExp(`\\b${color}\\b`).test(normalized)) colors.push(color);
  }
  return {
    parts: [...new Set(parts)],
    colors: [...new Set(colors)],
    quantities: [...new Set(quantities)],
  };
}

// =============================================================================
// Intent classification + stance catalog
// =============================================================================

/**
 * Heuristic intent classifier. Runs client-side, zero LLM cost.
 * Uses the latest buyer turn + presence of product card to pick a category.
 */
export function classifyIntent(
  scraped: ScrapedMessage[],
  hasProduct: boolean,
  order?: ScrapedOrder | null,
): Intent {
  const buyerMessages = scraped.filter((m) => m.role === 'buyer');
  const lastBuyer = buyerMessages[buyerMessages.length - 1];
  if (!lastBuyer) return 'fallback';

  const latestTypedTurn = currentBuyerTurnText(scraped, hasProduct);
  const lastBubbleText = (lastBuyer.text ?? '').trim();
  const text = (latestTypedTurn || lastBubbleText).trim();
  const lower = normalizeIntentText(text);
  const recentBuyerText = buyerMessages
    .slice(-4)
    .map((m) => m.text)
    .join(' ');
  const recentLower = normalizeIntentText(recentBuyerText);
  const hasQ = text.includes('?');
  const confusedSignal = text.length <= 6 && /^[?!.\s]+$/.test(text);
  const returnRedirectSignal =
    /(reembols|devolu[cç][aã]o|devolver|estorno|solicita(?:r|[cç][aã]o).{0,18}devolu[cç][aã]o|pedido.{0,18}devolu[cç][aã]o)/i;
  const deliverySignal =
    /(atrasad|demora(?:ndo)?(?:\s+na\s+entrega)?|entrega.{0,24}(atras|demor|n[aã]o chegou|nao chegou)|pedido.{0,36}(atras|n[aã]o chegou|nao chegou|n[aã]o recebi|nao recebi|\bn\s+recebi|enviad|envio)|rastreio|rastreamento|encomenda.{0,36}(atras|parou|sumiu|extravia|enviad|envio)|extravia|sumiu|agencia|retir|transportadora|n[aã]o chegou|nao chegou|n[aã]o recebi|nao recebi|\bn\s+recebi|deu baixa.{0,60}(sem|n[aã]o|nao).{0,24}entreg|baixa.{0,40}(sem|n[aã]o|nao).{0,24}entreg|entregador.{0,60}(n[aã]o|nao|sem).{0,24}entreg|(?:enviad|envio).{0,48}(hoje|hj|antes|cancelamento)|data.{0,24}cancelamento|antes.{0,24}cancelamento|\bn\s+(vou|irei|consigo|tenho)|nao\s+(vou|irei|consigo|tenho)\s+(retirar|buscar|pegar))/i;
  const complaintSignal =
    /(falt(ou|ando)|veio faltando|n[aã]o fecha|nao fecha|n[aã]o gostei|nao gostei|n[aã]o compraria|nao compraria|quebrad|defeit|errad|trocar|troca\b|n[aã]o funciona|nao funciona|estragad|veio diferent|muito diferent|n[aã]o era|nao era|produto ruim|produto veio|pe[cç]a falt|peca falt)/i;
  const usageOrPartSignal =
    /(usando|usar|uso\b|como (plantar|montar|encaixar|usar)|montagem|encaixe|encaixar|furo|pratinho|pe[cç]a(?:\s+avulsa)?|peca(?:\s+avulsa)?|p[eé]zinho|pezinho|rodinha|haste|gancho|tampa|trava|parte|avuls|vende(?:ria|m)? s[oó]|vende(?:r)? separado|comprar separado|separado|so o|so a|compativel|compat[ií]vel|serve|cabe)/i;
  const binaryProductFeatureQuestion =
    hasQ &&
    /\b(pratos?|pratinhos?|vasos?|tampas?|hastes?|ganchos?|rodinhas?|pezinhos?|cestos?|pecas?|partes?|produto|item)\b/.test(
      lower,
    ) &&
    /\b(grudad\w*|fix\w*|separad\w*|solt\w*|encaix\w*|removiveis?|vem com|junto|preso|serve|cabe|compativel|anti dengue)\b/.test(
      lower,
    ) &&
    !/\b(vende|vender|valor|preco|pre[cç]o|estoque|disponivel)\b/.test(lower);
  const repeatCustomerSignal =
    /(segunda|terceir[ao]|quarta|quinta).{0,24}(compro|compra|comprando|vcs|voces|voc[eê]s|loja)|compro.{0,24}(sempre|de novo|novamente|vcs|voces|voc[eê]s)/i;
  const paymentSignal =
    /(\bpaguei\b|\bpago\b|\bpagou\b|\bpagamento\b|\bfiz.{0,24}pagamento\b|\bpagamento.{0,24}(ontem|hoje|aprovad|feito|realizad)|\bpix\b|\bboleto\b|\bcart[aã]o\b|\bcomprovante\b)/i;
  const lastBuyerNonReceiptSignal =
    /(n[aã]o\s+(?:recebi|chegou)|nao\s+(?:recebi|chegou)|\bn\s+(?:recebi|chegou)|sem\s+(?:me\s+)?entregar|deu baixa.{0,60}(sem|n[aã]o|nao).{0,24}entreg|baixa.{0,40}(sem|n[aã]o|nao).{0,24}entreg|entregador.{0,60}(n[aã]o|nao|sem).{0,24}entreg)/i;
  const deliveredConfirmationSignal =
    /((?:meu|meu\s+o|o\s+meu|esse|este|o)\s+(?:pedido|produto|compra|encomenda).{0,48}(?:foi|esta|est[aá]|consta|aparece|apareceu|chegou)?\s*(?:entregue|chegou)|(?:pedido|produto|compra|encomenda).{0,48}(?:entregue|chegou)\s*(?:hoje|hj|certinho|certo|em casa)?|\bchegou\b.{0,32}(?:em casa|certinho|certo|hoje|hj|com sucesso)|\bentregou\b.{0,32}(?:hoje|hj|certinho|certo))/i;
  const positivePurchaseFeedbackSignal =
    /\b(?:gostei|amei|adorei|muito bom|muito boa|otimo|ótimo|otima|ótima|excelente|perfeito|perfeita|maravilhoso|maravilhosa)\b.{0,80}\b(?:compra|pedido|produto|item|chegou|recebi)\b|\b(?:compra|pedido|produto|item)\b.{0,80}\b(?:muito bom|muito boa|otimo|ótimo|otima|ótima|excelente|perfeito|perfeita|maravilhoso|maravilhosa|gostei|amei|adorei)\b/i;
  const pendingOrderStatus = normalizeIntentText(order?.status ?? '');
  const hasPendingOrder =
    /\b(a pagar|nao pago|não pago|aguardando pagamento)\b/i.test(pendingOrderStatus);
  const checkoutHelpSignal =
    /(finaliza(?:r)?\s+(?:a\s+)?compra|fechar\s+(?:a\s+)?compra|concluir\s+(?:a\s+)?compra|seguir\s+com\s+(?:a\s+)?compra|ajud[ae]?\s+com\s+(?:a\s+)?compra|pedido\s+(?:a\s+)?pagar)/i;
  const colorOrVariantSignal =
    /\b(?:cor|cores|variacao|varia[cç][aã]o|cinza|preto|preta|pretos|pretas|branco|branca|brancos|brancas|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|sortid[ao]s?|aleat[oó]ri[ao]s?)\b/i;
  const quantitySignal = /\b\d{1,3}\s*(?:unidades?|unid\.?|un\b|pe[cç]as?|p[cç]s?)?\b/i;
  const sendTodaySignal = /\b(?:hoje|hj)\b/i;
  const preShipmentSendRequestSignal = isPreShipmentSendRequestText(lower);
  const preShipmentOrderContext = isPreShipmentOrderStatus(
    `${order?.status ?? ''} ${order?.text ?? ''}`,
  );
  const preShipmentDispatchQuestionSignal =
    isPreShipmentDispatchQuestionText(lower) &&
    (preShipmentOrderContext || !lastBuyerNonReceiptSignal.test(lower));
  const sendRequestSignal =
    /\b(?:pode|podem|poderia|poderiam|consegue|conseguem|tem como|favor|por favor|quero|queria|preciso|gostaria)\b.{0,100}\b(?:enviar|mandar|separar|postar|despachar)\b/i.test(
      lower,
    ) ||
    /\b(?:enviar|mandar|separar|postar|despachar)\b.{0,100}\b(?:hoje|hj|rapido|urgente|urgencia|quanto antes|assim que possivel|o quanto antes|logo|cedo|cinza|preto|preta|pretos|pretas|branco|branca|marrom|azul|verde|vermelho|rosa|\d{1,3})\b/i.test(
      lower,
    );
  const orderPreferenceSignal =
    preShipmentSendRequestSignal ||
    preShipmentDispatchQuestionSignal ||
    (sendRequestSignal && (colorOrVariantSignal.test(lower) || quantitySignal.test(lower) || sendTodaySignal.test(lower))) ||
    (colorOrVariantSignal.test(lower) &&
      /\b(?:confirmar|confirma|mandar|enviar|envio|separar|seguir|preferencia|preferência|nao mandar aleatoria|não mandar aleatória)\b/i.test(
        lower,
      ));
  const partAvailabilityRequestSignal =
    /\b(?:haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|pratinho|pratinhos|tampa|tampas|pe[cç]a|peca|reposi[cç][aã]o|avuls[ao])\b/i.test(
      lower,
    ) &&
    /\b(?:vende|vendem|vender|igual|separado|avuls[ao]|reposi[cç][aã]o|repor|tem)\b/i.test(
      lower,
    );
  const availabilityQuestionSignal =
    /\b(?:tem|t[eê]m|possui|possuem|vende|vendem|trabalha|trabalham|dispon[ií]vel|disponiveis|estoque)\b/i.test(
      lower,
    ) &&
    !partAvailabilityRequestSignal &&
    (colorOrVariantSignal.test(lower) ||
      /\b(?:haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|pratinho|pratinhos|tampa|tampas|pe[cç]a|peca|reposi[cç][aã]o|avuls[ao])\b/i.test(
        lower,
      ));

  // Image-only marker we inject ourselves
  if (/^\[\d* ?imagens? enviadas?\]$/i.test(text)) return 'image_only';
  if (!latestTypedTurn && isProductCardOnlyText(lastBubbleText)) return 'product_card_only';
  if (!latestTypedTurn && isLikelyProductTitleOnlyText(lastBubbleText, hasProduct)) return 'product_card_only';

  // Pure greeting must win over "has product + very short text". Otherwise
  // "Oi" in a chat with product context becomes a sales/product inquiry and
  // the assistant sounds pushy instead of simply welcoming the buyer.
  const greetingText = lower.replace(/[^a-z0-9]+/g, ' ').trim();
  const gratitudeWordSignal =
    /\b(obrigad[ao]s?|obg|brigad[ao]s?|valeu|vlw|agradeco|agradecid[ao]|gratidao)\b/i;
  const resolvedClosureSignal =
    /\b(deu certo|funcionou|consegui|resolvid[ao]|deus te abencoe|deus abencoe|abencoe sempre)\b/i;
  const stillNeedsHelpSignal =
    /\b(como|faco|fa[cç]o|fazer|resgatar|problema|duvida|d[uú]vida|quebrad|faltou|nao|n[aã]o)\b/i;
  if (
    text.length < 160 &&
    !hasQ &&
    gratitudeWordSignal.test(greetingText) &&
    (resolvedClosureSignal.test(greetingText) ||
      /^(?:(?:ta bom|t[aá] bom|ta|t[aá]|ok|certo|beleza)\s+)?(?:(?:muito|mt|mto)\s+)?(?:obrigad[ao]s?|obg|brigad[ao]s?|valeu|vlw|agradeco|agradecid[ao]|gratidao)(?:\s+(?:viu|ta|t[aá]|mesmo|pela ajuda|pela atencao|por enquanto))*$/.test(
        greetingText,
      )) &&
    !stillNeedsHelpSignal.test(greetingText.replace(/\bdeu certo\b/g, ''))
  ) {
    return 'gratitude';
  }

  if (
    text.length < 50 &&
    !hasQ &&
    /^(?:ok|okay|blz|beleza|certo|certinho|ta|t[aá]|ta bom|t[aá] bom|tudo bem|td bem|show|combinado|fechado|tranquilo|tranquila|perfeito)(?:\s+(?:entao|ent[aã]o|obrigad[ao]|obg|valeu|vlw))*[!.]*$/.test(
      greetingText,
    )
  ) {
    return 'acknowledgement';
  }

  if (
    text.length < 40 &&
    (/^(oi+|oie+|ola+|opa|bom dia|boa tarde|boa noite|e ai|eai|beleza|blz)( tudo bem)?$/.test(
      greetingText,
    ) ||
      /^(tudo bem|td bem)$/.test(greetingText))
  ) {
    return 'greeting';
  }

  // Confused: just "?" or "????" or short nonsense
  if (confusedSignal) {
    if (returnRedirectSignal.test(recentLower)) return 'shopee_redirect';
    if (deliverySignal.test(recentLower)) return 'delivery_issue';
    if (complaintSignal.test(recentLower)) return 'complaint';
    return 'confused';
  }

  if (paymentSignal.test(lower) && !returnRedirectSignal.test(lower) && !deliverySignal.test(lower)) {
    return 'payment_confirmation';
  }
  if (
    hasPendingOrder &&
    (paymentSignal.test(recentLower) || checkoutHelpSignal.test(recentLower))
  ) {
    return 'payment_confirmation';
  }

  if (orderPreferenceSignal) return 'order_preference';
  if (availabilityQuestionSignal) return 'yes_no_question';

  if (
    deliveredConfirmationSignal.test(lower) &&
    !lastBuyerNonReceiptSignal.test(lower) &&
    !returnRedirectSignal.test(lower)
  ) {
    return 'order_delivered_confirmation';
  }

  if (positivePurchaseFeedbackSignal.test(lower) && !complaintSignal.test(lower)) {
    return 'order_delivered_confirmation';
  }

  // Questions about how to use a product, missing/avulsa parts, fit, or
  // compatibility should be answered by the store first. Do not send these to
  // Shopee support just because the text contains "não veio".
  if (binaryProductFeatureQuestion) return 'yes_no_question';

  if (
    usageOrPartSignal.test(lower) &&
    (hasQ ||
      /furo|pratinho|pe[cç]a|peca|p[eé]zinho|pezinho|rodinha|haste|gancho|parte|avuls|vende(?:ria|m)? s[oó]|vende(?:r)? separado|comprar separado|separado|so o|so a|quebrou|quebrada|quebrado|montagem/i.test(
        lower,
      ))
  ) {
    return 'product_usage';
  }

  // Refund/devolution and delivery/logistics are separate flows. A late
  // package should not be treated as a return request.
  if (returnRedirectSignal.test(recentLower)) return 'shopee_redirect';
  if (deliverySignal.test(recentLower)) return 'delivery_issue';

  // Complaint keywords (high priority — overrides product-card detection).
  if (complaintSignal.test(recentLower)) {
    return 'complaint';
  }

  if (repeatCustomerSignal.test(lower)) return 'repeat_customer';

  // If Shopee only surfaced/resent the product context and the buyer did not
  // ask anything concrete, do not switch to a sales/availability stance.
  const productCardSignal = /R\$\s*\d|^produto\b|voce esta perguntando sobre|o cliente esta perguntando sobre/i.test(
    lower,
  );
  if (!latestTypedTurn && productCardSignal && !hasQ && text.length < 260) return 'product_card_only';
  if (!latestTypedTurn && hasProduct && text.length < 25 && !hasQ) return 'product_card_only';

  const explicitProductInterest =
    /(gostaria|queria|quero|preciso|procuro|interesse|comprar|fechar|finalizar|dispon[ií]vel|estoque|valor|pre[cç]o|frete)/i;
  if (hasProduct && !hasQ && explicitProductInterest.test(lower)) return 'product_inquiry';

  // Greeting: short text, no question
  if (
    text.length < 20 &&
    /^(oi|ol[aá]|bom dia|boa tarde|boa noite|hey|opa|e a[íi])/i.test(lower) &&
    !text.includes('?')
  ) {
    return 'greeting';
  }

  // Question handling
  if (hasQ) {
    // Yes/no shape: starts with verb of inquiry
    if (
      /(^|\s)(tem|t[eê]m|possui|possuem|vende|aceita|d[aá] pra|pode|consegue|posso|tem como|faz|cabe|serve|combina|funciona|chega|envia)\b/i.test(
        lower,
      )
    ) {
      return 'yes_no_question';
    }
    // Specs question: numeric / measurement / color / size
    if (
      /(\d+\s*(cm|mm|m|litros?|kg|g)\b|tamanho|cor|altura|largura|profundidade|peso|medida|capacidade|material)/i.test(
        lower,
      )
    ) {
      return 'specs_question';
    }
    return 'open_question';
  }

  // No clear category — fallback to flexible 3 angles
  return 'fallback';
}

/**
 * Per-intent stance triplets. Each stance carries its own UI label + prompt
 * instruction so SuggestionDeck can render appropriate headers and the model
 * gets context-fitting guidance.
 */
const STANCES_BY_INTENT: Record<Intent, [StanceMeta, StanceMeta, StanceMeta]> = {
  greeting: [
    {
      value: 'warm_open',
      label: 'Acolher',
      subtitle: 'Abertura calorosa',
      emoji: '👋',
      instruction:
        'STANCE: cumprimente de volta de forma calorosa e pergunte como pode ajudar. Frase curta e simpática.',
    },
    {
      value: 'ask_need',
      label: 'Perguntar',
      subtitle: 'Investiga o pedido',
      emoji: '?',
      instruction:
        'STANCE: cumprimente brevemente e PERGUNTE o que ele procura ou precisa (sem ofertar nada ainda).',
    },
    {
      value: 'recommend_popular',
      label: 'Sugerir',
      subtitle: 'Indica produto da loja',
      emoji: '✨',
      instruction:
        'STANCE: cumprimente e ofereça enviar opções da loja relacionadas ao que ele procura. NÃO invente nome de produto específico se ele não apareceu no contexto.',
    },
  ],

  gratitude: [
    {
      value: 'thanks_welcome',
      label: 'De nada',
      subtitle: 'Fecha com leveza',
      emoji: '✓',
      instruction:
        'STANCE: responda só ao agradecimento. Use algo natural como "De nada" e feche com disponibilidade curta. Se o comprador disse que deu certo, reconheça que ficou feliz que resolveu. NÃO mencione produto, cupom, pedido, estoque, compra ou venda.',
    },
    {
      value: 'thanks_imagine',
      label: 'Imagina',
      subtitle: 'Tom próximo',
      emoji: '💛',
      instruction:
        'STANCE: responda de forma mais próxima, tipo "Imagina" ou "Por nada", e diga que segue à disposição se precisar de algo. Se o comprador mandou bênção, pode responder "Amém" de forma breve e natural. NÃO retome o assunto anterior nem ofereça novo produto.',
    },
    {
      value: 'thanks_available',
      label: 'À disposição',
      subtitle: 'Encerramento cordial',
      emoji: '🤝',
      instruction:
        'STANCE: faça um fechamento cordial e curto, reforçando que estamos à disposição para qualquer outra dúvida. NÃO acrescente detalhes do histórico, cupom, pedido ou produto.',
    },
  ],

  acknowledgement: [
    {
      value: 'ack_perfect',
      label: 'Perfeito',
      subtitle: 'Fecha simples',
      emoji: '✓',
      instruction:
        'STANCE: responda apenas à confirmação curta do comprador ("ok", "certo", "tá bom"). Faça um fechamento simples e humano, como "Perfeito, qualquer coisa estamos à disposição." NÃO mencione produto, entrega, rastreio, pedido, Shopee, cupom ou outro assunto anterior.',
    },
    {
      value: 'ack_combined',
      label: 'Combinado',
      subtitle: 'Cordial',
      emoji: '🤝',
      instruction:
        'STANCE: use uma variação cordial como "Combinado" ou "Tá bom" e finalize com disponibilidade curta. NÃO puxe novo assunto e NÃO ofereça acompanhar nada.',
    },
    {
      value: 'ack_available',
      label: 'À disposição',
      subtitle: 'Disponibilidade',
      emoji: '💛',
      instruction:
        'STANCE: diga que fica à disposição se precisar de mais alguma coisa. Resposta bem curta. NÃO fale de entrega, produto, suporte, pedido ou rastreio.',
    },
  ],

  product_inquiry: [
    {
      value: 'confirm_with_hook',
      label: 'Confirmar',
      subtitle: 'Sim, temos + diferencial',
      emoji: '✓',
      instruction:
        'STANCE: confirme que o produto compartilhado está disponível na loja, destaque 1 diferencial (qualidade/material/promoção). NÃO diga que está em falta — o produto faz parte do nosso catálogo.',
    },
    {
      value: 'qualify',
      label: 'Detalhar',
      subtitle: 'Pergunta qual variação',
      emoji: '📋',
      instruction:
        'STANCE: confirme disponibilidade brevemente e pergunte só o próximo detalhe útil para fechar a venda. Se o card já mostra o produto, NÃO repita perguntas genéricas sobre tamanho/cor/CEP; pergunte variação/quantidade apenas se fizer sentido pelo anúncio, ou ofereça ajuda para finalizar.',
    },
    {
      value: 'suggest_related',
      label: 'Combinar',
      subtitle: 'Oferece kit / similar',
      emoji: '🛒',
      instruction:
        'STANCE: confirme o produto e ofereça enviar opções compatíveis/complementares da loja. Só cite kit, combo ou item específico se esse produto apareceu no contexto; caso contrário, fale de forma genérica.',
    },
  ],

  product_card_only: [
    {
      value: 'ask_product_question',
      label: 'Perguntar',
      subtitle: 'Descobre a dúvida',
      emoji: '?',
      instruction:
        'STANCE #1 DIRETA: o comprador enviou apenas um produto, sem texto/pergunta. Faça uma pergunta simples, como atendente real. Se houver nome curto do produto, use-o no lugar de "esse produto". Exemplo de estilo: "Oi, boa noite! Me fala qual dúvida você tem sobre os vasos cuia que eu te ajudo." NÃO termine igual às outras opções, NÃO confirme disponibilidade/estoque/catálogo, NÃO venda, NÃO fale de variação/boa saída, NÃO cite o nome completo do produto e NÃO use a palavra "card".',
    },
    {
      value: 'offer_product_help',
      label: 'Ajudar',
      subtitle: 'Oferece opções de ajuda',
      emoji: '✓',
      instruction:
        'STANCE #2 AJUDA GUIADA: ofereça 2 ou 3 assuntos comuns de ajuda sem parecer roteiro. Soe próximo, não seco. Como o comprador não fez pedido nem pergunta, NÃO comece com "Claro", "Perfeito", "Entendi" ou outro conector de concordância. Se houver nome curto do produto, use-o naturalmente. Exemplo de estilo: "Quer confirmar medida, material ou algum detalhe dos vasos cuia? Me fala que eu vejo certinho pra você." NÃO use "qual ponto", "por onde quer começar" nem "qual dúvida surgiu" nesta stance. NÃO escolha uma peça interna do título (rodinha, pezinho, pratinho, cesto, tampa, haste) como se fosse a dúvida do comprador. Sem disponibilidade, estoque, catálogo, venda, variação, boa saída, dois-pontos/lista, nome completo do produto e linguagem interna.',
    },
    {
      value: 'clarify_intent',
      label: 'Acolher',
      subtitle: 'Convida a conversa',
      emoji: '🔎',
      instruction:
        'STANCE #3 ACOLHEDORA: convide a conversa de forma livre e humana, sem soar como venda. Mencione o nome curto do produto quando existir, mas não force fechamento de compra. Exemplo de estilo: "Pode me mandar sua dúvida sobre os vasos cuia. Eu te ajudo a escolher certinho." NÃO use "qual ponto", "por onde quer começar", "chamou atenção", "sem complicar", "forma bem direta" nem "qual dúvida surgiu" nesta stance. Sem afirmar estoque, disponibilidade, catálogo, boa saída, variação, prazo ou benefício.',
    },
  ],

  product_usage: [
    {
      value: 'orient_usage',
      label: 'Orientar',
      subtitle: 'Explica uso com cuidado',
      emoji: '✓',
      instruction:
        'STANCE: responda especificamente a dúvida de uso, montagem, compatibilidade ou peça do produto. Use só o que aparece no histórico/contexto; se não tiver certeza, diga que vai verificar com a equipe para orientar corretamente. Se o comprador já nomeou a peça ou cor (ex: haste, gancho, pezinho, pratinho marrom), use essa informação e NÃO peça para confirmar de novo. Se ele perguntou "vende essa haste/gancho igual desse produto?", trate como peça já identificada pelo card e diga que vai verificar/enviar o link correto. NÃO direcione para Shopee, NÃO fale de reembolso e NÃO invente instruções técnicas.',
    },
    {
      value: 'check_part',
      label: 'Peça avulsa',
      subtitle: 'Verifica reposição/peça',
      emoji: '🔎',
      instruction:
        'STANCE: se o comprador perguntou sobre peça avulsa, peça faltante ou reposição, acolha e fale da peça específica já citada (ex: haste, gancho, pezinho, pratinho, rodinha). Se a peça já foi citada, NÃO pergunte "qual parte quebrou" nem "qual peça falta"; diga que vai verificar disponibilidade/reposição dessa peça, ou use a instrução do vendedor se ele já confirmou que tem. Peça foto/cor/modelo só se isso ainda não estiver claro no histórico ou no pedido. NÃO peça código do pedido.',
    },
    {
      value: 'confirm_detail',
      label: 'Confirmar',
      subtitle: 'Pede detalhe útil',
      emoji: '?',
      instruction:
        'STANCE: peça apenas UM detalhe mínimo necessário para responder com segurança (ex: foto da peça, modelo, lado/encaixe). Antes de perguntar, aproveite dados já visíveis no pedido e o que o comprador já disse; NÃO peça para confirmar cor/peça já mencionada. Mostre que entendeu a dúvida principal e evite resposta genérica.',
    },
  ],

  repeat_customer: [
    {
      value: 'thank_loyalty',
      label: 'Agradecer',
      subtitle: 'Reconhece recorrência',
      emoji: '💛',
      instruction:
        'STANCE: agradeça por comprar novamente com a loja e responda ao contexto atual. Se o comprador disse que está aguardando retorno, reconheça isso e diga que vai verificar/retornar, em vez de perguntar genericamente em que pode ajudar. NÃO invente qual é o problema pendente se ele não aparece nas mensagens atuais. NÃO diga nada sobre "evitar compras repetidas".',
    },
    {
      value: 'check_need',
      label: 'Verificar',
      subtitle: 'Investiga se há problema',
      emoji: '🔎',
      instruction:
        'STANCE: reconheça que é uma compra recorrente e pergunte só o detalhe útil do momento. Se houver "aguardo retorno" no histórico, não ignore: diga que vai checar o retorno pendente. Tom acolhedor e curto.',
    },
    {
      value: 'offer_help',
      label: 'Ajudar',
      subtitle: 'Oferece próximo passo',
      emoji: '✓',
      instruction:
        'STANCE: ofereça ajuda prática conectada ao que ela mandou agora: acompanhar retorno pendente, tirar dúvida do produto ou resolver problema. Sem inventar cupom, desconto ou item específico.',
    },
  ],

  payment_confirmation: [
    {
      value: 'check_payment',
      label: 'Conferir',
      subtitle: 'Verifica pagamento',
      emoji: '✓',
      instruction:
        'STANCE: o comprador informou que já fez o pagamento. Agradeça pelo aviso e diga que vai conferir se o pagamento já consta/aprovou no sistema da Shopee. NÃO responda sobre disponibilidade do produto, catálogo ou estoque. NÃO peça código do pedido.',
    },
    {
      value: 'explain_processing',
      label: 'Orientar',
      subtitle: 'Explica aprovação',
      emoji: '📋',
      instruction:
        'STANCE: explique de forma simples que a Shopee processa/valida o pagamento e que, assim que constar aprovado, o pedido segue para separação/envio. Seja acolhedor e objetivo. NÃO diga que a compra já entrou se isso não estiver visível no pedido.',
    },
    {
      value: 'reassure_payment',
      label: 'Tranquilizar',
      subtitle: 'Acompanha o pedido',
      emoji: '💛',
      instruction:
        'STANCE: tranquilize o comprador, reconheça que ele pagou ontem/hoje quando isso aparecer na mensagem, e diga que vai acompanhar por aqui. Se precisar, peça apenas para aguardar a atualização da Shopee; não peça confirmação do produto nem fale de peças compatíveis.',
    },
  ],

  order_delivered_confirmation: [
    {
      value: 'delivered_glad',
      label: 'Chegou',
      subtitle: 'Fecha positivo',
      emoji: '✓',
      instruction:
        'STANCE: o comprador avisou que o pedido foi entregue/chegou. Responda com alívio e simpatia, tipo "Que bom que chegou". Agradeça por avisar se soar natural e finalize com disponibilidade curta. NÃO fale de rastreio, transportadora, suporte da Shopee, devolução ou problema.',
    },
    {
      value: 'delivered_ack',
      label: 'Aviso',
      subtitle: 'Agradece o retorno',
      emoji: '💛',
      instruction:
        'STANCE: agradeça pelo retorno/aviso e diga que fica feliz que deu certo. Feche sem abrir nova pergunta. NÃO peça confirmação, NÃO oriente app da Shopee e NÃO retome problema antigo de entrega.',
    },
    {
      value: 'delivered_available',
      label: 'À disposição',
      subtitle: 'Encerramento',
      emoji: '🤝',
      instruction:
        'STANCE: faça um encerramento cordial e breve, dizendo que se precisar de algo mais é só chamar/estamos à disposição. NÃO mencione produto, pedido, rastreio, suporte, transportadora ou Shopee.',
    },
  ],

  order_preference: [
    {
      value: 'confirm_preference',
      label: 'Confirmar',
      subtitle: 'Confirma pedido',
      emoji: '✓',
      instruction:
        'STANCE: confirme a preferência real do comprador: cor, variação, quantidade e/ou pedido para enviar rápido/hoje. Use os dados que ele já escreveu e NÃO pergunte de novo. Se ele pediu urgência no envio, diga que vai priorizar/separar para o envio, sem prometer prazo absoluto que não estiver garantido.',
    },
    {
      value: 'prepare_order',
      label: 'Separar',
      subtitle: 'Ação da loja',
      emoji: '📦',
      instruction:
        'STANCE: responda como loja preparando o pedido. Diga que vai separar/enviar seguindo a quantidade, cor/variação e urgência pedida. Se houver qualquer impedimento, diga que avisa antes do envio. NÃO fale de produto genérico nem pergunte qual dúvida.',
    },
    {
      value: 'reassure_preference',
      label: 'Tranquilizar',
      subtitle: 'Evita envio errado',
      emoji: '💛',
      instruction:
        'STANCE: tranquilize o comprador de que a preferência/urgência dele foi entendida. Use a cor/quantidade citada e deixe claro que não será enviado aleatório se ele pediu variação específica. Não peça confirmação do que já foi dito.',
    },
  ],

  yes_no_question: [
    {
      value: 'positiva',
      label: 'Confirmar',
      subtitle: 'Sim',
      emoji: '✓',
      instruction:
        'STANCE: responda SIM / CONFIRMATIVA. Para pergunta factual de característica do produto, dê uma versão assumindo que a característica é verdadeira. Não peça foto nem confirmação do que já foi perguntado.',
    },
    {
      value: 'negativa',
      label: 'Negar',
      subtitle: 'Não',
      emoji: '✗',
      instruction:
        'STANCE: responda NÃO / DECLINATIVA de forma educada. Para pergunta factual de característica do produto, dê uma versão assumindo que a característica não é verdadeira, sem inventar outro produto.',
    },
    {
      value: 'alternativa',
      label: 'Verificar',
      subtitle: 'Neutra',
      emoji: '↪',
      instruction:
        'STANCE: NÃO afirme nem negue. Diga que vai verificar com a equipe/anúncio para passar a informação certa e evitar orientar errado. Não peça foto se a pergunta já está clara.',
    },
  ],

  specs_question: [
    {
      value: 'exact_match',
      label: 'Confirmar',
      subtitle: 'Usa dado visível',
      emoji: '✓',
      instruction:
        'STANCE: responda usando apenas especificações que estejam visíveis no título, sidebar, histórico ou memória. Se a medida/material/capacidade não estiver visível, NÃO chute e NÃO diga que bate exato; diga que vai confirmar com a equipe para passar a informação certa.',
    },
    {
      value: 'closest_match',
      label: 'Mais próximo',
      subtitle: 'Oferece alternativa próxima',
      emoji: '~',
      instruction:
        'STANCE: só ofereça opção próxima se ela apareceu no contexto ou memória. Se não houver dado, explique que vai verificar a opção compatível antes de indicar, para não passar informação errada. Não invente medidas.',
    },
    {
      value: 'ask_for_more',
      label: 'Detalhar',
      subtitle: 'Pede mais info pra recomendar',
      emoji: '📋',
      instruction:
        'STANCE: pergunte um detalhe do uso pretendido, ambiente ou preferência quando isso ajudar a recomendar. Se a pergunta for factual simples, prefira verificar com a equipe em vez de transformar em questionário.',
    },
  ],

  image_only: [
    {
      value: 'ack_and_ask',
      label: 'Reconhecer',
      subtitle: 'Pergunta o que precisa',
      emoji: '👀',
      instruction:
        'STANCE: agradeça pela imagem e PERGUNTE o que ele gostaria de saber ou resolver. NÃO tente adivinhar o conteúdo da foto.',
    },
    {
      value: 'identify_and_resolve',
      label: 'Diagnosticar',
      subtitle: 'Tenta identificar problema',
      emoji: '🔧',
      instruction:
        'STANCE: assuma que pode ser um problema com produto recebido — peça número do pedido ou descrição do que aconteceu pra ajudar a resolver.',
    },
    {
      value: 'request_context',
      label: 'Mais contexto',
      subtitle: 'Pede explicação',
      emoji: '?',
      instruction:
        'STANCE: peça uma breve descrição do que está vendo na foto pra entender o contexto e ajudar melhor.',
    },
  ],

  complaint: [
    {
      value: 'empathize_resolve',
      label: 'Resolver',
      subtitle: 'Pede desculpa + solução',
      emoji: '💛',
      instruction:
        'STANCE: comece com pedido sincero de desculpa pelo transtorno. Em seguida ofereça solução concreta compatível com o problema descrito. Se o comprador disse "não fecha", fale de tampa/encaixe/travas e peça foto/vídeo curto se precisar avaliar; NÃO fale de peça faltante se ele não disse que faltou peça. Tom empático mas eficiente. NÃO peça código do pedido — temos acesso pelo painel.',
    },
    {
      value: 'check_with_team',
      label: 'Verificar',
      subtitle: 'Pede tempo p/ verificar',
      emoji: '🔍',
      instruction:
        'STANCE: peça desculpa pelo problema, mostre que entendeu o defeito específico e diga que vai verificar internamente com a equipe e retorna em breve. Tom acolhedor.',
    },
    {
      value: 'shopee_support_alt',
      label: 'Caminho',
      subtitle: 'Próximo passo seguro',
      emoji: '🆘',
      instruction:
        'STANCE: só oriente Devolução/Reembolso pela Shopee se o comprador pediu devolução, reembolso, estorno ou troca formal. Se ele apenas reclamou de defeito/uso (ex: "não fecha direito"), não empurre para a Shopee: ofereça checar solução pela loja e pedir uma foto/vídeo curto se necessário. NÃO peça código do pedido.',
    },
  ],

  delivery_issue: [
    {
      value: 'delivery_track_app',
      label: 'Rastrear',
      subtitle: 'Acompanha pelo app',
      emoji: '📦',
      instruction:
        'STANCE: reconheça a demora/atraso na entrega com empatia e peça desculpas pelo incômodo. Oriente o comprador a acompanhar pelo app da Shopee em "Meus Pedidos > selecione esse pedido > Ver detalhes/Rastrear entrega". Diga que a loja não tem contato direto com a transportadora e que você vai enviar abaixo o botão de contato direto com o suporte da Shopee para verificarem a logística. NÃO fale em devolução, NÃO fale em reembolso/estorno e NÃO use "Solicitar devolução".',
    },
    {
      value: 'delivery_explain_logistics',
      label: 'Logística',
      subtitle: 'Explica transporte',
      emoji: '🚚',
      instruction:
        'STANCE: explique de forma humana que entrega, rota e atualização de rastreio ficam com a logística/Shopee, e que a loja não tem contato direto com a transportadora nem consegue alterar a rota em tempo real. Oriente a verificar o rastreio no app e diga que vai enviar abaixo o botão de contato direto com o suporte da Shopee para eles verificarem a logística. NÃO sugira devolução se o comprador só reclamou de atraso.',
    },
    {
      value: 'delivery_contact_support',
      label: 'Suporte',
      subtitle: 'Quando acionar Shopee',
      emoji: '🆘',
      instruction:
        'STANCE: se a entrega está atrasada ou passou do prazo, oriente falar com o suporte da Shopee pelo app/chat para verificarem a logística do pedido. Diga que a loja não tem contato direto com a transportadora e que vai enviar o botão abaixo para contato direto com o suporte da Shopee. NÃO mencione devolução, reembolso, estorno ou "Solicitar devolução" neste caso.',
    },
  ],

  shopee_redirect: [
    {
      value: 'redirect_now',
      label: 'Transporte',
      subtitle: 'Avaria no transporte',
      emoji: '🆘',
      instruction:
        'STANCE: para produto que chegou quebrado/avariado, comece com cuidado e pedido sincero de desculpas. Diga que esse tipo de avaria costuma ser problema de transporte/logística e é tratado pela Shopee pelo fluxo de devolução. SEMPRE mencione que o comprador pode solicitar a devolução pelo app da Shopee em "Meus Pedidos > selecione esse pedido > Solicitar devolução". Depois diga que também vai conectar o comprador com o suporte da Shopee agora pelo chat. Resposta CURTA, humana e cuidadosa. NÃO comece com "Claro", "Perfeito" ou "Sem problema". NÃO use a palavra "reembolso" nem "estorno", mesmo se o comprador usar. NÃO peça código do pedido — temos acesso pelo painel. NÃO prometa prazo.',
    },
    {
      value: 'redirect_app',
      label: 'Pelo app',
      subtitle: 'Orienta abrir solicitação no app',
      emoji: '📱',
      instruction:
        'STANCE: peça desculpas pelo transtorno e oriente o comprador a abrir a solicitação direto pelo app da Shopee: "Meus Pedidos > selecione esse pedido > Solicitar devolução". Explique que, como o produto chegou quebrado/avariado, a Shopee analisa pelo fluxo correto de transporte/logística. Tom acolhedor mas SEM pedir código do pedido (já temos no painel). NÃO comece com "Claro", "Perfeito" ou "Sem problema". NÃO use a palavra "reembolso" nem "estorno".',
    },
    {
      value: 'redirect_apologetic',
      label: 'Desculpa + Shopee',
      subtitle: 'Pedido de desculpa + redirect',
      emoji: '💛',
      instruction:
        'STANCE: comece pedindo desculpa sincera pelo transtorno e mostre empatia real; se emojis estiverem permitidos, use no máximo 1 emoji triste. Explique que, quando o produto chega quebrado, isso envolve transporte/logística e o caminho correto é solicitar a devolução pelo app da Shopee em "Meus Pedidos > selecione esse pedido > Solicitar devolução"; se preferir, o comprador também pode falar com o suporte da Shopee. Diga que vai conectar com a Shopee agora. NÃO comece com "Claro", "Perfeito" ou "Sem problema". NÃO use a palavra "reembolso" nem "estorno". NÃO peça código do pedido. NÃO prometa prazos.',
    },
  ],

  confused: [
    {
      value: 'clarify',
      label: 'Esclarecer',
      subtitle: 'Pergunta o que precisa',
      emoji: '?',
      instruction:
        'STANCE: pergunte gentilmente o que ele gostaria de saber ou se houve algum problema. Responda como se estivesse retomando a conversa com calma.',
    },
    {
      value: 'about_product',
      label: 'Produto',
      subtitle: 'Pergunta sobre o item',
      emoji: '📦',
      instruction:
        'STANCE: assuma que é dúvida sobre produto e pergunte qual produto ou pedido ele tem em mente.',
    },
    {
      value: 'offer_help',
      label: 'Oferecer ajuda',
      subtitle: 'Lista opções de ajuda',
      emoji: '🤝',
      instruction:
        'STANCE: liste brevemente como pode ajudar (status do pedido, info do produto, troca, etc.) pra ele escolher.',
    },
  ],

  open_question: [
    {
      value: 'direct_answer',
      label: 'Direto',
      subtitle: 'Resposta objetiva',
      emoji: '✓',
      instruction:
        'STANCE: responda diretamente a pergunta com base no que sabemos do produto/loja. Evite rodeios.',
    },
    {
      value: 'clarifying',
      label: 'Clarificar',
      subtitle: 'Pede mais info',
      emoji: '?',
      instruction:
        'STANCE: peça uma clarificação curta antes de responder, pra dar resposta mais precisa.',
    },
    {
      value: 'recommend',
      label: 'Recomendar',
      subtitle: 'Sugere caminho',
      emoji: '✨',
      instruction:
        'STANCE: responda direto E sugira um produto/ação relacionada da loja como recomendação extra.',
    },
  ],

  fallback: [
    {
      value: 'main',
      label: 'Resposta',
      subtitle: 'Melhor resposta padrão',
      emoji: '✓',
      instruction:
        'STANCE: dê a melhor resposta possível pro contexto, soando natural e prestativo.',
    },
    {
      value: 'alt_angle',
      label: 'Outro ângulo',
      subtitle: 'Variação alternativa',
      emoji: '↪',
      instruction:
        'STANCE: responda com um ângulo diferente da resposta principal — mais curta, ou abordando outro aspecto da mensagem.',
    },
    {
      value: 'clarify',
      label: 'Pergunta',
      subtitle: 'Pede mais info',
      emoji: '?',
      instruction:
        'STANCE: peça uma clarificação ou mais detalhes pra responder com mais precisão.',
    },
  ],
};

export function getStancesForIntent(intent: Intent): readonly StanceMeta[] {
  return STANCES_BY_INTENT[intent];
}

const SELLER_DRAFT_STANCES: readonly StanceMeta[] = [
  {
    value: 'draft_natural',
    label: 'Natural',
    subtitle: 'rascunho',
    emoji: '✓',
    instruction: 'STANCE: transforme o rascunho em uma resposta natural e pronta para enviar.',
  },
  {
    value: 'draft_short',
    label: 'Clara',
    subtitle: 'rascunho',
    emoji: '✓',
    instruction:
      'STANCE: transforme o rascunho em uma resposta clara e objetiva. Se o assunto já estiver resolvido, faça fechamento simples; só mencione próximo passo quando ele existir no rascunho.',
  },
  {
    value: 'draft_warm',
    label: 'Acolhedora',
    subtitle: 'rascunho',
    emoji: '✓',
    instruction: 'STANCE: transforme o rascunho em uma resposta mais acolhedora, empática e próxima.',
  },
];

export const SELLER_DRAFT_REWRITE_FIDELITY = 0.35;

export function getSellerDraftStances(): readonly StanceMeta[] {
  return SELLER_DRAFT_STANCES;
}

function stanceInstruction(stanceMeta: StanceMeta): string {
  return stanceMeta.instruction;
}

function genderInstruction(gender: AttendantGender): string {
  if (gender === 'masculino') {
    return 'IDENTIDADE: você é um atendente HOMEM. Use concordância no masculino quando se referir a si próprio (ex: "fico atento", "estou aqui").';
  }
  if (gender === 'feminino') {
    return 'IDENTIDADE: você é uma atendente MULHER. Use concordância no feminino (ex: "fico atenta", "estou aqui").';
  }
  return '';
}

function sidebarPromptText(value: string): string {
  return value
    .replace(/\b(PRODUTO|PEDIDO|CUPOM|Atalho|TUDO|TODOS|Recomendado|Interesse do comprador)\b/gi, ' ')
    .replace(/\b(NÃO PAGO|NAO PAGO|PARA ENVIAR|A CAMINHO|COMPLETO|CANCELADO)\b/gi, ' ')
    .replace(/\bVisualizar Detalhes|Adicionar Nota|Avaliar agora|Enviar Pedido|Sugerir falar com a Shopee\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SIDEBAR);
}

function hasSellerDraft(customInstruction?: string): boolean {
  return !!customInstruction?.trim();
}

function sellerDraftMustKeep(customInstruction: string): string {
  const normalized = normalizeIntentText(customInstruction);
  const terms: string[] = [];
  const openedReturn =
    /\b(?:ja|j[aá]|abriu|aberta|aberto|pedido|solicita[cç][aã]o|solicitou)\b.{0,100}\bdevolu[cç][aã]o\b/.test(
      normalized,
    ) ||
    /\bdevolu[cç][aã]o\b.{0,100}\b(?:ja|j[aá]|abriu|aberta|aberto|pedido|solicita[cç][aã]o|solicitou)\b/.test(
      normalized,
    );
  const checks: Array<[RegExp, string]> = [
    [/\bcupom\b/, 'cupom'],
    [/\bpezinho\b/, 'pezinho'],
    [/\bgratis\b|\bgratuito\b|\bgratuita\b|\bsem custos?\b/, 'gratuidade/sem custo'],
    [/\bfrete\b/, 'frete'],
    [/\bshopee\b/, 'Shopee'],
    [/\bdevolucao\b/, 'devolução'],
    [/\bapp\b|\baplicativo\b/, 'app/aplicativo'],
    [/\b(unidades?|estoque|dispon[ií]vel|dispon[ií]veis|inclu[ií]mos|chegaram|voltou|voltaram)\b/, 'disponibilidade/novas unidades'],
    [/\b(fazer|finalizar|fechar|seguir)\b.{0,40}\b(pedido|compra)\b/, 'convite para fazer/finalizar pedido'],
    [/\bo que acha\b|\bpode ser\b|\btudo bem\b/, 'pergunta/validação com o comprador'],
    [/\b(?:ja|j[aá])\s+(?:foi\s+)?(?:enviado|enviada|despachado|despachada|postado|postada)\b|\b(?:foi\s+)?(?:enviado|enviada|despachado|despachada|postado|postada)\b.{0,40}\b(?:hoje|hj)\b|\b(?:enviamos|enviei|despachamos|despachei|postamos|postei)\b.{0,50}\b(?:hoje|hj|pedido|produto|item)?\b|\b(?:fizemos|realizamos|conclu[ií]mos|feito|realizado|conclu[ií]do)\b.{0,50}\b(?:envio|postagem|despacho)\b|\b(?:envio|postagem|despacho)\b.{0,50}\b(?:feito|realizado|conclu[ií]do|fizemos|realizamos|hoje|hj)\b|\b(?:pedido|produto)\b.{0,40}\b(?:ja|j[aá])\s+(?:foi\s+)?(?:enviado|enviada|despachado|despachada|postado|postada|saiu)\b/, 'envio já realizado'],
    [/\b(?:temos|tem|tenho|trabalhamos|dispon[ií]vel|dispon[ií]veis)\b.{0,80}\b(?:cor|cores|bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)\b|\b(?:cor|cores|bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)\b.{0,80}\b(?:temos|tem|tenho|trabalhamos|dispon[ií]vel|dispon[ií]veis)\b/, 'cor/variação disponível informada pelo vendedor'],
  ];
  for (const [pattern, label] of checks) {
    if (pattern.test(normalized)) terms.push(label);
  }
  if (openedReturn) terms.push('pedido/solicitação de devolução já aberto');
  return terms.length
    ? `ITENS DO RASCUNHO QUE DEVEM PERMANECER: ${terms.join(', ')}.`
    : '';
}

function sellerDraftClosingGuardrail(customInstruction: string): string {
  const normalized = normalizeIntentText(customInstruction);
  const couponReady =
    /\bcupom\b/.test(normalized) &&
    /\b(codigo|cod|criad[ao]?|criamos|criei|gerad[ao]?|geramos|resgatar|resgate)\b/.test(
      normalized,
    );
  if (!couponReady) return '';
  return [
    'FECHAMENTO SIMPLES PARA CUPOM JÁ CRIADO: se o rascunho já confirma cupom/código/resgate, não invente acompanhamento ativo.',
    'NÃO diga "te oriento no próximo passo", "ajudo com o próximo passo", "acompanho você", "usar direitinho" ou variações.',
    'Termine apenas com disponibilidade curta, por exemplo: "Se precisar de mais alguma coisa, estamos à disposição."',
  ].join(' ');
}

function sellerDraftInstruction(customInstruction: string): string {
  const mustKeep = sellerDraftMustKeep(customInstruction);
  const closingGuardrail = sellerDraftClosingGuardrail(customInstruction);
  return [
    'RASCUNHO DO VENDEDOR: trate o texto abaixo como a fonte factual principal e como a resposta que deve ser aprimorada.',
    `DIRETRIZ DE FIDELIDADE AO RASCUNHO (${Math.round(SELLER_DRAFT_REWRITE_FIDELITY * 100)}/100): mantenha MÉDIA aderência. Use a sugestão como base factual, mas reescreva livremente para ficar natural como atendimento humano.`,
    'TAREFA: aprimore de verdade a mensagem. Pode reorganizar, completar frases, corrigir português, suavizar tom, aumentar empatia, melhorar o pedido de desculpas, explicar um próximo passo real quando existir ou fechar com disponibilidade quando o rascunho já resolve o assunto. NÃO apenas copie ou parafraseie ao pé da letra.',
    'PRESERVAÇÃO OBRIGATÓRIA: mantenha a intenção, as condições e os fatos centrais do rascunho. Se o vendedor menciona cupom, gratuidade, frete pela Shopee, devolução sem custos, app da Shopee, disponibilidade ou pergunta "o que acha?", isso deve continuar na resposta.',
    'SE O RASCUNHO DISSER QUE O CLIENTE JÁ ABRIU PEDIDO/SOLICITAÇÃO DE DEVOLUÇÃO: a resposta final precisa dizer isso de forma natural ("vi que você já abriu a solicitação de devolução pelo app da Shopee"). NÃO peça foto/vídeo, NÃO volte para diagnóstico, NÃO diga "vou verificar" como se a devolução ainda não existisse e NÃO prometa "vou acompanhar/ficar atenta por aqui"; oriente acompanhar pelo app ou falar com o suporte da Shopee.',
    'SE O RASCUNHO DISSER QUE NOVAS UNIDADES FORAM INCLUÍDAS/CHEGARAM/ESTÃO DISPONÍVEIS: trate como disponibilidade atual. Convide o cliente a fazer/finalizar o pedido com naturalidade. NÃO transforme isso em "vou avisar quando atualizar", "fico de olho", "deixo por dentro" ou acompanhamento futuro.',
    'SE O RASCUNHO DISSER QUE TEMOS UMA COR/VARIAÇÃO ESPECÍFICA: preserve a cor do rascunho como verdade da loja. Se o comprador pediu outra cor, responda com naturalidade que essa outra não temos/no momento não aparece disponível, mas temos a cor informada pelo vendedor. NÃO diga que vamos separar a cor pedida pelo comprador se o rascunho trouxe outra cor.',
    'SE O RASCUNHO DISSER QUE O PEDIDO/PRODUTO JÁ FOI ENVIADO, ENVIAMOS HOJE, FIZEMOS O ENVIO HOJE, POSTAMOS OU DESPACHAMOS: preserve isso como fato concluído. A resposta final deve dizer que já foi enviado/que o envio foi feito hoje, de forma natural. NÃO transforme em "vamos separar", "vou priorizar", "vou tentar enviar hoje", "vou deixar preparado" ou qualquer ação futura. Se o comprador pediu cor/quantidade depois disso, NÃO diga que a preferência ficou registrada e NÃO fale em alterar/mudar pedido; apenas confirme que já foi enviado e feche com disponibilidade.',
    'POLÍTICA DE DEVOLUÇÃO: nunca mencione "reembolso" nem "estorno" na resposta final. Se o rascunho ou o cliente usar essa palavra, converta para "pedido/solicitação de devolução pelo app da Shopee" ou "suporte da Shopee".',
    mustKeep,
    closingGuardrail,
    'PODE MELHORAR: se o rascunho estiver seco, acrescente uma abertura natural, um pedido de desculpas melhor, reconhecimento específico do problema do cliente e uma frase de cuidado. Se houver erro da loja, assuma com cuidado e evite soar defensivo.',
    'NÃO PRESERVE RUÍDO: não copie estrutura ruim, vírgulas estranhas, frases duras ou começo robótico como "Vimos que..." se isso soar frio. Transforme em fala de atendente experiente.',
    'NÃO ENFRAQUEÇA: não transforme uma afirmação/oferta do vendedor em "vou verificar", não peça confirmação de algo que o rascunho já afirma e não troque a solução proposta por outro caminho.',
    'NÃO ACRESCENTE: não adicione produto, peça, item avulso, link, cupom, desconto, devolução, reembolso, frete, foto, prazo, disponibilidade ou orientação técnica que não esteja no rascunho ou no contexto visível.',
    'LINKS: se o vendedor disse que vai enviar um link mas não colou uma URL, escreva só que vai enviar o link; nunca invente URL.',
    `Rascunho do vendedor: "${customInstruction.trim()}"`,
  ]
    .filter(Boolean)
    .join(' ');
}

function sellerDraftStanceInstruction(stance: StanceMeta, index: number): string {
  const variants = [
    'faça uma versão natural e bem escrita, com abertura humana, reconhecimento do contexto e fluxo de conversa. Melhore além de trocar palavras.',
    'faça uma versão clara e objetiva, corrigindo a frase e deixando o fechamento ou próximo passo real fácil de entender. Pode ser curta, mas não seca.',
    'faça uma versão mais acolhedora, com empatia/pedido de desculpas mais forte quando couber, validação do incômodo e tom próximo.',
  ];
  return `- key: "${stance.value}" — ${variants[index] ?? variants[0]} Preserve intenção e fatos centrais, mas melhore tom, clareza e relacionamento. Não invente acompanhamento ou próximo passo que o rascunho não pediu.`;
}

function smartPlannerContract(args: {
  intent?: Intent;
  customMode: boolean;
  stances: readonly StanceMeta[];
}): string {
  const stanceKeys = args.stances.map((stance) => stance.value).join(', ');
  return [
    'MÉTODO OBRIGATÓRIO — PLANO DE ATENDIMENTO ANTES DE ESCREVER:',
    'Antes de escrever as respostas, faça uma análise estruturada e use a análise como fonte principal. O intent detectado pelo código é só uma pista fraca; a ÚLTIMA mensagem real do comprador manda mais que qualquer regex ou stance.',
    'Classifique mentalmente a situação em uma destas ações: greeting, thanks_close, acknowledgement_close, delivered_positive_close, order_preference, payment_followup, product_question, product_card_only, product_usage, binary_product_feature_question, complaint_store_solution, logistics_support, return_or_broken_transport, needs_clarification.',
    'Extraia fatos obrigatórios: produto/assunto atual, pedido/status, cor/variação/quantidade citada, problema declarado, pedido explícito do comprador e próximo passo seguro.',
    'Liste assuntos proibidos para este caso: não fale de Shopee/logística se o comprador só avisou que entregou; não fale de devolução se é só atraso; não peça confirmação de cor/variação já dita; não venda se ele só quer confirmar pedido; não invente estoque/link/cupom/prazo.',
    'Se a instrução de stance conflitar com a última mensagem ou com o plano, preserve apenas a key para a UI e escreva a resposta correta pelo plano.',
    'CASOS-ÂNCORA:',
    '- Comprador: "o meu pedido foi entregue hj" => ação delivered_positive_close. Responda "Que bom que chegou", agradeça o aviso e feche com disponibilidade. Proibido rastreio, transportadora, suporte Shopee, devolução.',
    '- Comprador: "não recebi / deu baixa sem entregar / entrega atrasada" => ação logistics_support. Peça desculpa, diga que a loja não tem contato direto com a transportadora, oriente rastrear no app e diga que vai enviar o botão do suporte da Shopee.',
    '- Pedido com status "A Enviar" e comprador pergunta "Demora ainda despachar?" ou pede envio rápido => ação order_preference/pré-despacho. Responda sobre verificar/priorizar separação e envio pela loja. Proibido rastreio, transportadora, suporte Shopee e devolução.',
    '- Comprador: "confirma a cor cinza, se não tiver me avisa, não mandar aleatória" => ação order_preference. Confirme com ação concreta: vamos separar/enviar/seguir a cor pedida/cinza e, se houver qualquer problema com essa cor, avisaremos antes de enviar. Proibido responder só "vou considerar/anotar" e proibido pedir para confirmar a cor de novo.',
    '- Histórico: atendente já disse "no branco não temos, temos bege" e comprador respondeu "estava querendo branco" => NÃO prometa branco. Responda que infelizmente branco não temos mesmo no momento e ofereça ajuda com outra opção.',
    '- Comprador: "você vende essa haste igual desse produto?" com card/produto visível => ação product_usage. A peça já foi identificada como haste; não peça confirmação de qual peça é. Diga que vai verificar/enviar o link correto da haste/peça.',
    '- Comprador: "o prato é fixo ou separado?" ou pergunta sim/não sobre característica física do produto => ação binary_product_feature_question. Gere 3 alternativas: uma confirmando, uma negando e uma neutra dizendo que vai verificar com a equipe.',
    '- Comprador só mandou produto/card sem texto => ação product_card_only. Pergunte o que ele quer confirmar sobre o produto de forma natural, variando estrutura entre as 3 opções. Proibido confirmar estoque/disponibilidade.',
    '- Comprador agradeceu ou disse "ok/deu certo" => ação de fechamento. Responda curto, sem retomar produto/pedido/suporte.',
    'O JSON final deve incluir um campo "plan" resumindo essa análise e um array "stances". O campo "plan" é para auditoria; os textos em "stances" devem seguir o plano.',
    `Keys esperadas para stances: ${stanceKeys}.`,
    args.customMode
      ? 'Como há rascunho do vendedor, o plano deve tratar o rascunho como fonte factual principal, mas ainda precisa validar se ele condiz com a última mensagem.'
      : `Intent heurístico recebido: ${args.intent ?? 'fallback'}. Use só como pista; corrija mentalmente se a última mensagem indicar outra ação.`,
  ].join('\n');
}

function situationGuidance(intent: Intent | undefined, shortProductName: string): string[] {
  const item = shortProductName || 'o produto';
  switch (intent) {
    case 'product_card_only':
      return [
        `SITUAÇÃO: o comprador só enviou/selecionou ${item}, sem pergunta escrita. Não tente adivinhar a dúvida, não descreva preço/prazo/estoque/disponibilidade/catálogo/variação/boa saída e não faça venda forçada.`,
        'SE HOUVER PEDIDO VISÍVEL: trate como pedido aberto, não como comprador "olhando" produto. Use "pedido" de forma neutra e pergunte o que ele precisa confirmar sobre o pedido.',
        `PADRÃO ESPERADO: cumprimente se for a primeira resposta humana, mencione ${item} de forma curta e termine com uma pergunta aberta. Cada opção deve perguntar de um jeito diferente: direta, menu de ajuda e acolhedora.`,
        'REGRA DE TÍTULO: palavras do nome do produto, como rodinha, pezinho, pratinho, cesto, tampa, haste, gancho ou suporte, NÃO são dúvida do comprador. Só fale de uma peça específica se o comprador escreveu essa peça em uma mensagem real.',
        'EVITE REPETIÇÃO: não termine todas as respostas com "que eu te ajudo" nem repita "qual dúvida surgiu" em todas. Use finais naturais como "me fala que eu vejo certinho", "o que você quer confirmar?" ou "pode me mandar sua dúvida".',
        'FRASES PROIBIDAS NESTE CASO: "olhando", "chamou atenção", "qual ponto", "por onde quer começar", "sem complicar", "forma bem direta", "fico por aqui pra te ajudar". Elas soam artificiais no chat.',
        'ABERTURA PROIBIDA NESTE CASO: não comece com "Claro", "Perfeito", "Entendi", "Certo" ou "Sem problema", porque o comprador ainda não pediu nada para você concordar. Comece com saudação ou com ajuda direta.',
      ];
    case 'greeting':
      return [
        'SITUAÇÃO: o comprador apenas cumprimentou. Responda de volta com calor humano e abra espaço para ele dizer o que precisa; não empurre produto nem solução que ele não pediu.',
      ];
    case 'gratitude':
      return [
        'SITUAÇÃO: o comprador apenas agradeceu ou agradeceu e confirmou que deu certo. É fechamento de conversa, não oportunidade de venda.',
        'REGRA DE AGRADECIMENTO: responda curto e natural com variações de "De nada", "Imagina", "Por nada" ou "Amém" quando houver bênção, e finalize com disponibilidade para ajudar se precisar.',
        'SE DISSE "DEU CERTO": diga que fica feliz que resolveu/deu certo, sem retomar detalhes do caso.',
        'PROIBIDO NESTE CASO: não mencione produto, cupom, pedido, estoque, preço, compra, venda, prazo ou qualquer detalhe anterior. Não faça pergunta nova.',
      ];
    case 'acknowledgement':
      return [
        'SITUAÇÃO: o comprador respondeu apenas uma confirmação curta, como "Ok", "Certo", "Tá bom" ou "Combinado". É fechamento de conversa.',
        'REGRA DE CONFIRMAÇÃO CURTA: responda de forma breve e cordial, sem abrir novo assunto. Exemplos de estilo: "Perfeito, qualquer coisa estamos à disposição." ou "Combinado, seguimos à disposição."',
        'PROIBIDO NESTE CASO: não mencione entrega, rastreio, transportadora, Shopee, suporte, pedido, produto, cupom, preço ou qualquer detalhe anterior. Não faça pergunta nova.',
      ];
    case 'order_delivered_confirmation':
      return [
        'SITUAÇÃO: o comprador avisou que o pedido foi entregue/chegou OU elogiou a compra/produto. Se ele NÃO disse que falta receber, é fechamento positivo, não problema de logística.',
        'REGRA DE FEEDBACK POSITIVO: quando ele diz "Gostei muito da minha compra", "muito bom" ou parecido, responda ao elogio sem citar produto específico. Exemplo de estilo: "Que bom saber disso! Fico muito feliz que tenha gostado. Se precisar de algo mais, estou por aqui."',
        'PROIBIDO NESTE CASO: não cite nome/categoria de produto, não oriente rastreio, não fale com suporte da Shopee, não mencione transportadora, não sugira devolução, não peça para confirmar se recebeu e não reabra hipótese de problema/defeito no produto.',
      ];
    case 'complaint':
      return [
        'SITUAÇÃO CRÍTICA: o comprador relatou problema/reclamação. Ele precisa sentir que foi ouvido.',
        'REGRA DE RECLAMAÇÃO: reconheça o problema específico em linguagem natural, peça desculpas quando couber e dê um próximo passo seguro. NUNCA responda com "agradecemos seu feedback" ou texto frio de avaliação.',
      ];
    case 'delivery_issue':
      return [
        'SITUAÇÃO: atraso, demora, rastreio, entrega ou logística do pedido. Isso NÃO é devolução.',
        'REGRA DE ATRASO: peça desculpas pelo incômodo, reconheça que esperar além do previsto é chato e oriente acompanhar pelo app da Shopee em "Meus Pedidos > selecione esse pedido > Ver detalhes/Rastrear entrega".',
        'REGRA DE BAIXA SEM ENTREGA: se o comprador diz que o entregador deu baixa/concluiu como entregue sem entregar, NÃO peça para ele explicar de novo. Reconheça exatamente isso e direcione para rastreio/suporte da Shopee.',
        'REGRA DE TRANSPORTADORA: explique que a loja não tem contato direto com a transportadora e não consegue alterar rota/prazo em tempo real.',
        'REGRA DE SUPORTE: diga que vai enviar abaixo o botão de contato direto com o suporte da Shopee, para eles verificarem a logística/rastreio do pedido.',
        'PROIBIDO NESTE CASO: não fale em devolução, não fale em reembolso/estorno e não use "Solicitar devolução" quando o comprador só reclamou de atraso/demora na entrega.',
      ];
    case 'shopee_redirect':
      return [
        'SITUAÇÃO: problema de devolução ou produto que chegou quebrado/avariado com pedido de devolução. Seja acolhedor, explique com cuidado o caminho pela Shopee e evite jogar a responsabilidade de forma seca.',
        'REGRA DE AVARIA/TRANSPORTE: quando o produto chegou quebrado, trate como problema de transporte/logística. Peça desculpas pelo transtorno, valide a chateação do comprador e encaminhe para pedido de devolução pelo app ou suporte da Shopee.',
        'REGRA DO APP: todas as 3 respostas de devolução/avaria devem mencionar explicitamente que o cliente pode solicitar a devolução pelo app da Shopee. Prefira o caminho: "Meus Pedidos > selecione esse pedido > Solicitar devolução".',
        'ABERTURA PROIBIDA: em devolução/avaria, não comece com "Claro", "Perfeito" ou "Sem problema"; isso soa inadequado diante de reclamação/dano. Comece com "Sinto muito", "Poxa, sinto muito" ou "Entendi, sinto muito".',
        'PALAVRA PROIBIDA NA RESPOSTA FINAL: não use "reembolso" nem "estorno", mesmo que o comprador peça. Use "pedido de devolução", "solicitação de devolução pelo app da Shopee" ou "suporte da Shopee".',
      ];
    case 'product_usage':
    case 'specs_question':
      return [
        'SITUAÇÃO: dúvida de uso, montagem, peça, compatibilidade ou especificação. Responda só com informação visível/confirmada; se faltar dado técnico, diga que vai verificar para não passar orientação errada.',
        'REGRA DE PEÇA JÁ NOMEADA: se o comprador escreveu haste, gancho, rodinha, pezinho, pratinho, tampa ou outra peça, essa peça já está identificada. Não peça para confirmar "qual peça/parte"; responda usando a peça e o produto visível.',
        'EXEMPLO: "você vende essa haste igual desse produto?" com card do produto => diga que vai verificar/enviar o link correto da haste/peça desse produto. Não pergunte se é a haste/gancho do próprio produto.',
      ];
    case 'yes_no_question':
      return [
        'SITUAÇÃO: pergunta de sim/não sobre característica do produto. Não gere 3 respostas todas neutras; o vendedor precisa de opções de decisão.',
        'PADRÃO ESPERADO: opção 1 confirma como se a resposta fosse SIM, opção 2 nega educadamente como se a resposta fosse NÃO, opção 3 é neutra e diz que vai verificar com a equipe/anúncio para passar a informação correta.',
        'PROIBIDO NESTE CASO: não pedir foto, não perguntar de novo a mesma coisa, não vender outro produto e não transformar todas as opções em "vou verificar".',
      ];
    case 'open_question':
      return [
        'SITUAÇÃO: pergunta concreta do comprador. Responda exatamente o que ele perguntou, com contexto suficiente para ajudar na decisão, e ofereça um próximo passo útil sem inventar dados.',
      ];
    case 'repeat_customer':
      return [
        'SITUAÇÃO: comprador recorrente ou aguardando retorno. Reconheça a continuidade da conversa e a recorrência; não trate como início genérico.',
      ];
    case 'payment_confirmation':
      return [
        'SITUAÇÃO: comprador informou que já fez pagamento. A resposta deve acompanhar pagamento/pedido, não vender o produto de novo.',
        'REGRA DE PAGAMENTO: agradeça o aviso, explique que a Shopee processa/valida o pagamento e diga que vai conferir/acompanhar no sistema. NÃO diga que o produto está disponível, NÃO fale de catálogo/estoque e NÃO peça código do pedido.',
        'REGRA DE PAPEL: fale como vendedor respondendo a um pedido já aberto. Nunca escreva frases que invertam os papéis, como "vi que você gostou", "quer finalizar a compra?" ou qualquer texto de prospecção da loja para o cliente.',
      ];
    case 'order_preference':
      return [
        'SITUAÇÃO: o comprador está definindo como quer o pedido/envio: cor, variação, quantidade ou pedido para enviar hoje. Responda como loja operacional, não como dúvida de produto.',
        'REGRA DE PREFERÊNCIA: use exatamente os dados que ele já deu. Se disse "2 pretas", responda sobre separar/enviar 2 unidades pretas; não pergunte qual dúvida ele tem.',
        'REGRA DE ENVIO URGENTE: se ele pediu "pode enviar hoje/hj", "enviar mais rápido", "urgente" ou "quanto antes", diga que vai priorizar/separar para o envio, com ressalva curta caso haja impedimento. Não prometa prazo absoluto se não estiver confirmado.',
        'REGRA DE PRÉ-DESPACHO: se o pedido está "A Enviar" e ele pergunta se ainda demora para despachar/enviar, responda como loja verificando separação/despacho. Não trate como atraso de transporte.',
        'PROIBIDO NESTE CASO: não classifique como produto sem pergunta, não responda "me fala o que quer confirmar", não fale de medidas/uso, não peça confirmação da cor/quantidade já informada, não fale de rastreio, transportadora, suporte da Shopee ou devolução.',
      ];
    case 'image_only':
      return [
        'SITUAÇÃO: o comprador enviou imagem sem texto claro. Agradeça/acuse recebimento e peça uma descrição curta do que ele quer resolver; não adivinhe o conteúdo da imagem.',
      ];
    case 'confused':
    case 'fallback':
    default:
      return [
        'SITUAÇÃO: contexto ambíguo. Leia o histórico antes de responder; se faltar informação, faça uma pergunta específica em vez de uma pergunta genérica.',
      ];
  }
}

function variationGuidance(profile?: string): string[] {
  if (!profile) return [];
  return [
    `VARIAÇÃO DESTA GERAÇÃO: ${profile}`,
    'Use essa variação como direção de escrita desta rodada. Se o vendedor clicar em regenerar, a nova rodada deve mudar abertura, ritmo e fechamento sem perder os fatos.',
    'Não repita a mesma frase-base das sugestões anteriores da conversa. Evite repetir "que eu te ajudo", "fico à disposição" ou "posso te ajudar" em mais de uma opção.',
  ];
}

export function buildPromptMessages({
  scraped,
  product,
  order,
  customInstruction,
  stance,
  intent,
  gender = 'neutro',
  length,
  useEmojis = false,
  now,
  variationProfile,
}: BuildArgs): Array<{ role: MessageRole; content: string }> {
  const out: Array<{ role: MessageRole; content: string }> = [];
  const date = now ?? new Date();
  const greeting = getGreeting(date);
  const isFirst = isFirstHumanSellerReply(scraped);
  const recentSubjectProduct = conversationSubjectProduct(scraped, product, order);
  const contextProduct = recentSubjectProduct ?? product;
  const shortProductName = productShortMention(contextProduct, recentSubjectProduct ? null : order);
  const orderMatchesActiveProduct = titlesLookRelated(product?.title, order?.item?.title);
  const recentSubjectDiffersFromHeader =
    !!recentSubjectProduct?.title && !!product?.title && !titlesLookRelated(recentSubjectProduct.title, product.title);

  // ---- Behavioral context (as a leading user message) --------------------
  const behaviour: string[] = [];

  // Voice / persona — keep this FIRST so it sets the tone for everything.
  behaviour.push(
    'PERSONA: você é atendente humano experiente da loja. Responda como pessoa real conversando, NÃO como bot. Linguagem natural brasileira (use "vc" só se o comprador usar; se ele escreve formal, mantém formal). Mostre atenção ao que ele disse. Excelência no atendimento: empático, prestativo, soluciona ou dá próximo passo claro. Evite jargão corporativo, frases prontas, "estamos à disposição", "agradecemos seu contato". Soa robótico.',
  );

  if (intent === 'gratitude') {
    behaviour.push(
      'FECHAMENTO: o comprador agradeceu. Não abra nova venda, não retome produto/cupom/pedido e não dê nova saudação. Responda como fechamento curto e humano.',
    );
  } else if (intent === 'acknowledgement') {
    behaviour.push(
      'FECHAMENTO: o comprador só confirmou com "Ok/Certo/Tá bom". Não abra nova venda, não retome produto/entrega/pedido e não dê nova saudação. Uma frase curta basta.',
    );
  } else if (intent === 'order_delivered_confirmation') {
    behaviour.push(
      'FECHAMENTO POSITIVO: o comprador avisou que o pedido foi entregue/chegou ou elogiou a compra. Não dê nova saudação formal, não trate como atraso e não envie para Shopee. Responda com alívio/alegria e disponibilidade curta. Não cite produto específico neste fechamento.',
    );
  } else if (isFirst) {
    behaviour.push(
      `1ª resposta humana — comece com uma saudação curta como "Olá, ${greeting}!" ou "Oi, ${greeting}!". Não comece seco com "Me fala..." ou "Posso te ajudar..." sem saudação.`,
    );
  } else if (intent === 'product_card_only') {
    behaviour.push(
      order
        ? 'Conversa em andamento com pedido/produto sem pergunta escrita — não diga que o comprador está "olhando" o produto e não escolha peça do título como dúvida. Trate como pedido aberto e pergunte de forma neutra o que ele precisa confirmar sobre o pedido.'
        : 'Conversa em andamento com produto sem pergunta — não repita saudação formal, mas também NÃO comece com "Claro", "Entendi", "Perfeito", "Certo" ou "Sem problema". O comprador ainda não pediu nada para você concordar; comece perguntando a dúvida ou oferecendo ajuda direta.',
    );
  } else {
    behaviour.push(
      'Conversa em andamento — não repita saudação formal tipo "olá/oi/boa tarde". Para não soar seco, comece com um conector natural quando couber: "Entendi", "Claro", "Perfeito" ou "Sem problema".',
    );
  }
  behaviour.push('NÃO cite o nome do comprador. Trate como "você".');
  behaviour.push(
    'NÃO peça número/código do pedido — temos acesso direto pelo painel da Shopee. Se precisar de info do pedido, consulte o contexto em vez de pedir.',
  );
  behaviour.push(
    'LINKS: nunca invente URL, slug, código ou link de produto. Só inclua link literal se ele apareceu no contexto ou na instrução do vendedor.',
  );
  behaviour.push(
    'NATURALIDADE: escreva como atendente de chat, com frases simples, humanas e próximas. A resposta precisa parecer escrita por uma pessoa atenciosa, não por automação. Evite termos internos como "card", rótulos técnicos sobre o item, "última mensagem", "contexto" ou nomes longos colados. Evite imperativos secos como "Diga", listas com dois-pontos, abreviações tipo "p/" e frases truncadas tipo "qual é o que"; prefira "me fala", "te ajudo", "claro" e perguntas diretas. Se precisar mencionar o item, use "esse produto" ou um nome curto.',
  );
  behaviour.push(
    'ESTRUTURA DE CHAT: não envie só uma pergunta isolada. Faça 2 movimentos em uma mensagem curta: (1) abertura/conector humano, (2) reconhecimento do contexto com produto ou dúvida + próximo passo claro. Uma pergunta por vez.',
  );
  behaviour.push(
    'PADRÃO DE ATENDIMENTO: respostas boas têm escuta ativa, contexto específico e próximo passo. Não basta trocar palavras; a mensagem precisa soar como atendimento humano da loja.',
  );
  if (
    shortProductName &&
    intent !== 'gratitude' &&
    intent !== 'acknowledgement' &&
    intent !== 'order_delivered_confirmation'
  ) {
    behaviour.push(
      `PERSONALIZAÇÃO: o cliente está vendo ${shortProductName}. Use esse nome curto uma vez quando soar natural, especialmente em vez de "esse produto". Exemplo: "sobre ${shortProductName}". Não use o título completo do anúncio.`,
    );
  }
  if (recentSubjectProduct?.title) {
    behaviour.push(
      `ASSUNTO RECENTE: a conversa passou a tratar de "${recentSubjectProduct.title}". Use esse assunto recente para interpretar a dúvida atual.`,
    );
    if (recentSubjectDiffersFromHeader) {
      behaviour.push(
        'ATENÇÃO DE CONTEXTO: o produto do topo da conversa é anterior. Não responda como se a dúvida atual ainda fosse sobre ele quando o histórico recente fala da peça/link enviado depois.',
      );
    }
  }
  const recentBuyerText = scraped
    .filter((m) => m.role === 'buyer')
    .slice(-4)
    .map((m) => buyerTypedTextForPromptFacts(m.text, !!contextProduct || !!order))
    .join(' ');
  const knownBuyerFacts = extractKnownBuyerFacts(scraped);
  if (knownBuyerFacts.parts.length) {
    behaviour.push(
      `DADO INFORMADO PELO COMPRADOR: peça mencionada: ${[
        ...new Set(knownBuyerFacts.parts),
      ].join(', ')}. NÃO pergunte "qual parte/peça" se essa informação já basta; use a peça citada e peça foto só se precisar avaliar encaixe/modelo.`,
    );
  }
  if (knownBuyerFacts.colors.length) {
    behaviour.push(
      `DADO INFORMADO PELO COMPRADOR: cor/variação mencionada: ${knownBuyerFacts.colors.join(', ')}. NÃO peça para confirmar essa mesma cor/variação; use essa informação.`,
    );
  }
  const productAndBuyerContext = normalizeIntentText(
    [product?.title, order?.item?.title, recentBuyerText].filter(Boolean).join(' '),
  );
  if (
    /anti[-\s]?dengue/.test(productAndBuyerContext) &&
    /\bpratinhos?\b|\bpratos?\b/.test(productAndBuyerContext) &&
    /\bdentro\b|\bembaixo\b|\busando\b|\busar\b/.test(productAndBuyerContext)
  ) {
    behaviour.push(
      'ORIENTAÇÃO CONHECIDA DO PRODUTO: em vasos/floreiras com prato ou pratinho anti-dengue, o pratinho fica embaixo do vaso, não dentro dele, salvo se houver instrução oficial diferente no contexto. Se falar de peça avulsa sem link no contexto, diga que vai verificar/enviar o link, sem inventar URL.',
    );
  }
  if (/\b(aguardo|fico no aguardo|retorno|retornar|retorna)\b/i.test(recentBuyerText)) {
    behaviour.push(
      'CONTEXTO DE RETORNO: o comprador indicou que está aguardando retorno. Não responda como se fosse início genérico; reconheça a espera e dê um próximo passo claro.',
    );
  }
  if (intent === 'repeat_customer') {
    behaviour.push(
      'INTENT RECOMPRA/RETORNO: se as mensagens atuais não explicam qual problema está pendente, NÃO invente peça, defeito, trinca, montagem ou assunto. Agradeça a recorrência e diga que vai checar o retorno pendente de forma neutra.',
    );
  }
  const latestTypedTurn = currentBuyerTurnText(scraped, !!contextProduct || !!order);
  const lastBuyer = [...scraped].reverse().find((m) => m.role === 'buyer');
  const focusText = latestTypedTurn || lastBuyer?.text || '';
  if (latestTypedTurn && lastBuyer?.text && latestTypedTurn !== lastBuyer.text) {
    behaviour.push(
      `TURNO ATUAL DO COMPRADOR: "${latestTypedTurn.slice(0, 700)}". Interprete as bolhas recentes juntas; a última bolha isolada pode ser só complemento de cor, quantidade, prazo ou preferência.`,
    );
  }
  if (focusText) {
    behaviour.push(
      `FOCO: ${describeLastBuyerForPrompt(focusText)}. Se a resposta não tratar essa dúvida/problema principal, está errada.`,
    );
  }
  if (hasSellerDraft(customInstruction)) {
    behaviour.push(
      'DADOS: use histórico, produto, sidebar e principalmente o rascunho do vendedor. O rascunho é a fonte de fatos novos. NÃO importe assunto de outro produto/conversa e NÃO use exemplo aprendido para acrescentar conteúdo.',
    );
  } else {
    behaviour.push(
      'DADOS: use somente o histórico, produto e sidebar fornecidos. NÃO invente produto complementar, cupom, desconto, medida, material, peça avulsa, prazo ou disponibilidade. Quando faltar dado, diga que vai verificar ou peça só o detalhe mínimo necessário.',
    );
  }

  // Emoji policy
  if (useEmojis) {
    behaviour.push('EMOJIS: pode usar 1-2 emojis naturais quando agregar (😊 👍 🙌). Não force.');
  } else {
    behaviour.push('EMOJIS: NÃO use emojis nem emoticons. Texto puro.');
  }

  if (length) behaviour.push(lengthInstruction(length));
  const genderInst = genderInstruction(gender);
  if (genderInst) behaviour.push(genderInst);

  // Intent-aware guardrail — prevents the model from defaulting to "não temos"
  // when it has no evidence of stock-out (the original product-card bug).
  if (intent) {
    behaviour.push(
      `INTENT: a mensagem do comprador foi classificada como "${intent}". Adapte o tom à categoria. NÃO invente indisponibilidade — se o histórico não confirma falta de estoque, NÃO diga "não temos".`,
    );
    behaviour.push(...situationGuidance(intent, shortProductName));
  }
  behaviour.push(...variationGuidance(variationProfile));

  if (stance) behaviour.push(stanceInstruction(stance));

  // ---- Static context (produto, sidebar) --------------------------------
  const factual: string[] = [];
  if (recentSubjectProduct?.title) {
    factual.push(`Assunto mais recente da conversa: ${recentSubjectProduct.title}`);
  }
  if (product?.title) {
    factual.push(
      recentSubjectDiffersFromHeader
        ? `Produto do topo da conversa: ${product.title}`
        : `Produto ativo da conversa: ${product.title}`,
    );
    if (!recentSubjectProduct?.title && order?.item?.title && !orderMatchesActiveProduct) {
      behaviour.push(
        'ATENÇÃO: a sidebar/pedido parece mencionar outro produto. Ignore esse nome divergente; responda sobre o produto ativo da conversa.',
      );
    }
  } else if (order?.item?.title) {
    factual.push(`Produto do pedido: ${order.item.title}`);
  }
  if (shortProductName) {
    factual.push(`Nome curto para falar do produto: ${shortProductName}`);
  }
  if (order?.text && (!product?.title || orderMatchesActiveProduct)) {
    const sidebarText = sidebarPromptText(order.text);
    if (sidebarText) factual.push(`Sidebar: ${sidebarText}`);
  }
  if (order?.facts?.length && (!product?.title || orderMatchesActiveProduct)) {
    factual.push(`Fatos confirmados do pedido: ${order.facts.join(' ')}`);
  }
  if (order?.item?.variant && (!product?.title || orderMatchesActiveProduct)) {
    behaviour.push(
      `DADO CONFIRMADO DO PEDIDO: a variação/cor comprada é "${order.item.variant}". NÃO peça para o comprador confirmar essa cor/variação novamente.`,
    );
  }
  if (order?.item?.quantity && (!product?.title || orderMatchesActiveProduct)) {
    behaviour.push(
      `DADO CONFIRMADO DO PEDIDO: quantidade comprada ${order.item.quantity}. NÃO peça para confirmar quantidade se a dúvida não exigir.`,
    );
  }
  if (order?.status && /\b(a pagar|nao pago|não pago|aguardando pagamento)\b/i.test(order.status)) {
    behaviour.push(
      'CONTEXTO DE PEDIDO PENDENTE: existe um pedido já aberto com status de pagamento pendente. Responda como acompanhamento desse pedido, não como abordagem comercial nova. NÃO escreva "vi que você gostou", "quer finalizar a compra?" ou outra frase que inverta os papéis comprador/vendedor.',
    );
  }

  if (behaviour.length > 0 || factual.length > 0) {
    out.push({
      role: 'user',
      content:
        behaviour.join(' | ') +
        (factual.length ? '\n' + factual.join(' | ') : ''),
    });
  }

  // ---- Conversation history (alternated user/assistant) ------------------
  const sliced = scraped.slice(-MAX_MSGS);
  for (const m of sliced) {
    const text = conversationHistoryTextForPrompt(m, !!contextProduct || !!order);
    if (!text) continue;
    out.push({
      role: m.role === 'buyer' ? 'user' : 'assistant',
      content: text,
    });
  }

  // ---- User's own custom hint (final user note) --------------------------
  if (customInstruction && customInstruction.trim()) {
    out.push({
      role: 'user',
      content: sellerDraftInstruction(customInstruction),
    });
  }

  // ---- Edge case: nothing to send -> seed greeting prompt -----------------
  if (out.length === 0) {
    out.push({
      role: 'user',
      content:
        '(comprador ainda não enviou mensagem — gere uma saudação inicial cordial)',
    });
  }

  return out;
}

/**
 * Compute a stable signature for the conversation — used to dedupe
 * regeneration of suggestions when nothing changed.
 */
export function conversationKey(scraped: ScrapedMessage[]): string {
  const lastBuyer = [...scraped].reverse().find((message) => message.role === 'buyer');
  const target = lastBuyer ?? scraped[scraped.length - 1];
  const turnText = currentBuyerTurnText(scraped, true);
  const text = (turnText || target?.text || '').replace(/\s+/g, ' ').trim().slice(0, 360);
  const productTitle = (target?.productTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const images = target?.images?.slice(0, 3).join(',') ?? '';
  return `${target?.role ?? ''}|${target?.kind ?? 'text'}|${target?.fingerprint ?? ''}|${text}|${productTitle}|${images}`;
}

function normalizeKeyPart(value: unknown, max = 160): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function visibleContextKey(
  product: ScrapedProduct | null,
  order: ScrapedOrder | null,
): string {
  const orderMatchesActiveProduct = titlesLookRelated(product?.title, order?.item?.title);
  return [
    normalizeKeyPart(product?.title || order?.item?.title),
    normalizeKeyPart(!product?.title || orderMatchesActiveProduct ? order?.item?.variant : '', 80),
    normalizeKeyPart(!product?.title || orderMatchesActiveProduct ? order?.item?.sku : '', 80),
    normalizeKeyPart(!product?.title || orderMatchesActiveProduct ? order?.item?.quantity : '', 20),
    normalizeKeyPart(!product?.title || orderMatchesActiveProduct ? order?.item?.price : '', 60),
    normalizeKeyPart(!product?.title || orderMatchesActiveProduct ? order?.status : '', 80),
    normalizeKeyPart(product?.desc, 220),
  ].join('|');
}

export function suggestionKey(
  scraped: ScrapedMessage[],
  product: ScrapedProduct | null,
  order: ScrapedOrder | null,
): string {
  const subject = conversationSubjectProduct(scraped, product, order);
  return `${conversationKey(scraped)}|topic:${normalizeKeyPart(subject?.title)}|ctx:${visibleContextKey(product, order)}`;
}

/**
 * Build a SINGLE-CALL batch prompt that asks the model to return all 3
 * stance variations as JSON in one shot. Cuts:
 *   - Latency 3x (one network round-trip + one inference vs three parallel)
 *   - Cost 3x (one credit charge instead of three)
 *
 * The model is instructed to return EXACTLY:
 *   {"stances":[{"key":"<stance>","text":"<reply>"}, ...]}
 * which we parse client-side. If parsing fails we fall back to the raw
 * content as a single suggestion.
 */
export function buildBatchPromptMessages(
  args: Omit<BuildArgs, 'stance'> & { stances: readonly StanceMeta[] },
): Array<{ role: MessageRole; content: string }> {
  // Build the same behavioural context as a single-stance call.
  const base = buildPromptMessages({ ...args, stance: undefined });

  // Append a final user instruction listing the 3 stances with their
  // individual instructions, asking for JSON output.
  const customMode = hasSellerDraft(args.customInstruction);
  const diversityGuardrail = customMode
    ? [
        'MODO RASCUNHO:',
        '- As 3 respostas devem aprimorar o MESMO rascunho, não inventar outro assunto.',
        '- Não faça cópia quase literal. Se a resposta parece o rascunho com poucos sinônimos, está errada.',
        '- Cada opção precisa melhorar de verdade a mensagem em tom, clareza, empatia ou aproximação com o cliente.',
        '- Diferencie abordagem: uma natural, uma clara/objetiva, uma mais acolhedora.',
    '- Todas devem preservar intenção, condições e pergunta/proposta do vendedor.',
    '- Se o rascunho diz que já existe pedido/solicitação de devolução aberto, todas as versões devem preservar esse fato, não pedir foto/vídeo, não voltar para diagnóstico e não prometer acompanhamento ativo pela loja; oriente acompanhar pelo app/suporte da Shopee.',
    '- É erro grave adicionar item, peça, link, cupom, devolução, frete, foto, prazo ou orientação que o rascunho/contexto não trouxe.',
      ].join('\n')
    : args.intent === 'product_card_only'
      ? [
          'REGRA DE DIVERSIDADE CRÍTICA PARA PRODUTO SEM PERGUNTA:',
          '- As 3 respostas devem ser substancialmente diferentes, não variações superficiais da mesma frase.',
          '- O comprador só abriu/enviou o produto; ele ainda NÃO pediu nada. Portanto, nenhuma resposta deve começar com "Claro", "Perfeito", "Entendi", "Certo" ou "Sem problema".',
          '- ABERTURA diferente: uma pode cumprimentar com horário, outra pode começar com "Posso te ajudar...", outra pode se colocar à disposição.',
          '- ESTRUTURA diferente: uma pergunta aberta, uma oferta de tópicos de ajuda, uma mensagem acolhedora curta.',
          '- ÂNGULO diferente: dúvida geral, menu de ajuda e acolhimento.',
          '- FINAL diferente: não termine as 3 respostas com "que eu te ajudo"; use finais e verbos diferentes.',
          '- VOCABULÁRIO diferente: não repita a mesma frase-base, nem o mesmo começo, nem o mesmo fechamento em duas opções.',
          '- Não confirme estoque, disponibilidade, catálogo, boa saída ou variação; não venda; não cite preço/prazo e não invente benefício.',
          '- Cada opção deve mencionar o nome curto do produto quando soar natural, sem usar o título completo.',
          '- Cada opção deve ter escuta ativa + contexto específico + próximo passo leve, mesmo quando for curta.',
        ].join('\n')
    : [
        'REGRA DE DIVERSIDADE CRÍTICA:',
        '- As 3 respostas devem ser substancialmente diferentes, não variações superficiais da mesma frase.',
        '- ABERTURA diferente: uma pode cumprimentar, outra pode começar com conector ("Claro", "Entendi"), outra pode validar a situação.',
        '- ESTRUTURA diferente: uma pode ser 1 frase curta, outra 2 frases, outra com pergunta no meio.',
        '- ÂNGULO diferente: cada uma deve oferecer uma abordagem ou próximo passo distinto.',
        '- FECHAMENTO diferente: não termine as 3 com o mesmo padrão.',
        '- Não repita literalmente expressões-chave entre as opções. Se a #1 usa "sinto muito", as outras devem usar outra forma.',
        '- Se as 3 opções parecem intercambiáveis ou só mudam sinônimos, refaça mentalmente antes de responder.',
        '- Cada opção deve ter escuta ativa + contexto específico + próximo passo, mesmo quando for curta.',
      ].join('\n');
  const stanceBlock = args.stances
    .map((s, index) =>
      customMode
        ? sellerDraftStanceInstruction(s, index)
        : `- key: "${s.value}" — ${s.instruction.replace(/^STANCE:\s*/, '')}`,
    )
    .join('\n');

  base.push({
    role: 'user',
    content: [
      args.variationProfile
        ? `PERFIL DE VARIAÇÃO DESTA RODADA: ${args.variationProfile}`
        : '',
      customMode
        ? 'Gere AGORA 3 versões aprimoradas do rascunho do vendedor, uma por key abaixo. O rascunho é a fonte factual principal; melhore linguagem, empatia e clareza sem acrescentar assunto externo.'
        : 'Gere AGORA 3 respostas DISTINTAS pra essa conversa, uma por stance abaixo:',
      smartPlannerContract({
        intent: args.intent,
        customMode,
        stances: args.stances,
      }),
      diversityGuardrail,
      stanceBlock,
      '',
      'Responda APENAS com JSON válido (sem markdown, sem texto antes ou depois), no formato exato:',
      '{"plan":{"action":"...","last_buyer_meaning":"...","facts_to_use":["..."],"forbidden_topics":["..."],"safe_next_step":"..."},"stances":[{"key":"...","text":"..."},{"key":"...","text":"..."},{"key":"...","text":"..."}]}',
      'Cada "text" deve ser a mensagem completa pronta pra enviar pro comprador, respeitando todas as instruções acima.',
      customMode
        ? 'As 3 respostas devem ser visivelmente melhores que o rascunho e diferentes entre si. Preserve intenção e fatos centrais, mas não copie a estrutura original se ela estiver fraca.'
        : 'As 3 respostas precisam ser realmente diferentes entre si. Não repita a mesma pergunta com outras palavras.',
      'Se houver "DADO INFORMADO PELO COMPRADOR" acima, é proibido pedir confirmação desse mesmo dado. Use o dado e pergunte somente o que ainda falta.',
      'Antes de finalizar, confira mentalmente: a resposta trata diretamente a última mensagem real do comprador? Se não, reescreva.',
    ].join('\n'),
  });

  return base;
}

/**
 * Parse JSON output from buildBatchPromptMessages. Returns a Map of
 * stance key → text. Tolerant: accepts ```json fences, trailing text, etc.
 */
const RETURN_STANCE_KEYS = new Set([
  'redirect_now',
  'redirect_app',
  'redirect_apologetic',
]);

const DELIVERY_STANCE_KEYS = new Set([
  'delivery_track_app',
  'delivery_explain_logistics',
  'delivery_contact_support',
]);

const PRODUCT_CARD_ONLY_STANCE_KEYS = new Set([
  'ask_product_question',
  'offer_product_help',
  'clarify_intent',
]);

const DELIVERED_STANCE_KEYS = new Set([
  'delivered_glad',
  'delivered_ack',
  'delivered_available',
]);

const ACKNOWLEDGEMENT_STANCE_KEYS = new Set([
  'ack_perfect',
  'ack_combined',
  'ack_available',
]);

const GRATITUDE_STANCE_KEYS = new Set([
  'thanks_welcome',
  'thanks_imagine',
  'thanks_available',
]);

function polishReturnSuggestionText(text: string): string {
  let out = text
    .replace(/^(?:claro|perfeito|sem problema),?\s+/i, '')
    .replace(/^peço\b/i, 'Peço')
    .replace(/^sinto\b/i, 'Sinto')
    .trim();
  if (!/\bapp\b|\bMeus Pedidos\b|\bSolicitar devolu[cç][aã]o\b/i.test(out)) {
    out = `${out} Pelo app, o caminho é Meus Pedidos > selecione esse pedido > Solicitar devolução.`;
  }
  return out;
}

function polishDeliverySuggestionText(text: string): string {
  let out = text
    .replace(
      /\bMe conta(?:\s+s[oó])?\s+o que aconteceu[^.?!]*[.?!]?/gi,
      '',
    )
    .replace(
      /\b(?:abrir|fazer|solicitar|seguir com)?\s*(?:a\s+)?(?:solicita[cç][aã]o\s+de\s+)?devolu[cç][aã]o(?:\s+pelo app da Shopee)?\b/gi,
      'falar com o suporte da Shopee',
    )
    .replace(/\bSolicitar devolu[cç][aã]o\b/gi, 'falar com o suporte da Shopee')
    .replace(/\s+/g, ' ')
    .trim();
  if (!/\btransportadora\b/i.test(out)) {
    out = `${out} A loja não tem contato direto com a transportadora.`;
  }
  if (!/\bsuporte da Shopee\b|\bchat da Shopee\b|\bbot[aã]o\b/i.test(out)) {
    out = `${out} Vou enviar abaixo o botão para falar direto com o suporte da Shopee.`;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function polishProductCardOnlySuggestionText(text: string, stanceKey?: string): string {
  const compact = text
    .replace(/^(?:claro|perfeito|entendi|certo|sem problema)[!,.]?\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const fallbackByStance = (stanceKey?: string): string => {
    if (stanceKey === 'offer_product_help') {
      return 'Quer confirmar medida, material ou algum detalhe desse produto? Me fala que eu vejo certinho pra você.';
    }
    if (stanceKey === 'clarify_intent') {
      return 'Pode me mandar sua dúvida sobre esse produto. Eu te ajudo a escolher certinho.';
    }
    return 'Oi! Me fala qual dúvida você tem sobre esse produto que eu te ajudo.';
  };
  const awkwardPhrase =
    /\b(?:olhando|chamou aten[cç][aã]o|qual ponto|por onde quer come[cç]ar|sem complicar|forma bem direta|fico por aqui pra te ajudar)\b/i;
  const forbiddenSalesAssertion =
    /\b(?:temos|est[aá]|segue|continua|fica|produto)\b.{0,40}\b(?:dispon[ií]vel|disponibilidade|estoque|cat[aá]logo|varia[cç][aãõ]o|varia[cç][oõ]es|boa sa[ií]da|vende(?:mos|r)?|vendendo)\b/i;
  const forbiddenDirectPhrase =
    /\b(?:dispon[ií]vel|disponibilidade|estoque|cat[aá]logo|boa sa[ií]da|varia[cç][aãõ]o|varia[cç][oõ]es|vender|venda|comprar|temos para venda|temos esse produto|produto vende bem)\b/i;
  const partAssumption =
    /\b(?:rodinhas?|p[eé]zinhos?|pratinhos?|pratos?|cestos?|tampas?|hastes?|ganchos?|suportes?|encaixes?)\b/i.test(compact) &&
    /\b(?:pe[cç]a|parte|encaixe|me manda|envia|foto|verificar|confirmar|qual|sobre|da fruteira|do vaso|do produto)\b/i.test(compact);
  if (
    !forbiddenSalesAssertion.test(compact) &&
    !forbiddenDirectPhrase.test(compact) &&
    !partAssumption &&
    !awkwardPhrase.test(compact)
  ) {
    return compact;
  }
  if (/medidas|montagem|uso|detalhes|encaixe|instala[cç][aã]o|tampa|rodinhas|cestos/i.test(compact)) {
    return fallbackByStance(stanceKey);
  }
  if (/fico|disposi[cç][aã]o|orientar|ajudar/i.test(compact)) {
    return fallbackByStance(stanceKey);
  }
  return fallbackByStance(stanceKey);
}

function polishDeliveredSuggestionText(text: string, stanceKey?: string): string {
  const compact = text
    .replace(/\b(?:se notar|se perceber)[^.?!]*(?:produto|problema|defeito|avaria|quebrad)[^.?!]*[.?!]?/gi, '')
    .replace(/\bqualquer coisa no produto[^.?!]*[.?!]?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  const leaksProductContext =
    /\b(fruteira|floreira|vasos?|marmitas?|tenis|t[eê]nis|sapato|escorredor|porta escovas|porta talheres|rodinhas?|pezinhos?|pratinhos?|hastes?|ganchos?|kit)\b/i;
  if (
    compact.length >= 20 &&
    !leaksProductContext.test(compact) &&
    !/\b(rastre|transportadora|suporte da Shopee|devolu[cç][aã]o|reembolso|estorno)\b/i.test(compact)
  ) {
    return compact;
  }
  if (stanceKey === 'delivered_ack') {
    return 'Que bom saber que chegou certinho. Obrigado por avisar, seguimos à disposição.';
  }
  if (stanceKey === 'delivered_available') {
    return 'Perfeito, fico feliz que deu certo. Se precisar de algo mais, é só chamar.';
  }
  return 'Que bom que chegou! Fico feliz que deu tudo certo. Qualquer coisa, estamos à disposição.';
}

function polishAcknowledgementSuggestionText(text: string, stanceKey?: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (!/\b(entrega|rastreio|rastrear|transportadora|shopee|suporte|pedido|produto|cupom|devolu[cç][aã]o|reembolso)\b/i.test(compact)) {
    return compact;
  }
  if (stanceKey === 'ack_combined') {
    return 'Combinado. Se precisar de mais alguma coisa, é só chamar.';
  }
  if (stanceKey === 'ack_available') {
    return 'Seguimos à disposição para ajudar no que precisar.';
  }
  return 'Perfeito, qualquer coisa estamos à disposição.';
}

function polishGratitudeSuggestionText(text: string, stanceKey?: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const leaksPreviousContext =
    /\b(produto|fruteira|floreira|marmita|vaso|rodinha|pezinho|pe[cç]a|cupom|pedido|compra|comprar|resgatar|resgatou|solicita[cç][aã]o|estoque|rastreio|shopee|devolu[cç][aã]o|reembolso|acompanho|acompanhar|pr[oó]xima solicita[cç][aã]o)\b/i;
  if (!compact.includes('?') && !leaksPreviousContext.test(compact) && compact.length <= 180) {
    return compact;
  }
  if (stanceKey === 'thanks_imagine') {
    return 'Imagina! Fico feliz que deu certo. Se precisar de algo mais, sigo à disposição.';
  }
  if (stanceKey === 'thanks_available') {
    return 'Amém! Ficamos à disposição para ajudar no que precisar.';
  }
  return 'Que bom que deu certo! De nada, qualquer coisa estamos à disposição.';
}

function polishSellerDraftText(text: string): string {
  return text
    .replace(
      /\bSe (?:quiser|precisar),?\s+(?:j[aá]\s+)?(?:eu\s+)?(?:posso\s+)?(?:te\s+)?(?:orientar|oriento|ajudar|ajudo|auxiliar|auxilio)(?:\s+(?:com|no))?\s+(?:o\s+)?pr[oó]ximo\s+passo(?:\s+para\s+usar\s+(?:ele|o cupom)\s+direitinho)?\.?/gi,
      'Se precisar de mais alguma coisa, estamos à disposição.',
    )
    .replace(
      /\bSe (?:quiser|precisar),?\s+(?:eu\s+)?acompanho\s+voc[eê](?:\s+no\s+pr[oó]ximo\s+passo)?(?:\s+tamb[eé]m)?\.?/gi,
      'Se precisar de mais alguma coisa, estamos à disposição.',
    )
    .replace(
      /\b(?:eu\s+)?acompanho\s+voc[eê]\s+no\s+pr[oó]ximo\s+passo(?:\s+tamb[eé]m)?\.?/gi,
      'Estamos à disposição se precisar de mais alguma coisa.',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

function polishSuggestionText(text: string, stanceKey?: string): string {
  const polished = text
    .replace(/\bProduto(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ])/gu, '')
    .replace(/\bdevolu[cç][aã]o\s*\/\s*reembolso\b/gi, 'devolução')
    .replace(/\breembolso\s*\/\s*devolu[cç][aã]o\b/gi, 'devolução')
    .replace(/\bdevolu[cç][aã]o\s+(?:ou|e)\s+reembolso\b/gi, 'devolução')
    .replace(/\breembolso\s+(?:ou|e)\s+devolu[cç][aã]o\b/gi, 'devolução')
    .replace(/\bquestões?\s+de\s+transporte\s+(?:e|ou)\s+reembolso\b/gi, 'questões de transporte e devolução')
    .replace(/\btransporte\s+(?:e|ou)\s+reembolso\b/gi, 'transporte e devolução')
    .replace(
      /\b(?:solicitar|pedir|abrir|fazer)\s+(?:o\s+)?reembolso\b/gi,
      'abrir a solicitação de devolução pelo app da Shopee',
    )
    .replace(
      /\b(?:liberar|gerar|processar|aprovar)\s+(?:o\s+)?reembolso\b/gi,
      'resolver esse fluxo',
    )
    .replace(/\b(?:o\s+)?reembolso\b/gi, 'a solicitação de devolução pelo app da Shopee')
    .replace(/\breembols\w*\b/gi, 'solicitação de devolução pelo app da Shopee')
    .replace(/\bestorno\b/gi, 'solicitação de devolução')
    .replace(/\bcom:\s+/gi, 'com ')
    .replace(/\bp\//gi, 'para')
    .replace(
      /\blink da peça avulsa para você comprar para substituir\b/gi,
      'link para comprar separado',
    )
    .replace(/\bvídeo corto\b/gi, 'vídeo curto')
    .replace(/\bque te ajudo\b/gi, 'que eu te ajudo')
    .replace(/\bMe fala qual é o que você quer saber\b/g, 'Me fala o que você quer saber')
    .replace(/\bme fala qual é o que você quer saber\b/g, 'me fala o que você quer saber')
    .replace(/\bqual é o que\b/gi, 'o que')
    .replace(/\s+/g, ' ')
    .trim();
  return stanceKey && RETURN_STANCE_KEYS.has(stanceKey)
    ? polishReturnSuggestionText(polished)
    : stanceKey && DELIVERY_STANCE_KEYS.has(stanceKey)
      ? polishDeliverySuggestionText(polished)
    : stanceKey && PRODUCT_CARD_ONLY_STANCE_KEYS.has(stanceKey)
      ? polishProductCardOnlySuggestionText(polished, stanceKey)
    : stanceKey && DELIVERED_STANCE_KEYS.has(stanceKey)
      ? polishDeliveredSuggestionText(polished, stanceKey)
    : stanceKey && ACKNOWLEDGEMENT_STANCE_KEYS.has(stanceKey)
      ? polishAcknowledgementSuggestionText(polished, stanceKey)
    : stanceKey && GRATITUDE_STANCE_KEYS.has(stanceKey)
      ? polishGratitudeSuggestionText(polished, stanceKey)
    : stanceKey?.startsWith('draft_')
      ? polishSellerDraftText(polished)
    : polished;
}

export function parseBatchResponse(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  // Strip code fences if present
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  // Try to extract the first {...} block
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (!m) return out;
  try {
    const obj = JSON.parse(m[0]) as { stances?: Array<{ key?: string; text?: string }> };
    for (const s of obj.stances ?? []) {
      if (s.key && typeof s.text === 'string' && s.text.trim()) {
        out.set(s.key, polishSuggestionText(s.text, s.key));
      }
    }
  } catch {
    /* swallow */
  }
  return out;
}
