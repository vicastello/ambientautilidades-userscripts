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
import { suggestionKey } from './inline/buildPrompt';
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
  resizeObserver?: ResizeObserver | null;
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

const VOLT_EMPTY_STATE_STYLE_ID = 'volt-shopee-ai-empty-state-style';
const SHOPEE_AI_EMPTY_TITLE_RE = /AI helps with faster and better response/i;
const SHOPEE_AI_EMPTY_SUBTITLE_RE =
  /Chat AI Assistant provides 24\/7 pre-sales and post-sales customer support/i;
const SHOPEE_AI_EMPTY_BUTTON_RE = /Enable Chat AI Assistant/i;
const VOLT_LOGO_MARK_PATH =
  'M575,53.62l-74.39,128.85-105.35,182.46-74.39,128.84c-13.76,23.83-48.16,23.83-61.91,0l-64.07-110.97c-6.29-10.89-6.39-24.26-.29-35.23l60.49-104.79c15.48-26.81-3.87-60.32-34.83-60.32h-120.4c-12.77,0-24.57-6.81-30.96-17.87L4.84,53.62C-8.92,29.79,8.28,0,35.8,0h128.14c11.02,0,21.31,5.07,28.03,13.57l87.2,151.03c.88,1.52,1.86,2.97,2.94,4.32,6.72,8.49,17.01,13.55,28.02,13.55h75.47c27.52,0,44.72-29.79,30.96-53.62l-43.43-75.23c-12.25-21.22.04-47.16,22.31-52.59,2.74-.67,5.63-1.03,8.65-1.03h139.98c27.52,0,44.72,29.79,30.96,53.62Z';
const VOLT_LOGO_WORDMARK_PATHS = [
  'M990.29,430.21h-46.8c-14.56,0-27.96-7.91-35.01-20.64l-183.75-332.32h87.72l155.72,286h2.08l152.6-286h86.69l-184.26,332.36c-7.05,12.72-20.44,20.6-34.98,20.6Z',
  'M1435.58,434.36c-194.65,0-223.72-21.8-223.72-175.44v-10.38c0-154.16,29.07-175.44,223.72-175.44h15.57c194.65,0,223.72,21.28,223.72,175.44v10.38c0,154.16-29.07,175.44-223.72,175.44h-15.57ZM1448.56,373.63c137.03,0,148.45-9.86,148.45-117.31v-5.71c0-108.48-11.42-117.83-148.45-117.83h-10.38c-136.51,0-148.45,9.34-148.45,117.83v5.71c0,107.44,11.94,117.31,148.45,117.31h10.38Z',
  'M2053.16,430.21h-332.72V77.24h77.34v291.71h255.38v61.25Z',
  'M2218.27,430.21h-77.34V137.97h-162.47v-60.73h402.27v60.73h-162.47v292.23Z',
];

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

