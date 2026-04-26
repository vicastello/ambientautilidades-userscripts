/**
 * Volt — Content script entry (inline integration v2).
 *
 * Não usa mais painel flutuante. Em vez disso, monta 3 componentes diretamente
 * dentro do DOM do Shopee — cada um isolado em seu próprio Shadow DOM:
 *
 *   1. <Banner>      — acima da área de input, mostra gate de auth/termos
 *   2. <Toolbar>     — primeiro filho do input wrap, chips + Gerar com Volt
 *   3. <BuyerChip>   — sufixo da barra de info do comprador, "⚡ Volt · 49"
 *
 * SPA do Shopee remonta nodes; observamos via MutationObserver + history
 * patches + interval-watchdog pra reinjetar quando necessário.
 */

import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Toolbar } from './inline/Toolbar';
import { BuyerChip } from './inline/BuyerChip';
import { Banner } from './inline/Banner';
import { SuggestionDeck } from './inline/SuggestionDeck';
import * as shopee from './dom/shopee';
import { panelStore } from './state/panelStore';
import { sendMessage } from '@/shared/messages';
import { storage } from '@/shared/storage';
import inlineCss from './inline/styles-inline.css?inline';

interface MountSlot {
  hostId: string;
  host: HTMLDivElement | null;
  root: Root | null;
  /** MutationObserver tied to this mount — kept here so we can `.disconnect()`
   *  before creating a new one (prevents leak). */
  metricsObserver?: MutationObserver | null;
}

// IDs versionados (v2) pra não colidir com hosts deixados por extensões
// antigas instaladas em paralelo. Quando o user tem v0.1.14 .zip + v0.1.27
// dev simultaneamente, a v0.1.14 cria hosts com IDs antigos que a v0.1.27
// reorganiza. Usando IDs v2, cada versão controla SEU próprio host sem
// disputar com a outra.
const slots: Record<'toolbar' | 'banner' | 'chip' | 'deck', MountSlot> = {
  toolbar: { hostId: 'volt-inline-toolbar-v2', host: null, root: null },
  banner: { hostId: 'volt-inline-banner-v2', host: null, root: null },
  chip: { hostId: 'volt-inline-buyer-chip-v2', host: null, root: null },
  deck: { hostId: 'volt-inline-suggestion-deck-v2', host: null, root: null },
};

/** IDs antigos deixados por instâncias .zip v0.1.14-v0.1.26 instaladas
 *  em paralelo. Removemos esses hosts a cada mount cycle pra limpar
 *  artefatos visuais. */
const LEGACY_IDS = [
  'volt-inline-toolbar',
  'volt-inline-banner',
  'volt-inline-buyer-chip',
  'volt-inline-suggestion-deck',
] as const;

function purgeLegacyHosts(): void {
  for (const id of LEGACY_IDS) {
    const el = document.getElementById(id);
    if (el && !slots.toolbar.host && !slots.banner.host && !slots.chip.host && !slots.deck.host) {
      // Don't purge while our own hosts haven't mounted yet (keeps something
      // on screen during transition).
      continue;
    }
    if (el) el.remove();
  }
}

function shouldRun(): boolean {
  return /(^|\.)shopee\.com\.br$/i.test(window.location.hostname);
}

// Global version flag — probeable from page context. Lets us verify which
// extension version is actually executing on a given tab.
const VOLT_VERSION =
  (chrome?.runtime?.getManifest?.() as { version?: string } | undefined)?.version ??
  'unknown';
try {
  (window as unknown as { __VOLT_VERSION?: string }).__VOLT_VERSION = VOLT_VERSION;
  // eslint-disable-next-line no-console
  console.log(
    `%c[Volt] content script v${VOLT_VERSION} loaded`,
    'background:#fb700b;color:#fff;padding:2px 6px;border-radius:3px;font-weight:700',
  );
} catch {
  /* swallow */
}

