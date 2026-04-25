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
}

export interface ScrapedProduct {
  img: string;
  title: string;
  desc: string;
}

export interface ChatSnapshot {
  buyerName: string;
  buyerId: string;
  messages: ScrapedMessage[];
  product: ScrapedProduct | null;
}

// -- Selectors -------------------------------------------------------------
const SEL = {
  containerPrimary: '[data-cy="webchat-conversation-detail-message-container"]',
  containerFallback: '[data-cy="webchat-conversation-body"]',
  msgBuyer: '[data-cy="webchat-message-receive"]',
  msgSeller: '[data-cy="webchat-message-send"]',
  activeBuyerName:
    '[data-cy="webchat-conversation-cell-root-current"] [data-cy="webchat-conversation-cell-name"]',
  buyerNameFallback: '[data-cy="webchat-conversation-cell-name"]',
  productCard: '[data-cy="webchat-product-card"], [data-cy="chat-order-card"]',
  productTitle: '[data-cy="webchat-product-card-title"]',
  textarea:
    'textarea[placeholder*="Insira uma mensagem"], textarea.E2MWg3w8y6, textarea[placeholder*="mensagem"]',
  sendButton:
    '[data-cy="webchat-send-button"], button[aria-label*="Enviar"], button[type="submit"]',
} as const;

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
  const active = $<HTMLElement>(SEL.activeBuyerName)?.textContent?.trim();
  if (active) return active;
  const fallback = $<HTMLElement>(SEL.buyerNameFallback)?.textContent?.trim();
  return fallback || 'cliente';
}

/**
 * Build a stable-ish buyer id for the backend.
 *
 * Strategy:
 *  1. If the URL carries a numeric or alphanumeric id (common Shopee patterns
 *     include `?userId=`, `?cid=`, `?conversationId=` or a trailing path
 *     segment), prefix the buyer name with it.
 *  2. Otherwise fall back to `name:<slug>`. Not globally unique across sellers
 *     but scoped to the logged-in seller (backend keys by `user_id+buyer_id`).
 *
 * TODO(prod): replace with a Shopee-provided stable id once we intercept
 * the XHR responses for the conversation list.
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

  return `name:${slug}`;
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

function detectRole(node: Element): ScrapedRole {
  const cy = node.getAttribute('data-cy') || '';
  if (cy === 'webchat-message-send') return 'seller';
  if (cy === 'webchat-message-receive') return 'buyer';
  // Heuristic fallback — if the node has a "você" identity marker it's seller.
  const who = node.querySelector('[data-cy*="identity"]')?.textContent?.toLowerCase() ?? '';
  return who.includes('você') ? 'seller' : 'buyer';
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
    const text = cleanMessageText(node.textContent || '');
    if (!text) continue;
    const role = detectRole(node);
    const key = `${role}|${text}`;
    if (key === lastKey) continue;
    lastKey = key;
    out.push({ role, text });
  }
  return out;
}

export function getProductContext(): ScrapedProduct | null {
  const fb = $<HTMLElement>(SEL.productCard);
  if (!fb) return null;
  const img = fb.querySelector<HTMLImageElement>('img')?.src || '';
  const title = (
    fb.querySelector<HTMLElement>(SEL.productTitle)?.textContent ||
    fb.textContent ||
    ''
  )
    .trim()
    .slice(0, 150);
  const desc =
    fb
      .querySelector<HTMLElement>('div + div')
      ?.textContent?.trim()
      .slice(0, 120) || '';
  return { img, title, desc };
}

export function getSnapshot(): ChatSnapshot {
  return {
    buyerName: getBuyerName(),
    buyerId: getBuyerId(),
    messages: scrapeConversation(),
    product: getProductContext(),
  };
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

/**
 * Find the send button nearest to the active textarea.
 *
 * Strategy (order matches userscript observations):
 *  1. `[data-cy="webchat-send-button"]`
 *  2. `button[aria-label*="Enviar"]` inside the textarea's form-ish ancestor
 *  3. `button[type="submit"]`
 *
 * Returns `null` when we can't pin one down — in which case the caller falls
 * back to submitting the surrounding form.
 */
export function findSendButton(): HTMLButtonElement | null {
  const direct = $<HTMLButtonElement>('[data-cy="webchat-send-button"]');
  if (direct) return direct;

  const ta = getTextarea();
  const scope: ParentNode =
    ta?.closest('form, [class*="chat-input"], [class*="MessageInput"]') ??
    document;
  const scoped = $<HTMLButtonElement>(
    'button[aria-label*="Enviar"], button[type="submit"]',
    scope
  );
  if (scoped) return scoped;

  return $<HTMLButtonElement>('button[aria-label*="Enviar"]');
}

/** Click send; returns true if something was clicked/submitted. */
export function clickSend(): boolean {
  const btn = findSendButton();
  if (btn) {
    btn.click();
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
  let lastUrl = location.href;

  const emit = () => {
    const snap = getSnapshot();
    const key = `${snap.buyerId}|${snap.messages.length}|${snap.messages[snap.messages.length - 1]?.text ?? ''}`;
    if (key === lastKey) return;
    lastKey = key;
    cb(snap);
  };

  emit();

  const mo = new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
    }
    // Debounce naturally via the key comparison
    emit();
  });

  mo.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  // SPA route hooks — patch pushState/replaceState so we get events.
  const historyEvt = 'volt:locationchange';
  const patchHistory = () => {
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = function (...args) {
      const r = origPush.apply(this, args);
      window.dispatchEvent(new Event(historyEvt));
      return r;
    };
    history.replaceState = function (...args) {
      const r = origReplace.apply(this, args);
      window.dispatchEvent(new Event(historyEvt));
      return r;
    };
  };
  patchHistory();

  const onRoute = () => emit();
  window.addEventListener('popstate', onRoute);
  window.addEventListener(historyEvt, onRoute);

  return () => {
    mo.disconnect();
    window.removeEventListener('popstate', onRoute);
    window.removeEventListener(historyEvt, onRoute);
  };
}