function ensureVoltEmptyStateStyle(): void {
  if (document.getElementById(VOLT_EMPTY_STATE_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = VOLT_EMPTY_STATE_STYLE_ID;
  // v3 — editorial / restrained, aligned with voltbr.com:
  // flat surfaces, single accent, generous whitespace, numbered process,
  // window-chrome product mockup, "antes/com Volt" comparison.
  style.textContent = `
    .volt-shopee-ai-empty-state {
      --vx-bg: #ffffff;
      --vx-bg-warm: #faf7f3;
      --vx-ink: #0d1117;
      --vx-ink-2: #1a1f2c;
      --vx-body: #4b5563;
      --vx-muted: #8b95a5;
      --vx-line: #ececec;
      --vx-line-2: #e2e2e2;
      --vx-accent: #fb700b;
      --vx-accent-ink: #c2570a;
      --vx-accent-soft: #fff5eb;
      --vx-radius-sm: 6px;
      --vx-radius-md: 10px;
      --vx-radius-lg: 14px;
      --vx-radius-xl: 20px;

      display: flex !important;
      flex-direction: column !important;
      align-items: center !important;
      justify-content: flex-start !important;
      min-height: 430px !important;
      padding: 36px 28px 32px !important;
      box-sizing: border-box !important;
      color: var(--vx-ink) !important;
      text-align: left !important;
      background: var(--vx-bg) !important;
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI Variable", "Segoe UI", Roboto, system-ui, sans-serif !important;
      font-feature-settings: "ss01", "cv11" !important;
    }
    .volt-shopee-ai-empty-state__panel {
      width: min(100%, 720px) !important;
      display: flex !important;
      flex-direction: column !important;
      align-items: stretch !important;
      gap: 28px !important;
    }

    /* === Top bar === */
    .volt-shopee-ai-empty-state__topbar {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 12px !important;
      padding-bottom: 16px !important;
      border-bottom: 1px solid var(--vx-line) !important;
    }
    .volt-shopee-ai-empty-state__brand {
      display: inline-flex !important;
      align-items: baseline !important;
      gap: 10px !important;
      color: var(--vx-ink) !important;
    }
    .volt-shopee-ai-empty-state__brand svg {
      width: 92px !important;
      height: auto !important;
      display: block !important;
    }
    .volt-shopee-ai-empty-state__brand-rule {
      display: inline-block !important;
      width: 1px !important;
      height: 14px !important;
      background: var(--vx-line-2) !important;
      transform: translateY(2px) !important;
    }
    .volt-shopee-ai-empty-state__brand-tag {
      font-size: 11px !important;
      font-weight: 600 !important;
      color: var(--vx-muted) !important;
      letter-spacing: 0.02em !important;
      transform: translateY(2px) !important;
    }
    .volt-shopee-ai-empty-state__topmeta {
      display: inline-flex !important;
      align-items: center !important;
      gap: 10px !important;
      color: var(--vx-muted) !important;
      font-size: 11px !important;
      font-weight: 600 !important;
      letter-spacing: 0.04em !important;
    }
    .volt-shopee-ai-empty-state__topmeta-dot {
      width: 6px !important;
      height: 6px !important;
      border-radius: 50% !important;
      background: var(--vx-accent) !important;
    }

    /* === Editorial headline block === */
    .volt-shopee-ai-empty-state__hero {
      display: flex !important;
      flex-direction: column !important;
      gap: 14px !important;
    }
    .volt-shopee-ai-empty-state__eyebrow {
      display: inline-flex !important;
      align-items: center !important;
      gap: 8px !important;
      align-self: flex-start !important;
      color: var(--vx-accent) !important;
      font-size: 11px !important;
      font-weight: 700 !important;
      letter-spacing: 0.16em !important;
      text-transform: uppercase !important;
    }
    .volt-shopee-ai-empty-state__eyebrow::before {
      content: "" !important;
      width: 18px !important;
      height: 1px !important;
      background: var(--vx-accent) !important;
    }
    .volt-shopee-ai-empty-state__title {
      margin: 0 !important;
      max-width: 600px !important;
      font-size: 34px !important;
      line-height: 1.04 !important;
      font-weight: 800 !important;
      color: var(--vx-ink) !important;
      letter-spacing: -0.025em !important;
    }
    .volt-shopee-ai-empty-state__title em {
      font-style: normal !important;
      color: var(--vx-accent) !important;
    }
    .volt-shopee-ai-empty-state__lede {
      max-width: 580px !important;
      margin: 0 !important;
      font-size: 15px !important;
      line-height: 1.6 !important;
      color: var(--vx-body) !important;
    }

    /* === Numbered process (Volt-signature) === */
    .volt-shopee-ai-empty-state__steps {
      display: grid !important;
      grid-template-columns: repeat(3, 1fr) !important;
      gap: 0 !important;
      padding: 0 !important;
      margin: 0 !important;
      list-style: none !important;
      border-top: 1px solid var(--vx-line) !important;
      border-bottom: 1px solid var(--vx-line) !important;
    }
    .volt-shopee-ai-empty-state__step {
      display: flex !important;
      flex-direction: column !important;
      gap: 8px !important;
      padding: 18px 18px 18px 0 !important;
      border-right: 1px solid var(--vx-line) !important;
    }
    .volt-shopee-ai-empty-state__step:nth-child(1) { padding-right: 18px !important; }
    .volt-shopee-ai-empty-state__step:nth-child(n+2) { padding-left: 18px !important; }
    .volt-shopee-ai-empty-state__step:last-child { border-right: 0 !important; padding-right: 0 !important; }
    .volt-shopee-ai-empty-state__step-num {
      font-size: 11px !important;
      font-weight: 700 !important;
      color: var(--vx-accent) !important;
      letter-spacing: 0.16em !important;
      font-feature-settings: "tnum" !important;
    }
    .volt-shopee-ai-empty-state__step-title {
      font-size: 14px !important;
      font-weight: 700 !important;
      color: var(--vx-ink) !important;
      line-height: 1.25 !important;
      letter-spacing: -0.01em !important;
    }
    .volt-shopee-ai-empty-state__step-desc {
      font-size: 12.5px !important;
      font-weight: 400 !important;
      color: var(--vx-body) !important;
      line-height: 1.5 !important;
    }

    /* === Window-chrome product mockup === */
    .volt-shopee-ai-empty-state__mockup {
      width: 100% !important;
      box-sizing: border-box !important;
      border-radius: var(--vx-radius-lg) !important;
      border: 1px solid var(--vx-line-2) !important;
      background: var(--vx-bg-warm) !important;
      overflow: hidden !important;
      box-shadow: 0 1px 0 rgba(13,17,23,0.02), 0 18px 40px -28px rgba(13,17,23,0.18) !important;
    }
    .volt-shopee-ai-empty-state__mockup-bar {
      display: flex !important;
      align-items: center !important;
      gap: 10px !important;
      padding: 10px 14px !important;
      background: #fff !important;
      border-bottom: 1px solid var(--vx-line) !important;
    }
    .volt-shopee-ai-empty-state__mockup-dots {
      display: inline-flex !important;
      gap: 5px !important;
    }
    .volt-shopee-ai-empty-state__mockup-dot {
      width: 9px !important;
      height: 9px !important;
      border-radius: 50% !important;
      background: #e2e2e2 !important;
    }
    .volt-shopee-ai-empty-state__mockup-dot:nth-child(1) { background: #ff5f57 !important; }
    .volt-shopee-ai-empty-state__mockup-dot:nth-child(2) { background: #febc2e !important; }
    .volt-shopee-ai-empty-state__mockup-dot:nth-child(3) { background: #28c840 !important; }
    .volt-shopee-ai-empty-state__mockup-title {
      flex: 1 !important;
      text-align: center !important;
      font-size: 11px !important;
      font-weight: 600 !important;
      color: var(--vx-muted) !important;
      letter-spacing: 0.02em !important;
    }
    .volt-shopee-ai-empty-state__mockup-tag {
      display: inline-flex !important;
      align-items: center !important;
      height: 20px !important;
      padding: 0 8px !important;
      border-radius: 4px !important;
      background: var(--vx-bg-warm) !important;
      color: var(--vx-muted) !important;
      font-size: 10px !important;
      font-weight: 700 !important;
      letter-spacing: 0.04em !important;
      text-transform: uppercase !important;
    }
    .volt-shopee-ai-empty-state__mockup-body {
      padding: 18px !important;
      display: flex !important;
      flex-direction: column !important;
      gap: 14px !important;
    }
    .volt-shopee-ai-empty-state__bubble {
      align-self: flex-start !important;
      max-width: 78% !important;
      padding: 10px 14px !important;
      border-radius: 14px 14px 14px 4px !important;
      background: #fff !important;
      border: 1px solid var(--vx-line) !important;
      color: var(--vx-ink-2) !important;
      font-size: 13.5px !important;
      line-height: 1.45 !important;
    }
    .volt-shopee-ai-empty-state__bubble-meta {
      display: block !important;
      font-size: 10.5px !important;
      font-weight: 600 !important;
      color: var(--vx-muted) !important;
      letter-spacing: 0.02em !important;
      margin-bottom: 4px !important;
    }
    .volt-shopee-ai-empty-state__suggestion {
      align-self: stretch !important;
      padding: 16px !important;
      border-radius: 12px !important;
      background: #fff !important;
      border: 1px solid var(--vx-line-2) !important;
      box-shadow: 0 1px 0 rgba(13,17,23,0.02) !important;
      display: flex !important;
      flex-direction: column !important;
      gap: 12px !important;
      position: relative !important;
    }
    .volt-shopee-ai-empty-state__suggestion::before {
      content: "" !important;
      position: absolute !important;
      left: 0 !important;
      top: 14px !important;
      bottom: 14px !important;
      width: 3px !important;
      border-radius: 0 3px 3px 0 !important;
      background: var(--vx-accent) !important;
    }
    .volt-shopee-ai-empty-state__suggestion-head {
      display: flex !important;
      align-items: center !important;
      gap: 10px !important;
    }
    .volt-shopee-ai-empty-state__suggestion-mark {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      width: 18px !important;
      height: 18px !important;
      flex-shrink: 0 !important;
    }
    .volt-shopee-ai-empty-state__suggestion-mark svg {
      width: 18px !important;
      height: auto !important;
      display: block !important;
    }
    .volt-shopee-ai-empty-state__suggestion-author {
      font-size: 12px !important;
      font-weight: 700 !important;
      color: var(--vx-ink) !important;
      letter-spacing: -0.005em !important;
    }
    .volt-shopee-ai-empty-state__suggestion-author span {
      color: var(--vx-muted) !important;
      font-weight: 500 !important;
      margin-left: 6px !important;
    }
    .volt-shopee-ai-empty-state__suggestion-latency {
      margin-left: auto !important;
      font-size: 11px !important;
      font-weight: 600 !important;
      color: var(--vx-muted) !important;
      font-feature-settings: "tnum" !important;
    }
    .volt-shopee-ai-empty-state__suggestion-text {
      margin: 0 !important;
      color: var(--vx-ink-2) !important;
      font-size: 14px !important;
      line-height: 1.55 !important;
      font-weight: 400 !important;
    }
    .volt-shopee-ai-empty-state__suggestion-foot {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 12px !important;
      padding-top: 10px !important;
      border-top: 1px solid var(--vx-line) !important;
    }
    .volt-shopee-ai-empty-state__suggestion-tags {
      display: inline-flex !important;
      gap: 14px !important;
      flex-wrap: wrap !important;
    }
    .volt-shopee-ai-empty-state__suggestion-tag {
      font-size: 11px !important;
      font-weight: 500 !important;
      color: var(--vx-body) !important;
      letter-spacing: 0.01em !important;
    }
    .volt-shopee-ai-empty-state__suggestion-tag strong {
      color: var(--vx-muted) !important;
      font-weight: 600 !important;
      margin-right: 4px !important;
    }
    .volt-shopee-ai-empty-state__suggestion-cta {
      display: inline-flex !important;
      align-items: center !important;
      gap: 6px !important;
      color: var(--vx-accent) !important;
      font-size: 12px !important;
      font-weight: 700 !important;
      letter-spacing: -0.005em !important;
    }
    .volt-shopee-ai-empty-state__suggestion-cta svg {
      width: 11px !important;
      height: 11px !important;
    }

    /* === Antes / Com Volt comparison === */
    .volt-shopee-ai-empty-state__compare {
      display: grid !important;
      grid-template-columns: 1fr 1fr !important;
      gap: 0 !important;
    }
    .volt-shopee-ai-empty-state__compare-col {
      display: flex !important;
      flex-direction: column !important;
      gap: 10px !important;
      padding: 4px 20px !important;
    }
    .volt-shopee-ai-empty-state__compare-col + .volt-shopee-ai-empty-state__compare-col {
      border-left: 1px solid var(--vx-line) !important;
    }
    .volt-shopee-ai-empty-state__compare-label {
      font-size: 10.5px !important;
      font-weight: 700 !important;
      color: var(--vx-muted) !important;
      letter-spacing: 0.16em !important;
      text-transform: uppercase !important;
      margin-bottom: 4px !important;
    }
    .volt-shopee-ai-empty-state__compare-col--volt .volt-shopee-ai-empty-state__compare-label {
      color: var(--vx-accent) !important;
    }
    .volt-shopee-ai-empty-state__compare-row {
      display: flex !important;
      align-items: flex-start !important;
      gap: 10px !important;
      font-size: 13px !important;
      line-height: 1.45 !important;
      color: var(--vx-body) !important;
    }
    .volt-shopee-ai-empty-state__compare-row strong {
      color: var(--vx-ink) !important;
      font-weight: 700 !important;
    }
    .volt-shopee-ai-empty-state__compare-icon {
      flex-shrink: 0 !important;
      width: 14px !important;
      height: 14px !important;
      margin-top: 3px !important;
      color: var(--vx-muted) !important;
    }
    .volt-shopee-ai-empty-state__compare-col--volt .volt-shopee-ai-empty-state__compare-icon {
      color: var(--vx-accent) !important;
    }
    .volt-shopee-ai-empty-state__compare-icon svg {
      width: 100% !important;
      height: 100% !important;
      display: block !important;
    }

    /* === Actions === */
    .volt-shopee-ai-empty-state__actions {
      display: flex !important;
      align-items: center !important;
      justify-content: flex-start !important;
      gap: 14px !important;
      flex-wrap: wrap !important;
    }
    .volt-shopee-ai-empty-state__button {
      height: 44px !important;
      border-radius: var(--vx-radius-md) !important;
      padding: 0 20px !important;
      border: 1px solid transparent !important;
      font-size: 13.5px !important;
      font-weight: 700 !important;
      font-family: inherit !important;
      letter-spacing: -0.005em !important;
      cursor: pointer !important;
      display: inline-flex !important;
      align-items: center !important;
      gap: 10px !important;
      transition: background .15s ease, border-color .15s ease, color .15s ease, transform .15s ease !important;
    }
    .volt-shopee-ai-empty-state__button svg {
      width: 14px !important;
      height: 14px !important;
    }
    .volt-shopee-ai-empty-state__button:focus-visible {
      outline: 2px solid var(--vx-accent) !important;
      outline-offset: 2px !important;
    }
    .volt-shopee-ai-empty-state__button--primary {
      background: var(--vx-accent) !important;
      color: #fff !important;
      box-shadow: 0 1px 2px rgba(13,17,23,0.10), 0 8px 20px -10px rgba(251,112,11,0.45) !important;
    }
    .volt-shopee-ai-empty-state__button--primary:hover {
      background: #e36105 !important;
    }
    .volt-shopee-ai-empty-state__button--secondary {
      background: #fff !important;
      color: var(--vx-ink) !important;
      border-color: var(--vx-line-2) !important;
    }
    .volt-shopee-ai-empty-state__button--secondary:hover {
      border-color: var(--vx-ink) !important;
    }
    .volt-shopee-ai-empty-state__link {
      display: inline-flex !important;
      align-items: center !important;
      gap: 6px !important;
      background: none !important;
      border: 0 !important;
      padding: 6px 2px !important;
      color: var(--vx-body) !important;
      font-size: 12.5px !important;
      font-weight: 600 !important;
      font-family: inherit !important;
      cursor: pointer !important;
      letter-spacing: -0.005em !important;
      border-bottom: 1px solid transparent !important;
      transition: color .15s ease, border-color .15s ease !important;
    }
    .volt-shopee-ai-empty-state__link svg {
      width: 11px !important;
      height: 11px !important;
    }
    .volt-shopee-ai-empty-state__link:hover {
      color: var(--vx-ink) !important;
      border-bottom-color: var(--vx-ink) !important;
    }

    /* === Footer === */
    .volt-shopee-ai-empty-state__footer {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 12px !important;
      flex-wrap: wrap !important;
      color: var(--vx-muted) !important;
      font-size: 11px !important;
      font-weight: 500 !important;
      letter-spacing: 0.02em !important;
      padding-top: 16px !important;
      border-top: 1px solid var(--vx-line) !important;
    }
    .volt-shopee-ai-empty-state__footer-list {
      display: inline-flex !important;
      align-items: center !important;
      flex-wrap: wrap !important;
      gap: 0 !important;
    }
    .volt-shopee-ai-empty-state__footer-list span + span::before {
      content: "—" !important;
      margin: 0 10px !important;
      color: var(--vx-line-2) !important;
    }
    .volt-shopee-ai-empty-state__footer-version {
      font-feature-settings: "tnum" !important;
    }

    /* === Responsive === */
    @media (max-width: 720px) {
      .volt-shopee-ai-empty-state {
        padding: 28px 20px 28px !important;
      }
      .volt-shopee-ai-empty-state__panel {
        gap: 24px !important;
      }
      .volt-shopee-ai-empty-state__title {
        font-size: 26px !important;
      }
    }
    @media (max-width: 560px) {
      .volt-shopee-ai-empty-state__steps {
        grid-template-columns: 1fr !important;
      }
      .volt-shopee-ai-empty-state__step {
        border-right: 0 !important;
        border-bottom: 1px solid var(--vx-line) !important;
        padding: 16px 0 !important;
      }
      .volt-shopee-ai-empty-state__step:nth-child(n+2) { padding-left: 0 !important; }
      .volt-shopee-ai-empty-state__step:last-child { border-bottom: 0 !important; }
      .volt-shopee-ai-empty-state__compare {
        grid-template-columns: 1fr !important;
      }
      .volt-shopee-ai-empty-state__compare-col + .volt-shopee-ai-empty-state__compare-col {
        border-left: 0 !important;
        border-top: 1px solid var(--vx-line) !important;
        padding-top: 16px !important;
        margin-top: 4px !important;
      }
      .volt-shopee-ai-empty-state__compare-col {
        padding: 4px 0 !important;
      }
      .volt-shopee-ai-empty-state__suggestion-foot {
        flex-direction: column !important;
        align-items: flex-start !important;
        gap: 10px !important;
      }
      .volt-shopee-ai-empty-state__actions {
        flex-direction: column !important;
        align-items: stretch !important;
      }
      .volt-shopee-ai-empty-state__button {
        justify-content: center !important;
      }
    }
  `;
  document.head.appendChild(style);
}

function voltWordmarkSvg(): string {
  const letters = VOLT_LOGO_WORDMARK_PATHS
    .map((path) => `<path d="${path}" fill="currentColor"></path>`)
    .join('');
  return `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2380.74 511.65" role="img" aria-label="Volt">
      <path d="${VOLT_LOGO_MARK_PATH}" fill="#fb700b"></path>
      ${letters}
    </svg>
  `;
}

/**
 * Inline SVG icon set for the empty-state panel. Each icon picks up
 * `currentColor` so the host element controls the tint. Kept tiny on
 * purpose — the panel renders synchronously before any user data loads,
 * so we can't depend on async asset fetches.
 */
const VOLT_ICONS: Record<string, string> = {
  arrowRight:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m13 5 7 7-7 7"/></svg>',
  arrowUpRight:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>',
  check:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m4 12 5 5L20 6"/></svg>',
  dash:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/></svg>',
};

/** Compact Volt mark (just the lightning bolt) for inline brand contexts —
 *  smaller and cleaner than the full wordmark. */
function voltMarkSvg(): string {
  return `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 700 511.65" role="img" aria-label="Volt">
      <path d="${VOLT_LOGO_MARK_PATH}" fill="#fb700b"/>
    </svg>
  `;
}

function openVoltSettings(): void {
  try {
    if (chrome?.runtime?.openOptionsPage) {
      void chrome.runtime.openOptionsPage();
      return;
    }
  } catch {
    /* fall through */
  }
  void sendMessage({ type: 'ui:openPopup', payload: { view: 'dashboard' } }).catch(() => {
    /* swallow */
  });
}

function openVoltUpgrade(): void {
  try {
    window.open('https://www.voltbr.com/#planos', '_blank', 'noopener,noreferrer');
    return;
  } catch {
    /* fall through */
  }
  void sendMessage({ type: 'ui:openPopup', payload: { view: 'plans' } }).catch(() => {
    /* swallow */
  });
}

function openVoltTour(): void {
  try {
    window.open('https://www.voltbr.com/#como-funciona', '_blank', 'noopener,noreferrer');
  } catch {
    /* swallow — tour is a nice-to-have, not critical */
  }
}

function findShopeeAiEmptyStateRoot(): HTMLElement | null {
  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>('div, span, p, h1, h2, h3'),
  );
  const title = candidates.find((el) => {
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    return text.length < 80 && SHOPEE_AI_EMPTY_TITLE_RE.test(text);
  });
  if (!title) return null;

  let root: HTMLElement | null = title.parentElement;
  for (let depth = 0; root && depth < 6; depth += 1, root = root.parentElement) {
    const text = (root.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (
      text.length < 600 &&
      SHOPEE_AI_EMPTY_TITLE_RE.test(text) &&
      SHOPEE_AI_EMPTY_SUBTITLE_RE.test(text) &&
      SHOPEE_AI_EMPTY_BUTTON_RE.test(text)
    ) {
      return root;
    }
  }
  return null;
}

function replaceShopeeAiEmptyState(): void {
  const root = findShopeeAiEmptyStateRoot();
  if (!root || root.dataset.voltEmptyState === VOLT_VERSION) return;

  ensureVoltEmptyStateStyle();
  root.dataset.voltEmptyState = VOLT_VERSION;
  root.classList.add('volt-shopee-ai-empty-state');

  const steps: ReadonlyArray<{ n: string; title: string; desc: string }> = [
    {
      n: '01',
      title: 'A Volt lê o chat',
      desc: 'Comprador, produto, histórico, frete e estoque — em tempo real.',
    },
    {
      n: '02',
      title: 'Sugere a resposta',
      desc: 'Tom da sua loja, em PT-BR, com regras de venda já aplicadas.',
    },
    {
      n: '03',
      title: 'Você só clica enviar',
      desc: 'Inserção em 1 clique no campo nativo da Shopee. Nada de copiar.',
    },
  ];

  const stepItems = steps
    .map(
      (s) => `
      <li class="volt-shopee-ai-empty-state__step">
        <span class="volt-shopee-ai-empty-state__step-num">${s.n}</span>
        <span class="volt-shopee-ai-empty-state__step-title">${s.title}</span>
        <span class="volt-shopee-ai-empty-state__step-desc">${s.desc}</span>
      </li>
    `,
    )
    .join('');

  const beforeRows = [
    '<strong>3–8 min</strong> por resposta',
    'Copia e cola entre planilhas',
    'Tom da resposta varia por atendente',
    'SAC infla junto com o volume',
  ];
  const afterRows = [
    '<strong>~10s</strong>, sugestão direta no chat',
    'Resposta pronta com produto e frete',
    'Tom da loja, sempre — fingerprint da marca',
    'IA escala 24/7 sem novo headcount',
  ];

  const compareItem = (
    text: string,
    icon: 'check' | 'dash',
  ): string => `
    <div class="volt-shopee-ai-empty-state__compare-row">
      <span class="volt-shopee-ai-empty-state__compare-icon" aria-hidden="true">${VOLT_ICONS[icon]}</span>
      <span>${text}</span>
    </div>
  `;

  root.innerHTML = `
    <div class="volt-shopee-ai-empty-state__panel" role="region" aria-label="Volt — assistente Shopee">

      <header class="volt-shopee-ai-empty-state__topbar">
        <div class="volt-shopee-ai-empty-state__brand">
          ${voltWordmarkSvg()}
          <span class="volt-shopee-ai-empty-state__brand-rule" aria-hidden="true"></span>
          <span class="volt-shopee-ai-empty-state__brand-tag">ERP multicanal · Brasil</span>
        </div>
        <span class="volt-shopee-ai-empty-state__topmeta">
          <span class="volt-shopee-ai-empty-state__topmeta-dot" aria-hidden="true"></span>
          v${VOLT_VERSION}
        </span>
      </header>

      <section class="volt-shopee-ai-empty-state__hero">
        <span class="volt-shopee-ai-empty-state__eyebrow">Chat IA · Shopee</span>
        <h2 class="volt-shopee-ai-empty-state__title">
          Atendimento que vende —<br/>sem você reescrever <em>a mesma resposta</em>.
        </h2>
        <p class="volt-shopee-ai-empty-state__lede">
          A Volt lê a conversa, o produto e o histórico do comprador, e devolve a resposta pronta no tom da sua loja. Direto no chat nativo da Shopee.
        </p>
      </section>

      <ol class="volt-shopee-ai-empty-state__steps">
        ${stepItems}
      </ol>

      <section class="volt-shopee-ai-empty-state__mockup" aria-label="Exemplo de sugestão da Volt">
        <div class="volt-shopee-ai-empty-state__mockup-bar">
          <span class="volt-shopee-ai-empty-state__mockup-dots" aria-hidden="true">
            <span class="volt-shopee-ai-empty-state__mockup-dot"></span>
            <span class="volt-shopee-ai-empty-state__mockup-dot"></span>
            <span class="volt-shopee-ai-empty-state__mockup-dot"></span>
          </span>
          <span class="volt-shopee-ai-empty-state__mockup-title">Chat — Shopee Seller Center</span>
          <span class="volt-shopee-ai-empty-state__mockup-tag">Exemplo</span>
        </div>
        <div class="volt-shopee-ai-empty-state__mockup-body">
          <div class="volt-shopee-ai-empty-state__bubble">
            <span class="volt-shopee-ai-empty-state__bubble-meta">Maria · há 2 min</span>
            tem em P? e o frete pra 04xxx-xxx?
          </div>

          <div class="volt-shopee-ai-empty-state__suggestion">
            <div class="volt-shopee-ai-empty-state__suggestion-head">
              <span class="volt-shopee-ai-empty-state__suggestion-mark" aria-hidden="true">${voltMarkSvg()}</span>
              <span class="volt-shopee-ai-empty-state__suggestion-author">Volt<span>sugeriu uma resposta</span></span>
              <span class="volt-shopee-ai-empty-state__suggestion-latency">2.1s</span>
            </div>
            <p class="volt-shopee-ai-empty-state__suggestion-text">
              Oi, Maria! Tem sim — P em estoque. Para 04xxx-xxx, o frete sai R$ 12,90 e chega em 3 dias úteis. Posso já reservar pra você?
            </p>
            <div class="volt-shopee-ai-empty-state__suggestion-foot">
              <div class="volt-shopee-ai-empty-state__suggestion-tags">
                <span class="volt-shopee-ai-empty-state__suggestion-tag"><strong>Tom</strong>amigável</span>
                <span class="volt-shopee-ai-empty-state__suggestion-tag"><strong>Tamanho</strong>curto</span>
                <span class="volt-shopee-ai-empty-state__suggestion-tag"><strong>Idioma</strong>PT-BR</span>
              </div>
              <span class="volt-shopee-ai-empty-state__suggestion-cta">
                Inserir no chat ${VOLT_ICONS.arrowRight}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section class="volt-shopee-ai-empty-state__compare" aria-label="Antes e depois com a Volt">
        <div class="volt-shopee-ai-empty-state__compare-col">
          <span class="volt-shopee-ai-empty-state__compare-label">Hoje, sem Volt</span>
          ${beforeRows.map((r) => compareItem(r, 'dash')).join('')}
        </div>
        <div class="volt-shopee-ai-empty-state__compare-col volt-shopee-ai-empty-state__compare-col--volt">
          <span class="volt-shopee-ai-empty-state__compare-label">Com Volt</span>
          ${afterRows.map((r) => compareItem(r, 'check')).join('')}
        </div>
      </section>

      <div class="volt-shopee-ai-empty-state__actions">
        <button type="button" class="volt-shopee-ai-empty-state__button volt-shopee-ai-empty-state__button--primary" data-volt-empty-action="upgrade">
          Assinar Volt — 3 dias grátis
          ${VOLT_ICONS.arrowRight}
        </button>
        <button type="button" class="volt-shopee-ai-empty-state__button volt-shopee-ai-empty-state__button--secondary" data-volt-empty-action="settings">
          Configurações
        </button>
        <button type="button" class="volt-shopee-ai-empty-state__link" data-volt-empty-action="tour">
          Como funciona ${VOLT_ICONS.arrowUpRight}
        </button>
      </div>

      <footer class="volt-shopee-ai-empty-state__footer">
        <span class="volt-shopee-ai-empty-state__footer-list">
          <span>Sem cartão no teste</span>
          <span>3 dias grátis · sem fidelidade</span>
          <span>LGPD · dados no Brasil</span>
        </span>
        <span class="volt-shopee-ai-empty-state__footer-version">voltbr.com</span>
      </footer>
    </div>
  `;
  root
    .querySelector<HTMLElement>('[data-volt-empty-action="upgrade"]')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openVoltUpgrade();
    });
  root
    .querySelector<HTMLElement>('[data-volt-empty-action="settings"]')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openVoltSettings();
    });
  root
    .querySelector<HTMLElement>('[data-volt-empty-action="tour"]')
    ?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openVoltTour();
    });
}