function makeShadowHost(
  id: string,
  display: 'block' | 'inline-block' = 'block',
): {
  host: HTMLDivElement;
  mountNode: HTMLDivElement;
} {
  const host = document.createElement('div');
  host.id = id;
  // `display: contents` would remove the host's box and BREAK shadow DOM
  // rendering in some Chromium builds. Use `block` (full-width children:
  // toolbar/banner/deck) or `inline-block` (chip in buyer-bar flex row).
  host.style.display = display;

  const shadow = host.attachShadow({ mode: 'open' });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(inlineCss);
    (shadow as ShadowRoot & { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets = [sheet];
  } catch {
    const style = document.createElement('style');
    style.textContent = inlineCss;
    shadow.appendChild(style);
  }

  const mountNode = document.createElement('div');
  shadow.appendChild(mountNode);
  return { host, mountNode };
}

function mountToolbar(): void {
  const wrap = shopee.getInputWrap();
  if (!wrap) return;
  const existing = document.getElementById(slots.toolbar.hostId);
  if (existing) {
    if (existing.parentElement === wrap) return;
    try { slots.toolbar.root?.unmount(); } catch { /* swallow */ }
    existing.remove();
    slots.toolbar.host = null;
    slots.toolbar.root = null;
  }

  const { host, mountNode } = makeShadowHost(slots.toolbar.hostId);
  // Inserir como PRIMEIRO filho do input wrap → toolbar fica acima da textarea
  wrap.insertBefore(host, wrap.firstChild);
  slots.toolbar.host = host;
  slots.toolbar.root = createRoot(mountNode);
  slots.toolbar.root.render(
    <StrictMode>
      <Toolbar />
    </StrictMode>,
  );
}

function mountBanner(): void {
  const wrap = shopee.getInputWrap();
  if (!wrap || !wrap.parentElement) return;
  const existing = document.getElementById(slots.banner.hostId);
  if (existing) {
    if (existing.parentElement === wrap.parentElement && existing.nextElementSibling === wrap) return;
    try { slots.banner.root?.unmount(); } catch { /* swallow */ }
    existing.remove();
    slots.banner.host = null;
    slots.banner.root = null;
  }

  const { host, mountNode } = makeShadowHost(slots.banner.hostId);
  // Inserir ANTES do input wrap inteiro → banner fica acima da toolbar
  wrap.parentElement.insertBefore(host, wrap);
  slots.banner.host = host;
  slots.banner.root = createRoot(mountNode);
  slots.banner.root.render(
    <StrictMode>
      <Banner />
    </StrictMode>,
  );
}

function mountBuyerChip(): void {
  const bar = shopee.getBuyerInfoBar();
  if (!bar) return;
  const existing = document.getElementById(slots.chip.hostId);
  if (existing) {
    if (existing.parentElement === bar) return;
    try { slots.chip.root?.unmount(); } catch { /* swallow */ }
    existing.remove();
    slots.chip.host = null;
    slots.chip.root = null;
  }

  // inline-block so the chip sits next to the existing R$ X (X pedido) text
  // rather than wrapping to its own row.
  const { host, mountNode } = makeShadowHost(slots.chip.hostId, 'inline-block');
  host.style.verticalAlign = 'middle';
  host.style.marginLeft = '8px';
  bar.appendChild(host);
  slots.chip.host = host;
  slots.chip.root = createRoot(mountNode);
  slots.chip.root.render(
    <StrictMode>
      <BuyerChip />
    </StrictMode>,
  );
}

/**
 * Sample the live Shopee DOM to extract the horizontal padding, background,
 * and inter-message gap used by real seller messages — then expose those as
 * CSS custom properties on the deck host. The bubbles inside the shadow root
 * pick them up (`var(--vi-msg-pad-x)` etc.) so they line up PIXEL-PERFECT
 * with native messages, even if Shopee tweaks padding in a future build.
 */
function syncShopeeMetrics(host: HTMLElement, msgsContainer: HTMLElement): void {
  try {
    const sellerSample = msgsContainer.querySelector<HTMLElement>(
      '[data-cy="webchat-message-send"]',
    );
    const containerStyles = window.getComputedStyle(msgsContainer);
    const parentStyles = msgsContainer.parentElement
      ? window.getComputedStyle(msgsContainer.parentElement)
      : null;
    const bg =
      normalizeBackground(containerStyles.backgroundColor) ??
      normalizeBackground(parentStyles?.backgroundColor) ??
      '#f3f3f3';
    host.style.width = '100%';
    host.style.flexShrink = '0';
    host.style.boxSizing = 'border-box';
    host.style.backgroundColor = bg;
    host.style.setProperty('--vi-msg-bg', bg);

    if (sellerSample) {
      const containerRect = msgsContainer.getBoundingClientRect();
      const bubbleRect = sellerSample.getBoundingClientRect();
      const rightGap = Math.round(containerRect.right - bubbleRect.right);
      const leftPad = parseFloat(containerStyles.paddingLeft) || 16;
      if (Number.isFinite(rightGap) && rightGap >= 0 && rightGap < containerRect.width / 2) {
        host.style.setProperty('--vi-msg-pad-r', `${Math.max(8, rightGap)}px`);
        host.style.setProperty('--vi-msg-pad-l', `${leftPad}px`);
      }

      const bubbleStyles = window.getComputedStyle(sellerSample);
      const bubbleBg = normalizeBackground(bubbleStyles.backgroundColor);
      if (bubbleBg) host.style.setProperty('--vi-seller-bubble-bg', bubbleBg);
      if (bubbleStyles.color) host.style.setProperty('--vi-seller-bubble-fg', bubbleStyles.color);

      // Inter-message vertical gap: read margin-bottom of the bubble itself.
      const mb =
        parseFloat(bubbleStyles.marginBottom) ||
        parseFloat(bubbleStyles.marginTop) ||
        8;
      host.style.setProperty('--vi-msg-gap', `${mb}px`);
    }
  } catch {
    /* swallow — fallback CSS values cover this */
  }
}

function normalizeBackground(value: string | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (!v || v === 'transparent' || v === 'rgba(0, 0, 0, 0)') return null;
  return v;
}

/**
 * Mount the SuggestionDeck as the stable sibling between Shopee's messages
 * surface and the input footer. This avoids ReactVirtualized culling and
 * scroll fights while runtime CSS metrics make the bubbles look native.
 */
function mountSuggestionDeck(): void {
  const msgsContainer = document.querySelector<HTMLElement>(
    '[data-cy="webchat-conversation-detail-message-container"]',
  );
  if (!msgsContainer || !msgsContainer.parentElement) {
    if (slots.deck.host) {
      slots.deck.root?.unmount();
      slots.deck.host.remove();
      slots.deck.root = null;
      slots.deck.host = null;
    }
    return;
  }

  // **Mount strategy (final):** sibling of messages container, BEFORE the
  // input wrap. Inside the chat wrapper (`webchat-conversation-detail-chat`)
  // the layout is `[messages-container][input]`. We insert as
  // `[messages-container][deck][input]` so the deck pushes the input down
  // — visually the deck sits at the bottom of the chat area, above the
  // textarea, in normal layout flow.
  //
  // Why NOT inside messages-container:
  //   - Shopee sets it to `overflow:visible` with FIXED height. Anything
  //     we add inside renders BELOW the container's box bounds, into dead
  //     space underneath the input wrap. (That's the bug from v0.1.29
  //     where bubbles appeared at y=900+.)
  //
  // Why this WORKS:
  //   - The chat wrapper is a flex column. Inserting between msgs and
  //     input grows the wrapper naturally. Input slides down. Deck visible.
  //   - No competition with Shopee's #message-virtualized-list scroll.
  //   - Visual continuity is achieved via CSS: same background as the
  //     messages container, zero gap above, sibling-of-messages padding.
  const targetParent = msgsContainer.parentElement;
  // Use nextElementSibling consistently (skips text/whitespace nodes that
  // would otherwise make the equality check below fail spuriously and
  // re-trigger pointless DOM moves on every ensureMounts cycle — M5).
  const targetAnchor = msgsContainer.nextElementSibling;

  const existing = document.getElementById(slots.deck.hostId);
  if (existing) {
    // B3 FIX: if the parent changed (Shopee tore down + recreated the chat
    // wrapper on buyer switch), unmount the React root so the new mount
    // creates a FRESH component instance. Otherwise the old root keeps
    // observing stale DOM/state.
    const parentChanged = existing.parentElement !== targetParent;
    if (parentChanged) {
      try { slots.deck.root?.unmount(); } catch { /* swallow */ }
      try { slots.deck.metricsObserver?.disconnect(); } catch { /* swallow */ }
      try { existing.remove(); } catch { /* swallow */ }
      slots.deck.root = null;
      slots.deck.host = null;
      slots.deck.metricsObserver = null;
      // Fall through to fresh mount below.
    } else {
      const correctAnchor = msgsContainer.nextElementSibling === existing;
      if (!correctAnchor) {
        targetParent.insertBefore(existing, targetAnchor);
      }
      syncShopeeMetrics(existing, msgsContainer);
      return;
    }
  }

  const { host, mountNode } = makeShadowHost(slots.deck.hostId);
  host.setAttribute('data-volt-keep', '1');
  host.setAttribute('data-cy', 'volt-suggestion-deck');
  targetParent.insertBefore(host, targetAnchor);
  slots.deck.host = host;
  slots.deck.root = createRoot(mountNode);
  slots.deck.root.render(
    <StrictMode>
      <SuggestionDeck />
    </StrictMode>,
  );

  syncShopeeMetrics(host, msgsContainer);

  // B4 FIX: dispose any previous metrics observer before creating a new
  // one — previous version leaked an observer per mount, causing CSS-var
  // thrashing as the page lived longer.
  try {
    slots.deck.metricsObserver?.disconnect();
  } catch {
    /* swallow */
  }
  try {
    let metricsRaf = 0;
    const scheduleMetricsSync = () => {
      if (metricsRaf) return;
      metricsRaf = requestAnimationFrame(() => {
        metricsRaf = 0;
        if (!host.isConnected || !msgsContainer.isConnected) return;
        syncShopeeMetrics(host, msgsContainer);
      });
    };
    const obs = new MutationObserver(() => {
      scheduleMetricsSync();
    });
    obs.observe(msgsContainer, { childList: true, subtree: true });
    slots.deck.metricsObserver = obs;
  } catch {
    /* swallow */
  }
}

function ensureMounts(): void {
  if (!shouldRun()) return;
  mountToolbar();
  mountBanner();
  mountBuyerChip();
  mountSuggestionDeck();
  // After our own hosts are mounted, purge any leftover legacy hosts from
  // a parallel-installed older Volt extension.
  purgeLegacyHosts();
}

function areMountsHealthy(): boolean {
  const wrap = shopee.getInputWrap();
  const msgsContainer = document.querySelector<HTMLElement>(
    '[data-cy="webchat-conversation-detail-message-container"]',
  );
  const toolbar = document.getElementById(slots.toolbar.hostId);
  const banner = document.getElementById(slots.banner.hostId);
  const chip = document.getElementById(slots.chip.hostId);
  const deck = document.getElementById(slots.deck.hostId);

  if (!wrap || !toolbar || toolbar.parentElement !== wrap) return false;
  if (!banner || banner.nextElementSibling !== wrap) return false;
  if (!chip || !chip.isConnected) return false;
  if (!msgsContainer) return !deck;
  return !!deck && deck.parentElement === msgsContainer.parentElement && msgsContainer.nextElementSibling === deck;
}

// ---------------------------------------------------------------------------
// Auth + Shopee snapshot wiring

async function refreshAuth(): Promise<void> {
  try {
    const { user, authenticated } = await sendMessage({ type: 'auth:getUser' });
    panelStore.patch({
      user: authenticated ? user : null,
      authChecked: true,
    });
  } catch {
    panelStore.patch({ user: null, authChecked: true });
  }
}

let chatUnsub: (() => void) | null = null;
function startChatWatcher(): void {
  if (chatUnsub) return;
  chatUnsub = shopee.watchChatChanges((snap) => {
    panelStore.setBuyer({
      buyerId: snap.buyerId,
      buyerName: snap.buyerName,
      scraped: snap.messages,
      product: snap.product,
      order: snap.order,
    });
  });
}

// ---------------------------------------------------------------------------
// Boot

/** Hydrate persisted preferences (tone/length) from chrome.storage so the
 * user's last choice survives extension reloads. Loaded BEFORE first auth
 * check so the deck uses the right defaults from the very first generation. */
async function hydratePreferences(): Promise<void> {
  try {
    const [tone, length, useEmojis] = await Promise.all([
      storage.get('voltDefaultTone'),
      storage.get('voltDefaultLength'),
      storage.get('voltUseEmojis'),
    ]);
    if (tone) panelStore.set('tone', tone);
    if (length) panelStore.set('length', length);
    if (typeof useEmojis === 'boolean') panelStore.set('useEmojis', useEmojis);
  } catch {
    /* swallow */
  }
}

function boot(): void {
  if (!shouldRun()) return;

  void hydratePreferences();
  void refreshAuth();
  // Refresh on tab focus / visibility change instead of polling every 5s
  // (reviewer flag #6 — saves backend hits with many open Shopee tabs).
  window.addEventListener('focus', () => void refreshAuth());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refreshAuth();
  });

  startChatWatcher();
  ensureMounts();
  // eslint-disable-next-line no-console
  console.log('[Volt] inline integration mounted');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

