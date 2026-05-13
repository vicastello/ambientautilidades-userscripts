/**
 * Volt — Shopee DOM adapter.
 *
 * ALL reads and writes against the Shopee Seller chat DOM live here.
 * Panel code must go through this module — so when Shopee reshuffles its
 * `data-cy` attributes we only patch one file.
 *
 * Selectors mirror the legacy userscript
 * (shopee/chatgpt-shopee-assistant.user.js lines ~1214–1262).
 */

export type ScrapedRole = 'buyer' | 'seller';

export interface ScrapedMessage {
  role: ScrapedRole;
  text: string;
  /** Stable per-message signature derived from visible DOM text + images. */
  fingerprint?: string;
  /** Best-effort semantic type, used for prompt context and admin debug. */
  kind?: 'text' | 'product_card' | 'image';
  /** Product title extracted from a Shopee product card before we sanitize text. */
  productTitle?: string;
  /** Buyer-attached images (URLs). Inline-tagged as `[imagem: <url>]` in `text` too. */
  images?: string[];
}

export interface ScrapedProduct {
  img: string;
  title: string;
  desc: string;
}

export interface ScrapedOrder {
  /** Best-effort scrape of the right sidebar PEDIDO/PRODUTO tab content. */
  text: string;
  status?: string;
  orderId?: string;
  item?: {
    title?: string;
    variant?: string;
    sku?: string;
    quantity?: number;
    price?: string;
  };
  /** Short factual statements safe to feed directly into the model. */
  facts?: string[];
}

export interface ChatSnapshot {
  buyerName: string;
  buyerId: string;
  messages: ScrapedMessage[];
  product: ScrapedProduct | null;
  order: ScrapedOrder | null;
}

// -- Selectors -------------------------------------------------------------
//
// Stable Shopee selectors use [data-cy=…]. Anonymous CSS-module classes
// (`.E2MWg3w8y6` etc.) come from Shopee's build hashing — they change every
// deploy. We keep them ONLY as last-resort fallbacks behind data-cy probes.
const SEL = {
  containerPrimary: '[data-cy="webchat-conversation-detail-message-container"]',
  containerFallback: '[data-cy="webchat-conversation-body"]',
  msgBuyer: '[data-cy="webchat-message-receive"]',
  msgSeller: '[data-cy="webchat-message-send"]',
  activeBuyerName:
    '[data-cy="webchat-conversation-cell-root-current"] [data-cy="webchat-conversation-cell-name"]',
  buyerNameFallback: '[data-cy="webchat-conversation-cell-name"]',
  textarea:
    'textarea[placeholder*="Insira uma mensagem"], textarea.E2MWg3w8y6, textarea[placeholder*="mensagem"]',
  sendButtonLegacy:
    '[data-cy="webchat-send-button"], button[aria-label*="Enviar"], button[type="submit"]',
  // Send icon in /new-webchat — `<i>` containing `svg.chat-icon` (paper-plane).
  sendIconNew: 'i:has(svg.chat-icon), button:has(svg.chat-icon)',
} as const;

const CHAT_WATCH_SELECTOR = [
  SEL.containerPrimary,
  SEL.containerFallback,
  SEL.activeBuyerName,
  '[data-cy="webchat-conversation-cell-root-current"]',
  '[data-cy="webchat-conversation-detail-chat"]',
].join(',');

const BRAZIL_STATE_PATTERN =
  /\b(?:Acre|Alagoas|Amap[aá]|Amazonas|Bahia|Cear[aá]|Distrito Federal|Esp[ií]rito Santo|Goi[aá]s|Maranh[aã]o|Mato Grosso(?: do Sul)?|Minas Gerais|Par[aá]|Para[ií]ba|Paran[aá]|Pernambuco|Piau[ií]|Rio de Janeiro|Rio Grande do Norte|Rio Grande do Sul|Rond[oô]nia|Roraima|Santa Catarina|S[aã]o Paulo|Sergipe|Tocantins)\b/i;

const ID_HINT_ATTRIBUTE_PATTERN =
  /(?:^|[-_:])(conversation|conversationid|conversation-id|cid|chat|chatid|chat-id|buyer|buyerid|buyer-id|userid|user-id|peer|peerid|peer-id|room|roomid|session|sessionid)(?:$|[-_:])/i;
const ID_HINT_VALUE_PATTERN = /^[a-z0-9][a-z0-9_.:-]{3,140}$/i;

let lastStableBuyerName = '';

// -- Query helpers ---------------------------------------------------------