/**
 * Shopee renders chat messages in a ReactVirtualized scroll surface whose id
 * is literally "#message-virtualized-list". The suggestion deck must live
 * inside that scroll surface; mounting it as a sibling steals flex height from
 * the native list and collapses message scrolling.
 */
function getMessageVirtualList(
  msgsContainer: HTMLElement,
): { list: HTMLElement; inner: HTMLElement } | null {
  const list = msgsContainer.querySelector<HTMLElement>(
    '[id="#message-virtualized-list"]',
  );
  const inner = list?.querySelector<HTMLElement>(
    '.ReactVirtualized__Grid__innerScrollContainer',
  );
  return list && inner ? { list, inner } : null;
}

function numericStylePx(value: string | null | undefined): number {
  if (!value) return 0;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function setStyleIfChanged(
  el: HTMLElement,
  prop: string,
  value: string,
): void {
  if (el.style.getPropertyValue(prop) === value) return;
  el.style.setProperty(prop, value);
}

const VOLT_DECK_SPACER_ID = 'volt-inline-suggestion-deck-spacer-v2';

function getDeckSpacer(inner: HTMLElement): HTMLElement {
  const existing = inner.querySelector<HTMLElement>(`#${VOLT_DECK_SPACER_ID}`);
  if (existing) return existing;
  const spacer = document.createElement('div');
  spacer.id = VOLT_DECK_SPACER_ID;
  spacer.dataset.voltKeep = '1';
  spacer.setAttribute('aria-hidden', 'true');
  inner.appendChild(spacer);
  return spacer;
}

function removeDeckSpacer(): void {
  try {
    document.getElementById(VOLT_DECK_SPACER_ID)?.remove();
  } catch {
    /* keep Shopee rendering intact */
  }
}

function isEditableWheelTarget(event: WheelEvent): boolean {
  return event.composedPath().some((target) => {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName.toLowerCase();
    return (
      tag === 'input' ||
      tag === 'textarea' ||
      tag === 'select' ||
      target.isContentEditable
    );
  });
}

function wheelDeltaPx(event: WheelEvent, virtualList: HTMLElement): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return event.deltaY * 16;
  }
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return event.deltaY * virtualList.clientHeight;
  }
  return event.deltaY;
}