// ---------------------------------------------------------------------------
// SPA / DOM reactivity — Shopee remonta nodes em troca de chat ou navegação

let scheduled = false;
function scheduleEnsure(): void {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    // Skip only when hosts are both present and still anchored to the current
    // Shopee nodes. Presence alone is not enough after SPA remounts.
    if (areMountsHealthy()) return;
    ensureMounts();
  });
}

const MOUNT_AREA_SELECTOR = [
  '[data-cy="webchat-conversation-body"]',
  '[data-cy="webchat-conversation-detail-chat"]',
  '[data-cy="webchat-conversation-detail-input"]',
  '[data-cy="webchat-conversation-detail-message-container"]',
  '[data-cy="webchat-conversation-cell-name"]',
].join(',');

function elementIsInMountArea(el: Element): boolean {
  return el.matches(MOUNT_AREA_SELECTOR) || !!el.closest(MOUNT_AREA_SELECTOR);
}

function nodeIsInMountArea(node: Node): boolean {
  if (node instanceof Element) return elementIsInMountArea(node);
  return !!node.parentElement && elementIsInMountArea(node.parentElement);
}

function nodeContainsMountArea(node: Node): boolean {
  if (node instanceof Element) {
    return elementIsInMountArea(node) || !!node.querySelector(MOUNT_AREA_SELECTOR);
  }
  return nodeIsInMountArea(node);
}