function $<T extends Element = Element>(sel: string, root: ParentNode = document): T | null {
  return root.querySelector<T>(sel);
}

function $$<T extends Element = Element>(sel: string, root: ParentNode = document): T[] {
  return Array.from(root.querySelectorAll<T>(sel));
}

// -- Public API ------------------------------------------------------------

export function getChatContainer(): HTMLElement | null {
  return (
    $<HTMLElement>(SEL.containerPrimary) ?? $<HTMLElement>(SEL.containerFallback)
  );
}

export function getBuyerName(): string {
  const detail = getDetailBuyerName();
  if (detail) {
    lastStableBuyerName = detail;
    return detail;
  }

  const active = $<HTMLElement>(SEL.activeBuyerName)?.textContent?.trim();
  if (active) {
    lastStableBuyerName = active;
    return active;
  }

  return lastStableBuyerName || 'cliente';
}

function cleanBuyerNameCandidate(value: string): string {
  let text = normalizeWhitespace(value)
    .replace(/\s*\|\s*.*$/i, '')
    .replace(/\s+5(?:[.,]\d)?\s*★?.*$/i, '')
    .replace(/\s+R\$\s*.*$/i, '')
    .trim();
  text = text.replace(BRAZIL_STATE_PATTERN, '').trim();
  return text.length > 0 && text.length < 80 ? text : '';
}

function getDetailBuyerName(): string {
  const bar = getBuyerInfoBar();
  if (!bar) return '';

  const directNodes = Array.from(
    bar.querySelectorAll<HTMLElement>('[data-cy*="name"], strong, b, span, div'),
  );
  for (const node of directNodes) {
    const candidate = cleanBuyerNameCandidate(node.textContent || '');
    if (
      candidate &&
      !/^\d(?:[.,]\d)?\b|★/.test(candidate) &&
      !/^(R\$|pedido|pedidos|Conclu[ií]do|Produto|Pedido|Cupom|Atalho)$/i.test(candidate)
    ) {
      return candidate;
    }
  }

  return cleanBuyerNameCandidate(bar.textContent || '');
}

/**
 * Build the most stable buyer/conversation id visible to the content script.
 *
 * Strategy:
 *  1. Prefer ids in the URL when Shopee exposes them.
 *  2. Probe the active conversation row/detail DOM for id-like attributes.
 *  3. Fall back to the buyer-name slug only when no stable hint is visible.
 *
 * The fallback is intentionally last because suggestion cache, feedback and
 * in-flight response guards all depend on this id not crossing conversations.
 */
export function getBuyerId(): string {
  const name = getBuyerName();
  const slug = slugify(name);

  try {
    const url = new URL(window.location.href);
    const hintKeys = [
      'userId',
      'user_id',
      'cid',
      'conversationId',
      'chat',
      'convId',
      'peerId',
    ];
    for (const k of hintKeys) {
      const v = url.searchParams.get(k);
      if (v && v.length > 0) return `${v}:${slug}`;
    }
    // Trailing numeric/alpha path segment (e.g. /new-webchat/conversations/12345)
    const pathMatch = url.pathname.match(/\/([0-9a-z]{4,})(?:\/)?$/i);
    if (pathMatch) return `${pathMatch[1]}:${slug}`;
  } catch {
    /* URL parse failed; fall through */
  }

  const domHint = getDomConversationHint();
  if (domHint) return `dom:${domHint}:${slug}`;

  return `name:${slug}`;
}

function normalizeIdHint(value: string | null | undefined): string {
  const cleaned = normalizeWhitespace(value ?? '').replace(/^#/, '').trim();
  if (!cleaned || cleaned.length < 4 || cleaned.length > 140) return '';
  if (/^(true|false|null|undefined|current|active|selected)$/i.test(cleaned)) return '';
  if (/^(webchat|shopee|chat|conversation|root|current)$/i.test(cleaned)) return '';
  if (!/[0-9]/.test(cleaned) && cleaned.length < 8) return '';
  if (!ID_HINT_VALUE_PATTERN.test(cleaned)) return '';
  return cleaned.slice(0, 120);
}

function idHintFromUrlishValue(value: string | null | undefined): string {
  const raw = value ?? '';
  if (!raw) return '';
  try {
    const url = new URL(raw, window.location.origin);
    const hintKeys = [
      'userId',
      'user_id',
      'cid',
      'conversationId',
      'conversation_id',
      'chat',
      'chatId',
      'convId',
      'peerId',
      'buyerId',
    ];
    for (const key of hintKeys) {
      const normalized = normalizeIdHint(url.searchParams.get(key));
      if (normalized) return normalized;
    }
    const pathMatch = url.pathname.match(/\/([0-9a-z][0-9a-z_.:-]{5,})(?:\/)?$/i);
    if (pathMatch) return normalizeIdHint(pathMatch[1]);
  } catch {
    /* not a URL; fall through */
  }
  return '';
}

function idHintFromElement(el: Element | null): string {
  if (!el) return '';
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name;
    const value = attr.value;
    if (ID_HINT_ATTRIBUTE_PATTERN.test(name)) {
      const normalized = normalizeIdHint(value);
      if (normalized) return normalized;
    }
    if (/^(href|to|aria-controls|aria-owns|id)$/i.test(name)) {
      const urlish = idHintFromUrlishValue(value);
      if (urlish) return urlish;
      const normalized = normalizeIdHint(value);
      if (normalized && /[0-9]/.test(normalized)) return normalized;
    }
  }
  return '';
}