function scrollVirtualListByWheel(
  event: WheelEvent,
  virtualList: HTMLElement,
): boolean {
  if (event.defaultPrevented || isEditableWheelTarget(event)) return false;
  const delta = wheelDeltaPx(event, virtualList);
  if (!delta) return false;
  const maxScrollTop = Math.max(
    0,
    virtualList.scrollHeight - virtualList.clientHeight,
  );
  if (maxScrollTop <= 0) return false;
  const before = virtualList.scrollTop;
  const next = Math.min(maxScrollTop, Math.max(0, before + delta));
  if (next === before) return false;
  virtualList.scrollTop = next;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

function pointInsideElement(event: WheelEvent, el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  return (
    event.clientX >= rect.left &&
    event.clientX <= rect.right &&
    event.clientY >= rect.top &&
    event.clientY <= rect.bottom
  );
}

function pointInsideConversationScrollLane(
  event: WheelEvent,
  msgsContainer: HTMLElement,
  virtualList: HTMLElement,
): boolean {
  try {
    const inputWrap = shopee.getInputWrap();
    const msgRect = msgsContainer.getBoundingClientRect();
    const listRect = virtualList.getBoundingClientRect();
    const inputRect = inputWrap?.getBoundingClientRect();
    const left = Math.min(msgRect.left, listRect.left);
    const right = Math.max(msgRect.right, listRect.right);
    const top = Math.min(msgRect.top, listRect.top);
    const bottom = inputRect ? inputRect.top : Math.max(msgRect.bottom, listRect.bottom);
    return (
      event.clientX >= left &&
      event.clientX <= right &&
      event.clientY >= top &&
      event.clientY <= bottom
    );
  } catch {
    return false;
  }
}

function bindDocumentWheelForwarding(): void {
  if (document.documentElement.dataset.voltDocumentWheelForwarding === '1') return;
  document.documentElement.dataset.voltDocumentWheelForwarding = '1';
  document.addEventListener(
    'wheel',
    (event) => {
      const msgsContainer = document.querySelector<HTMLElement>(
        '[data-cy="webchat-conversation-detail-message-container"]',
      );
      const virtual = msgsContainer ? getMessageVirtualList(msgsContainer) : null;
      if (!msgsContainer || !virtual) return;
      if (
        !pointInsideElement(event, msgsContainer) &&
        !pointInsideElement(event, virtual.list) &&
        !pointInsideConversationScrollLane(event, msgsContainer, virtual.list)
      ) {
        return;
      }
      scrollVirtualListByWheel(event, virtual.list);
    },
    { capture: true, passive: false },
  );
}

function bindConversationWheelForwarding(msgsContainer: HTMLElement): void {
  bindDocumentWheelForwarding();
  if (msgsContainer.dataset.voltWheelForwarding === '1') return;
  msgsContainer.dataset.voltWheelForwarding = '1';
  msgsContainer.addEventListener(
    'wheel',
    (event) => {
      const virtual = getMessageVirtualList(msgsContainer);
      if (!virtual) return;
      scrollVirtualListByWheel(event, virtual.list);
    },
    { capture: true, passive: false },
  );
}

function bindDeckWheelForwarding(host: HTMLElement): void {
  if (host.dataset.voltWheelForwarding === '1') return;
  host.dataset.voltWheelForwarding = '1';
  host.addEventListener(
    'wheel',
    (event) => {
      const msgsContainer = document.querySelector<HTMLElement>(
        '[data-cy="webchat-conversation-detail-message-container"]',
      );
      const virtual = msgsContainer ? getMessageVirtualList(msgsContainer) : null;
      if (!virtual || host.parentElement !== virtual.inner) return;
      scrollVirtualListByWheel(event, virtual.list);
    },
    { capture: true, passive: false },
  );
}

function currentDeckPlacementKey(): string {
  const state = panelStore.getState();
  return [
    state.buyerId ?? '',
    suggestionKey(state.scraped, state.product, state.order),
  ].join('::');
}

function resetVirtualDeckPlacement(host: HTMLElement | null | undefined): void {
  if (!host) return;
  removeDeckSpacer();
  delete host.dataset.voltVirtualPlacementKey;
  delete host.dataset.voltVirtualBase;
  delete host.dataset.voltVirtualReserve;
  delete host.dataset.voltVirtualHeight;
  delete host.dataset.voltVirtualHostHeight;
  delete host.dataset.voltVirtualSafeArea;
  delete host.dataset.voltVirtualAutoRevealed;
  host.style.top = '0px';
}

function virtualRowsEnd(inner: HTMLElement, host: HTMLElement): number {
  let end = 0;
  for (const child of Array.from(inner.children)) {
    if (
      child === host ||
      !(child instanceof HTMLElement) ||
      child.id === VOLT_DECK_SPACER_ID
    ) {
      continue;
    }
    const top =
      numericStylePx(child.style.top) ||
      Math.max(0, child.offsetTop);
    const height =
      numericStylePx(child.style.height) ||
      child.getBoundingClientRect().height ||
      child.offsetHeight;
    end = Math.max(end, top + height);
  }
  return end;
}

function deckBottomSafeArea(virtualList: HTMLElement): number {
  const fallback = 112;
  try {
    const inputWrap = shopee.getInputWrap();
    if (!inputWrap) return fallback;
    const listRect = virtualList.getBoundingClientRect();
    const inputRect = inputWrap.getBoundingClientRect();
    const overlap = Math.max(0, listRect.bottom - inputRect.top);
    const inputHeight = Math.max(0, inputRect.height);
    return Math.ceil(
      Math.min(220, Math.max(fallback, overlap + 24, inputHeight + 20)),
    );
  } catch {
    return fallback;
  }
}

function syncVirtualDeckPlacement(
  host: HTMLElement,
  virtualList: HTMLElement,
  inner: HTMLElement,
): void {
  try {
    const placementKey = currentDeckPlacementKey();
    const isSamePlacement =
      host.dataset.voltVirtualPlacementKey === placementKey;
    const previousReserve = isSamePlacement
      ? Number(host.dataset.voltVirtualReserve ?? '0') || 0
      : 0;
    const previousBase = isSamePlacement
      ? Number(host.dataset.voltVirtualBase ?? '0') || 0
      : 0;
    const rowsEnd = virtualRowsEnd(inner, host);
    const inferredBase = isSamePlacement
      ? Math.max(0, numericStylePx(inner.style.height) - previousReserve)
      : 0;
    const freshBase = rowsEnd > 0 ? rowsEnd : inferredBase;
    const base =
      previousBase > 0 ? Math.max(previousBase, freshBase) : freshBase;
    const wasNearNativeEnd =
      virtualList.scrollTop + virtualList.clientHeight >= Math.max(0, base - 96);
    host.style.position = 'absolute';
    host.style.left = '0px';
    host.style.top = `${base}px`;
    host.style.width = '100%';
    host.style.boxSizing = 'border-box';
    host.style.zIndex = '1';
    // The host must receive wheel events across the whole deck footprint.
    // Interactive children inside the shadow root still handle clicks; wheel
    // events are forwarded to Shopee's virtual list so the page never feels
    // stuck unless the cursor is exactly over a bubble/button.
    host.style.pointerEvents = 'auto';
    host.style.touchAction = 'pan-y';
    bindDeckWheelForwarding(host);

    const hostHeight = Math.ceil(
      host.getBoundingClientRect().height || host.scrollHeight || 0,
    );
    const safeArea = hostHeight > 0 ? deckBottomSafeArea(virtualList) : 0;
    const reserve = hostHeight + safeArea;
    const deckEnd = Math.ceil(base + hostHeight);
    const nextHeight = Math.ceil(deckEnd + safeArea);

    host.dataset.voltVirtualPlacementKey = placementKey;
    host.dataset.voltVirtualBase = String(Math.ceil(base));
    host.dataset.voltVirtualReserve = String(reserve);
    host.dataset.voltVirtualHeight = String(nextHeight);
    host.dataset.voltVirtualHostHeight = String(hostHeight);
    host.dataset.voltVirtualSafeArea = String(safeArea);

    const spacer = getDeckSpacer(inner);
    spacer.dataset.voltVirtualPlacementKey = placementKey;
    spacer.style.position = 'absolute';
    spacer.style.left = '0px';
    spacer.style.top = `${deckEnd}px`;
    spacer.style.width = '1px';
    spacer.style.height = `${safeArea}px`;
    spacer.style.visibility = 'hidden';
    spacer.style.pointerEvents = 'none';

    const nextHeightPx = `${nextHeight}px`;
    setStyleIfChanged(inner, 'height', nextHeightPx);
    setStyleIfChanged(inner, 'min-height', nextHeightPx);
    if (inner.style.getPropertyValue('max-height')) {
      inner.style.removeProperty('max-height');
    }
    if (
      hostHeight > 0 &&
      wasNearNativeEnd &&
      host.dataset.voltVirtualAutoRevealed !== placementKey
    ) {
      host.dataset.voltVirtualAutoRevealed = placementKey;
      requestAnimationFrame(() => {
        if (!host.isConnected || !virtualList.isConnected) return;
        if (host.dataset.voltVirtualPlacementKey !== placementKey) return;
        const maxScrollTop = Math.max(
          0,
          virtualList.scrollHeight - virtualList.clientHeight,
        );
        const targetTop = Math.min(
          maxScrollTop,
          Math.max(0, Math.ceil(base - 24)),
        );
        if (virtualList.scrollTop < targetTop) {
          virtualList.scrollTop = targetTop;
        }
      });
    }
  } catch {
    /* keep native Shopee scroll intact on placement failures */
  }
}

function isDeckPlacementHealthy(
  deck: HTMLElement,
  virtual: { list: HTMLElement; inner: HTMLElement },
): boolean {
  if (deck.dataset.voltVirtualPlacementKey !== currentDeckPlacementKey()) {
    return false;
  }
  const expectedHeight = Number(deck.dataset.voltVirtualHeight ?? '0') || 0;
  if (expectedHeight <= 0) return true;
  const spacer = virtual.inner.querySelector<HTMLElement>(
    `#${VOLT_DECK_SPACER_ID}`,
  );
  if (
    !spacer ||
    spacer.dataset.voltVirtualPlacementKey !== currentDeckPlacementKey()
  ) {
    return false;
  }
  const spacerEnd =
    numericStylePx(spacer.style.top) + numericStylePx(spacer.style.height);
  const actualHeight = Math.max(
    numericStylePx(virtual.inner.style.height),
    numericStylePx(virtual.inner.style.minHeight),
    spacerEnd,
    virtual.inner.scrollHeight,
  );
  return actualHeight + 2 >= expectedHeight;
}

function mountSuggestionDeck(): void {
  const msgsContainer = document.querySelector<HTMLElement>(
    '[data-cy="webchat-conversation-detail-message-container"]',
  );
  const virtual = msgsContainer ? getMessageVirtualList(msgsContainer) : null;
  if (!msgsContainer || !virtual) {
    const existing = document.getElementById(slots.deck.hostId);
    if ((slots.deck.host?.isConnected || existing?.isConnected) && msgsContainer) {
      return;
    }
    if (slots.deck.host || existing) {
      slots.deck.root?.unmount();
      (slots.deck.host ?? existing)?.remove();
      removeDeckSpacer();
      slots.deck.root = null;
      slots.deck.host = null;
      try { slots.deck.metricsObserver?.disconnect(); } catch { /* swallow */ }
      try { slots.deck.resizeObserver?.disconnect(); } catch { /* swallow */ }
      slots.deck.metricsObserver = null;
      slots.deck.resizeObserver = null;
    }
    return;
  }

  const targetParent = virtual.inner;
  bindConversationWheelForwarding(msgsContainer);

  if (slots.deck.host && !slots.deck.host.isConnected) {
    try { slots.deck.root?.unmount(); } catch { /* swallow */ }
    try { slots.deck.metricsObserver?.disconnect(); } catch { /* swallow */ }
    try { slots.deck.resizeObserver?.disconnect(); } catch { /* swallow */ }
    removeDeckSpacer();
    slots.deck.root = null;
    slots.deck.host = null;
    slots.deck.metricsObserver = null;
    slots.deck.resizeObserver = null;
  }

  const existing = document.getElementById(slots.deck.hostId);
  if (existing) {
    const parentChanged = existing.parentElement !== targetParent;
    if (parentChanged) {
      try { slots.deck.root?.unmount(); } catch { /* swallow */ }
      try { slots.deck.metricsObserver?.disconnect(); } catch { /* swallow */ }
      try { slots.deck.resizeObserver?.disconnect(); } catch { /* swallow */ }
      try { existing.remove(); } catch { /* swallow */ }
      removeDeckSpacer();
      slots.deck.root = null;
      slots.deck.host = null;
      slots.deck.metricsObserver = null;
      slots.deck.resizeObserver = null;
      // Fall through to fresh mount below.
    } else {
      syncShopeeMetrics(existing, msgsContainer);
      if (
        existing instanceof HTMLElement &&
        existing.dataset.voltVirtualPlacementKey !== currentDeckPlacementKey()
      ) {
        resetVirtualDeckPlacement(existing);
      }
      syncVirtualDeckPlacement(existing, virtual.list, virtual.inner);
      return;
    }
  }

  const { host, mountNode } = makeShadowHost(slots.deck.hostId);
  host.setAttribute('data-volt-keep', '1');
  host.setAttribute('data-cy', 'volt-suggestion-deck');
  targetParent.appendChild(host);
  slots.deck.host = host;
  slots.deck.root = createRoot(mountNode);
  slots.deck.root.render(
    <StrictMode>
      <SuggestionDeck />
    </StrictMode>,
  );

  syncShopeeMetrics(host, msgsContainer);
  requestAnimationFrame(() => {
    if (!host.isConnected || !virtual.list.isConnected || !virtual.inner.isConnected) return;
    syncVirtualDeckPlacement(host, virtual.list, virtual.inner);
  });

  // B4 FIX: dispose any previous metrics observer before creating a new
  // one — previous version leaked an observer per mount, causing CSS-var
  // thrashing as the page lived longer.
  try {
    slots.deck.metricsObserver?.disconnect();
    slots.deck.resizeObserver?.disconnect();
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
        const currentVirtual = getMessageVirtualList(msgsContainer);
        if (!currentVirtual || host.parentElement !== currentVirtual.inner) return;
        syncShopeeMetrics(host, msgsContainer);
        syncVirtualDeckPlacement(host, currentVirtual.list, currentVirtual.inner);
      });
    };
    const obs = new MutationObserver((mutations) => {
      const touchedVirtualStyle = mutations.some(
        (mutation) =>
          mutation.type === 'attributes' &&
          mutation.attributeName === 'style' &&
          (mutation.target === virtual.inner || mutation.target === virtual.list),
      );
      scheduleMetricsSync();
      if (touchedVirtualStyle) {
        requestAnimationFrame(scheduleMetricsSync);
      }
    });
    obs.observe(msgsContainer, { childList: true, subtree: true });
    obs.observe(virtual.inner, { attributes: true, attributeFilter: ['style'] });
    obs.observe(virtual.list, { attributes: true, attributeFilter: ['style'] });
    slots.deck.metricsObserver = obs;
    const resizeObs = new ResizeObserver(() => {
      scheduleMetricsSync();
    });
    resizeObs.observe(host);
    slots.deck.resizeObserver = resizeObs;
  } catch {
    /* swallow */
  }
}