function mutationTouchesMountArea(mutation: MutationRecord): boolean {
  if (nodeIsInMountArea(mutation.target)) return true;
  for (const node of mutation.addedNodes) {
    if (nodeContainsMountArea(node)) return true;
  }
  for (const node of mutation.removedNodes) {
    if (nodeContainsMountArea(node)) return true;
  }
  return false;
}

const mo = new MutationObserver((muts) => {
  // Only react when the chat container OR input wrap are touched — ignore
  // mutations elsewhere in the page (sidebars, recommendation widgets,
  // tooltips, etc.). Check added/removed nodes too because Shopee often
  // attaches whole subtrees from a body-level mutation target.
  for (const mutation of muts) {
    if (mutation.addedNodes.length === 0 && mutation.removedNodes.length === 0) continue;
    if (mutationTouchesMountArea(mutation)) {
      scheduleEnsure();
      break;
    }
  }
});
mo.observe(document.body, { childList: true, subtree: true });

const HISTORY_EVT = 'volt:locationchange';
const origPush = history.pushState;
const origReplace = history.replaceState;
history.pushState = function (...args) {
  const r = origPush.apply(this, args as Parameters<typeof origPush>);
  window.dispatchEvent(new Event(HISTORY_EVT));
  return r;
};
history.replaceState = function (...args) {
  const r = origReplace.apply(this, args as Parameters<typeof origReplace>);
  window.dispatchEvent(new Event(HISTORY_EVT));
  return r;
};
window.addEventListener('popstate', scheduleEnsure);
window.addEventListener(HISTORY_EVT, scheduleEnsure);

// Watchdog defensivo — Shopee pode remover os hosts em re-render
window.setInterval(scheduleEnsure, 3000);