function getActiveConversationElement(): Element | null {
  const activeRoot = $<Element>('[data-cy="webchat-conversation-cell-root-current"]');
  if (activeRoot) return activeRoot;
  const activeName = $<Element>(SEL.activeBuyerName);
  return (
    activeName?.closest('[data-cy*="webchat-conversation"]') ??
    $<Element>('[aria-selected="true"]')?.closest('[data-cy*="conversation"]') ??
    $<Element>('[data-selected="true"]')?.closest('[data-cy*="conversation"]') ??
    null
  );
}

function getDomConversationHint(): string {
  const candidates: Element[] = [];
  const active = getActiveConversationElement();
  const buyerBar = getBuyerInfoBar();
  const chat = getChatContainer();
  if (active) candidates.push(active);
  if (buyerBar) candidates.push(buyerBar);
  if (chat) candidates.push(chat);

  for (const candidate of candidates) {
    let node: Element | null = candidate;
    for (let depth = 0; node && node !== document.body && depth < 5; depth += 1) {
      const hint = idHintFromElement(node);
      if (hint) return hint;
      node = node.parentElement;
    }
  }
  return '';
}

function slugify(s: string): string {
  return (s || 'cliente')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 40) || 'cliente';
}

function cleanMessageText(raw: string): string {
  if (
    /Resposta Autom[aá]tica/i.test(raw) ||
    /A Shopee n[aã]o solicita pagamento|conte[uú]do compartilhado.*monitorado|Denunciar Usu[aá]rio|Pol[ií]tica de Privacidade da Shopee/i.test(raw)
  ) {
    return '';
  }
  return raw
    .replace(/\d{1,2}:\d{2}(?:\s*(?:AM|PM))?/gi, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !/^(Hoje|Ontem|Segunda|Terça|Quarta|Quinta|Sexta|Sábado|Domingo)$/i.test(l) &&
        !/Resposta Automática/i.test(l)
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForIntent(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function cleanProductTitleFromText(raw: string): string {
  let text = (raw || '').replace(/\s+/g, ' ').trim();
  text = text
    .replace(/^O cliente está perguntando sobre (este|esse) produto\s*/i, '')
    .replace(/^Você está perguntando sobre esse produto\s*/i, '')
    .replace(/^Expandir\s*/i, '')
    .replace(/^Produto\s*/i, '')
    .replace(/^Produto(?=[A-ZÁÉÍÓÚÂÊÔÃÕÇ0-9])/u, '');
  const priceIndex = text.search(/R\$\s*\d/);
  if (priceIndex > 0) text = text.slice(0, priceIndex);
  return text.replace(/\s+/g, ' ').trim();
}

function isBareProductCardText(text: string): boolean {
  const cleaned = (text || '').replace(/\s+/g, ' ').trim();
  const normalized = normalizeForIntent(cleaned);

  const startsAsProductCard =
    /^produto\b/i.test(cleaned) ||
    /^voce esta perguntando sobre (?:esse|este) produto\b/i.test(normalized) ||
    /^o cliente esta perguntando sobre (?:esse|este) produto\b/i.test(normalized);
  if (!startsAsProductCard) return false;

  const hasProductPayload =
    /R\$\s*\d/.test(cleaned) ||
    /\bvisualizar na loja\b/i.test(normalized) ||
    /\bcentral de vendas\b/i.test(normalized) ||
    cleaned.length > 70;
  if (!hasProductPayload) return false;

  return !/(^|\s)(tem|possui|possuem|vende|serve|cabe|funciona|como|qual|quais|quando|porque|por que|pode|consegue|duvida|d[uú]vida)(\s|$)|\?/i.test(
    normalized,
  );
}

function normalizeWhitespace(value: string): string {
  return (value || '').replace(/\s+/g, ' ').trim();
}

function hashVisibleText(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function extractOrderFacts(text: string): Omit<ScrapedOrder, 'text'> {
  const compact = normalizeWhitespace(text);
  const status = compact.match(/\b(Conclu[ií]do|N[aã]o Pago|Para Enviar|A Caminho|Completo|Cancelad[oa])\b/i)?.[1];
  const orderId = compact.match(/\b([0-9A-Z]{10,})\b/)?.[1];
  const sku = compact.match(/SKU\s*(?:principal)?\s*:?\s*([A-Z0-9-]+)/i)?.[1];
  const quantityRaw = compact.match(/\bx\s*(\d+)\b/i)?.[1];
  const quantity = quantityRaw ? Number.parseInt(quantityRaw, 10) : undefined;
  const price = compact.match(/R\$\s*[\d.,]+/)?.[0];

  // In Shopee's order row the variation usually sits between the title/price
  // and "SKU principal". Keep this conservative to avoid turning sidebar
  // labels into fake variants.
  let variant: string | undefined;
  const beforeSku = compact.match(/(.{0,90})\s+SKU\s*(?:principal)?\s*:/i)?.[1];
  if (beforeSku) {
    const cleaned = beforeSku
      .replace(/^.*R\$\s*[\d.,]+\s*/i, '')
      .replace(/\bx\s*\d+\s*$/i, '')
      .trim();
    if (
      cleaned &&
      cleaned.length <= 40 &&
      !/^(PRODUTO|PEDIDO|TODOS|Pagamento|Informa[cç][oõ]es|Entrega|Per[ií]odo)$/i.test(cleaned)
    ) {
      variant = cleaned;
    }
  }

  let title: string | undefined;
  const titleMatch = compact.match(
    /(?:Visualizar Detalhes\s*)?(Kit|Vaso|Vasos|Floreira|Floreiras|Fruteira|Fruteiras|Marmita|Marmitas|Escorredor|Porta|Peças?|Pecas?|Tênis|Tenis|Saboneteira|Saboneteiras|Tábua|Tabua|Produto)[^$]{8,180}?(?=R\$\s*[\d.,]+)/i,
  );
  if (titleMatch) {
    title = normalizeWhitespace(titleMatch[0])
      .replace(/^Visualizar Detalhes\s*/i, '')
      .slice(0, 160);
  }

  const facts: string[] = [];
  if (status) facts.push(`Status do pedido: ${status}.`);
  if (orderId) facts.push(`ID do pedido visível: ${orderId}.`);
  if (title) facts.push(`Produto comprado: ${title}.`);
  if (variant) facts.push(`Variação/cor confirmada no pedido: ${variant}.`);
  if (quantity) facts.push(`Quantidade comprada: ${quantity}.`);
  if (sku) facts.push(`SKU visível: ${sku}.`);
  if (price) facts.push(`Valor do item/pedido visível: ${price}.`);

  return {
    ...(status ? { status } : {}),
    ...(orderId ? { orderId } : {}),
    item: {
      ...(title ? { title } : {}),
      ...(variant ? { variant } : {}),
      ...(sku ? { sku } : {}),
      ...(quantity ? { quantity } : {}),
      ...(price ? { price } : {}),
    },
    ...(facts.length ? { facts } : {}),
  };
}

function detectRole(node: Element): ScrapedRole {
  const cy = node.getAttribute('data-cy') || '';
  if (cy === 'webchat-message-send') return 'seller';
  if (cy === 'webchat-message-receive') return 'buyer';
  // Heuristic fallback — if the node has a "você" identity marker it's seller.
  const who = node.querySelector('[data-cy*="identity"]')?.textContent?.toLowerCase() ?? '';
  return who.includes('você') ? 'seller' : 'buyer';
}

/**
 * Extract image URLs from a message bubble. Filters out emoji/sticker tiny
 * images (< 60px) and the buyer avatar.
 */
function extractMessageImages(node: Element): string[] {
  const imgs = Array.from(node.querySelectorAll<HTMLImageElement>('img'));
  const out: string[] = [];
  for (const img of imgs) {
    const w = img.naturalWidth || img.width;
    if (w && w < 60) continue;
    const src = img.currentSrc || img.src;
    if (!src) continue;
    if (/avatar|emoji|sticker/i.test(src)) continue;
    out.push(src);
  }
  return out;
}

export function scrapeConversation(): ScrapedMessage[] {
  const c = getChatContainer();
  if (!c) return [];
  const nodes = $$(
    `${SEL.msgBuyer},${SEL.msgSeller}`,
    c
  );
  const out: ScrapedMessage[] = [];
  let lastKey = '';
  for (const node of nodes) {
    const role = detectRole(node);
    const rawNodeText = node.textContent || '';
    const text = cleanMessageText(rawNodeText);
    const images = extractMessageImages(node);
    // A message that is purely text might still be valuable; one that's only
    // images becomes "[imagem enviada]" text so the model knows context.
    let finalText = text;
    let kind: ScrapedMessage['kind'] = 'text';
    let productTitle: string | undefined;
    if (isBareProductCardText(finalText)) {
      kind = 'product_card';
      productTitle = cleanProductTitleFromText(finalText) || undefined;
      finalText = '[produto enviado sem mensagem]';
    }
    if (!finalText && images.length > 0) {
      kind = 'image';
      finalText = `[${images.length === 1 ? 'imagem enviada' : `${images.length} imagens enviadas`}]`;
    }
    if (!finalText) continue;
    const fingerprint = hashVisibleText(`${role}|${rawNodeText}|${images.join(',')}`);
    const key = `${role}|${finalText}|${images.join(',')}|${productTitle ?? ''}`;
    if (key === lastKey) continue;
    lastKey = key;
    out.push({
      role,
      text: finalText,
      fingerprint,
      kind,
      ...(productTitle ? { productTitle } : {}),
      ...(images.length ? { images } : {}),
    });
  }
  return out;
}

/**
 * Returns the DOM node of the most recent buyer (receive) bubble — anchor
 * for the SuggestionDeck mount. Returns null when no buyer message exists.
 */
export function getLastBuyerMessageNode(): HTMLElement | null {
  const c = getChatContainer();
  if (!c) return null;
  const nodes = c.querySelectorAll<HTMLElement>(SEL.msgBuyer);
  return nodes.length > 0 ? nodes[nodes.length - 1] : null;
}

/**
 * Returns the DOM node of the most recent message bubble — buyer OR seller.
 * Used to mount the deck at the BOTTOM of the conversation, after the last
 * message regardless of role. As Shopee adds new messages (incl. seller
 * auto-replies), the anchor moves down naturally.
 */
export function getLastMessageNode(): HTMLElement | null {
  const c = getChatContainer();
  if (!c) return null;
  const nodes = c.querySelectorAll<HTMLElement>(`${SEL.msgBuyer},${SEL.msgSeller}`);
  return nodes.length > 0 ? nodes[nodes.length - 1] : null;
}

/**
 * Click the "Falar com a Shopee" button in the PEDIDO sidebar — Shopee
 * automatically inserts a Shopee Support contact card in the chat. Used
 * when our suggestion directs the buyer to Shopee support (refund,
 * delivery, transport issues — all things we can't act on directly).
 *
 * Returns true if the button was found and clicked.
 */
export function clickFalarComShopee(): boolean {
  const all = document.querySelectorAll<HTMLElement>('div, button, span, a');
  for (const el of all) {
    if (el.children.length > 3) continue;
    const t = (el.textContent || '').trim();
    if (t !== 'Falar com a Shopee') continue;
    // Find the actual clickable element (might be the div itself or a parent button)
    const clickable = el.closest('button, [role="button"], div[class*="btn"], div[onclick]') ?? el;
    try {
      (clickable as HTMLElement).click();
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

/**
 * Best-effort scrape of the right-side PEDIDO/PRODUTO/CUPOM tab.
 *
 * Shopee renders this column in `/new-webchat` when the buyer has shown
 * interest in / bought a product. Selector is HEURISTIC — anything to the
 * right of the chat detail container at >x=1240, with text including
 * "PRODUTO" / "PEDIDO" / "Recomendado".
 */
export function scrapeOrderSidebar(): ScrapedOrder | null {
  const candidates = document.querySelectorAll<HTMLElement>('div, aside, section');
  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.x < 1200) continue;
    if (r.width < 200) continue;
    const t = el.textContent || '';
    if (!/PRODUTO|PEDIDO|Recomendado|Interesse do comprador/i.test(t)) continue;
    if (t.length > 4000) continue;
    const text = normalizeWhitespace(t).slice(0, 1500);
    return { text, ...extractOrderFacts(text) };
  }
  return null;
}

/**
 * Scrape product/order context from chat bubbles.
 *
 * /new-webchat embeds product/order cards INSIDE message bubbles. They
 * appear in BOTH directions:
 *   - seller bubbles (vendor sent product link via "Convite de Compra")
 *   - buyer bubbles (buyer shared product they're interested in)
 *
 * Earlier version only scanned seller bubbles → when the buyer shared a
 * product card, the prompt context was empty and the model hallucinated
 * "infelizmente não temos esse item" (the bug from user screenshot).
 *
 * We walk ALL message bubbles back-to-front, returning the most recent one
 * that has an image + price string.
 */
export function getProductContext(): ScrapedProduct | null {
  const c = getChatContainer();
  if (!c) return null;
  const all = $$(`${SEL.msgBuyer},${SEL.msgSeller}`, c);
  for (let i = all.length - 1; i >= 0; i--) {
    const node = all[i];
    const img = node.querySelector<HTMLImageElement>('img');
    if (!img) continue;
    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    // Must look like a product card — has price OR product-keyword markers
    if (!/R\$\s*\d|item|kit|total|produto/i.test(text)) continue;
    const title = cleanProductTitleFromText(text);
    return {
      img: img.src,
      title: title || text.slice(0, 150),
      desc: title ? '' : text.slice(150, 270),
    };
  }
  return null;
}

// -- Anchor finders for inline integration ---------------------------------

/**
 * Find the OUTERMOST wrap that hosts the entire input footer (attachments
 * row + textarea + send icon).
 *
 * Strategy: walk up from textarea, keep updating `best` while the ancestor
 * still fits in the input-footer size envelope. Picking the outermost match
 * (vs the innermost) ensures we mount toolbar/deck above the attachments
 * row — not squeezed inside the textarea's direct wrap, which would
 * collapse the textarea.
 */
export function getInputWrap(): HTMLElement | null {
  const ta = getTextarea();
  if (!ta) return null;

  const explicitWrap = ta.closest<HTMLElement>('[data-cy="webchat-conversation-detail-input"]');
  if (explicitWrap) return explicitWrap;

  let n: HTMLElement | null = ta.parentElement;
  let best: HTMLElement | null = null;
  for (let i = 0; n && n !== document.body && i < 10; i++, n = n.parentElement) {
    const r = n.getBoundingClientRect();
    if (r.height >= 64 && r.height < 420 && r.width > 320) {
      best = n;
    }
  }
  return best;
}

/**
 * Find the buyer info bar above the messages container — contains buyer
 * name, city, rating, and "R$X (N pedidos)".
 *
 * Strategy: locate the messages container, then look for the previous
 * sibling chain that contains "pedido)" or a 5★ rating. Heuristic but
 * stable across Shopee deploys.
 */
export function getBuyerInfoBar(): HTMLElement | null {
  const container = $<HTMLElement>(SEL.containerPrimary);
  if (!container) return null;

  // Walk up + check previous siblings for the buyer bar
  let parent: HTMLElement | null = container.parentElement;
  for (let i = 0; parent && i < 6; i++, parent = parent.parentElement) {
    let prev: Element | null = parent.previousElementSibling;
    while (prev) {
      if (prev instanceof HTMLElement) {
        const r = prev.getBoundingClientRect();
        const t = prev.textContent || '';
        if (
          r.height > 30 &&
          r.height < 120 &&
          r.width > 400 &&
          /pedido\)|R\$/.test(t) &&
          t.length < 400
        ) {
          return prev;
        }
      }
      prev = prev.previousElementSibling;
    }
  }
  // Last resort: scan top-of-page divs for buyer-bar-like text
  const candidates = document.querySelectorAll<HTMLElement>('div');
  for (const div of candidates) {
    const t = div.textContent || '';
    if (
      /pedido\)/.test(t) &&
      t.length < 250 &&
      div.children.length > 1 &&
      div.getBoundingClientRect().y < 220
    ) {
      return div;
    }
  }
  return null;
}

export function getSnapshot(): ChatSnapshot {
  return {
    buyerName: getBuyerName(),
    buyerId: getBuyerId(),
    messages: scrapeConversation(),
    product: getProductContext(),
    order: scrapeOrderSidebar(),
  };
}

export function getMessageVirtualList(): HTMLElement | null {
  const container = getChatContainer();
  return (
    container?.querySelector<HTMLElement>('[id="#message-virtualized-list"]') ??
    null
  );
}

export function isConversationNearBottom(thresholdPx = 160): boolean {
  const list = getMessageVirtualList();
  if (!list) return true;
  const remaining = list.scrollHeight - list.scrollTop - list.clientHeight;
  return remaining <= thresholdPx;
}

function snapshotConversationKey(messages: ScrapedMessage[]): string {
  const lastBuyer = [...messages].reverse().find((message) => message.role === 'buyer');
  const target = lastBuyer ?? messages[messages.length - 1];
  const text = (target?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 240);
  const productTitle = (target?.productTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const images = target?.images?.slice(0, 3).join(',') ?? '';
  return `${target?.role ?? ''}|${target?.kind ?? 'text'}|${target?.fingerprint ?? ''}|${text}|${productTitle}|${images}`;
}

function contextSignature(product: ScrapedProduct | null, order: ScrapedOrder | null): string {
  return [
    product?.title ?? '',
    product?.desc ?? '',
    order?.status ?? '',
    order?.item?.title ?? '',
    order?.item?.variant ?? '',
    order?.item?.sku ?? '',
    order?.item?.quantity ?? '',
    order?.item?.price ?? '',
    ...(order?.facts ?? []),
  ]
    .join('|')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 800);
}

// -- Textarea injection (React-controlled) ---------------------------------

export function getTextarea(): HTMLTextAreaElement | null {
  return $<HTMLTextAreaElement>(SEL.textarea);
}

/**
 * Shopee's textarea is React-controlled — `el.value = 'x'` doesn't notify
 * React. We reuse the "native setter" trick documented in the legacy
 * userscript (line ~1097) to punch through.
 */
export function setTextareaValue(el: HTMLTextAreaElement, value: string): void {
  try {
    el.focus();
  } catch {
    /* focus may throw on detached nodes */
  }
  try {
    el.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertFromPaste',
        data: value,
        bubbles: true,
        cancelable: true,
      })
    );
  } catch {
    /* older browsers; skip */
  }
  const proto = HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(
    new KeyboardEvent('keyup', {
      key: 'Unidentified',
      code: 'Unidentified',
      bubbles: true,
    })
  );
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function isVisibleElement(el: HTMLElement): boolean {
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0;
}

function isDisabledElement(el: HTMLElement): boolean {
  return (
    (el instanceof HTMLButtonElement && el.disabled) ||
    el.getAttribute('aria-disabled') === 'true' ||
    el.hasAttribute('disabled')
  );
}

function svgPathText(el: Element): string {
  const svg = el instanceof SVGSVGElement ? el : el.querySelector('svg');
  return Array.from(svg?.querySelectorAll('path') ?? [])
    .map((path) => path.getAttribute('d') ?? '')
    .join(' ');
}

function hasSendPlaneShape(el: Element): boolean {
  const path = svgPathText(el).replace(/\s+/g, ' ');
  return (
    /18\.409\s+12/.test(path) ||
    /18\.63\s+8\.044/.test(path) ||
    (/21\s+3/.test(path) && /10\s+14/.test(path))
  );
}

function hasSendLabel(el: HTMLElement): boolean {
  const label = [
    el.getAttribute('aria-label'),
    el.getAttribute('title'),
    el.getAttribute('data-cy'),
    el.textContent,
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return /\b(send|enviar)\b/.test(label);
}

function forceClick(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  const clientX = rect.left + rect.width / 2;
  const clientY = rect.top + rect.height / 2;
  const common = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX,
    clientY,
    button: 0,
  };
  try {
    el.dispatchEvent(new PointerEvent('pointerdown', { ...common, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...common, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', { ...common, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
  } catch {
    /* PointerEvent may be unavailable in older Chromium contexts. */
  }
  el.click();
}

/**
 * Find the send element nearest to the active textarea.
 *
 * Shopee marks emoji, image, video, and send icons with the same
 * `svg.chat-icon` class. The send icon is the paper-plane at the right edge of
 * the composer, so we first prefer explicit labels/data-cy and then match the
 * paper-plane SVG path instead of accepting the first generic chat icon.
 *
 * Returns `null` when we can't pin one down — caller falls back to
 * synthesizing a form submit.
 */
export function findSendButton(): HTMLElement | null {
  const direct = $<HTMLElement>('[data-cy="webchat-send-button"]');
  if (direct && isVisibleElement(direct) && !isDisabledElement(direct)) return direct;

  const ta = getTextarea();
  const wrap = getInputWrap() ?? ta?.parentElement?.parentElement ?? document;
  const candidates = Array.from(
    (wrap as ParentNode).querySelectorAll<HTMLElement>('i, button, [role="button"]')
  ).filter((el) => isVisibleElement(el) && !isDisabledElement(el));

  const labelled = candidates.find(hasSendLabel);
  if (labelled) return labelled;

  const plane = candidates.find((el) => el.querySelector('svg.chat-icon') && hasSendPlaneShape(el));
  if (plane) return plane;

  if (ta) {
    const taRect = ta.getBoundingClientRect();
    const rightSide = candidates
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left > taRect.left + taRect.width * 0.6 && rect.top > taRect.top - 12;
      })
      .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
    if (rightSide[0]) return rightSide[0];
  }

  const scoped = $<HTMLElement>(
    'button[aria-label*="Enviar"], button[type="submit"]',
    ta?.closest('form, [class*="chat-input"], [class*="MessageInput"]') ?? document
  );
  if (scoped && isVisibleElement(scoped) && !isDisabledElement(scoped)) return scoped;

  const global = $<HTMLElement>('button[aria-label*="Enviar"]');
  return global && isVisibleElement(global) && !isDisabledElement(global) ? global : null;
}

/** Click send; returns true if something was clicked/submitted. */
export function clickSend(): boolean {
  const btn = findSendButton();
  if (btn) {
    forceClick(btn);
    return true;
  }
  // Fallback — synthesize form submit from the textarea's form ancestor.
  const ta = getTextarea();
  const form = ta?.closest('form');
  if (form) {
    try {
      form.dispatchEvent(
        new SubmitEvent('submit', { bubbles: true, cancelable: true })
      );
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Watch for any signal that the active buyer has changed:
 *  - URL path/search changes (Shopee SPA)
 *  - Active conversation-cell change inside the chat list
 *  - Container re-mount
 *
 * The callback is invoked with the fresh snapshot; it fires once on startup
 * too, so the caller doesn't need a separate bootstrap call.
 */
export function watchChatChanges(
  cb: (snapshot: ChatSnapshot) => void
): () => void {
  let lastKey = '';
  let lastBuyerId = '';
  let lastUrl = location.href;
  let raf = 0;

  const emit = () => {
    const snap = getSnapshot();
    const key = `${snap.buyerId}|${snapshotConversationKey(snap.messages)}|${contextSignature(snap.product, snap.order)}`;
    if (key === lastKey) return;
    lastKey = key;
    lastBuyerId = snap.buyerId;
    cb(snap);
  };

  const scheduleEmit = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      emit();
    });
  };

  const nodeIsInsideChat = (node: Node): boolean => {
    if (node instanceof Element) {
      return node.matches(CHAT_WATCH_SELECTOR) ||
        !!node.closest(CHAT_WATCH_SELECTOR);
    }
    return !!node.parentElement && !!node.parentElement.closest(CHAT_WATCH_SELECTOR);
  };

  const nodeContainsChat = (node: Node): boolean => {
    if (!(node instanceof Element)) return nodeIsInsideChat(node);
    return nodeIsInsideChat(node) || !!node.querySelector(CHAT_WATCH_SELECTOR);
  };

  const mutationTouchesChat = (mutation: MutationRecord): boolean => {
    if (nodeIsInsideChat(mutation.target)) return true;
    for (const node of mutation.addedNodes) {
      if (nodeContainsChat(node)) return true;
    }
    for (const node of mutation.removedNodes) {
      if (nodeContainsChat(node)) return true;
    }
    return false;
  };

  emit();

  const mo = new MutationObserver((mutations) => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      scheduleEmit();
      return;
    }
    if (!mutations.some(mutationTouchesChat)) return;

    const currentBuyerId = getBuyerId();
    if (currentBuyerId !== lastBuyerId) {
      scheduleEmit();
      return;
    }

    // ReactVirtualized re-renders visible rows while the seller scrolls.
    // Scraping during that movement changes the "last visible message" and
    // can look like a new buyer turn, causing duplicate suggestion spends.
    if (isConversationNearBottom()) scheduleEmit();
  });

  mo.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  // SPA route hooks — index.tsx owns the pushState/replaceState patch and
  // dispatches this shared event. This watcher only listens, avoiding nested
  // history wrappers when the content script initializes.
  const historyEvt = 'volt:locationchange';
  const onRoute = () => scheduleEmit();
  window.addEventListener('popstate', onRoute);
  window.addEventListener(historyEvt, onRoute);
  const contextPoll = window.setInterval(() => {
    if (isConversationNearBottom()) scheduleEmit();
  }, 1000);

  return () => {
    if (raf) cancelAnimationFrame(raf);
    window.clearInterval(contextPoll);
    mo.disconnect();
    window.removeEventListener('popstate', onRoute);
    window.removeEventListener(historyEvt, onRoute);
  };
}