function ensureMounts(): void {
  if (!shouldRun()) return;
  replaceShopeeAiEmptyState();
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
  const virtual = msgsContainer ? getMessageVirtualList(msgsContainer) : null;

  if (!wrap || !toolbar || toolbar.parentElement !== wrap) return false;
  if (!banner || banner.nextElementSibling !== wrap) return false;
  if (!chip || !chip.isConnected) return false;
  if (!msgsContainer) return !deck;
  if (!(deck instanceof HTMLElement) || !virtual || deck.parentElement !== virtual.inner) {
    return false;
  }
  return isDeckPlacementHealthy(deck, virtual);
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

function handleStorageAuthChange(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
): void {
  if (areaName !== 'local') return;
  if (!changes.voltAuthToken && !changes.voltUser) return;

  void refreshAuth().finally(() => {
    queueMicrotask(scheduleEnsure);
  });
}

let chatUnsub: (() => void) | null = null;
function startChatWatcher(): void {
  if (chatUnsub) return;
  chatUnsub = shopee.watchChatChanges((snap) => {
    const previousPlacementKey = currentDeckPlacementKey();
    panelStore.setBuyer({
      buyerId: snap.buyerId,
      buyerName: snap.buyerName,
      scraped: snap.messages,
      product: snap.product,
      order: snap.order,
    });
    if (currentDeckPlacementKey() !== previousPlacementKey) {
      resetVirtualDeckPlacement(
        slots.deck.host ?? document.getElementById(slots.deck.hostId),
      );
      queueMicrotask(scheduleEnsure);
    }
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
  try {
    chrome.storage.onChanged.addListener(handleStorageAuthChange);
  } catch {
    /* storage listener is best-effort in constrained extension contexts */
  }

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
