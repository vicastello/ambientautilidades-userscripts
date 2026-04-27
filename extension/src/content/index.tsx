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
  style.textContent = `
    .volt-shopee-ai-empty-state {
      display: flex !important;
      flex-direction: column !important;
      align-items: center !important;
      justify-content: center !important;
      min-height: 430px !important;
      padding: 30px 28px !important;
      box-sizing: border-box !important;
      color: #20242c !important;
      text-align: center !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif !important;
    }
    .volt-shopee-ai-empty-state__panel {
      width: min(100%, 620px) !important;
      display: flex !important;
      flex-direction: column !important;
      align-items: center !important;
      gap: 13px !important;
    }
    .volt-shopee-ai-empty-state__topline {
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      gap: 12px !important;
      flex-wrap: wrap !important;
    }
    .volt-shopee-ai-empty-state__brand {
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      color: #20242c !important;
    }
    .volt-shopee-ai-empty-state__brand svg {
      width: 138px !important;
      height: auto !important;
      display: block !important;
    }
    .volt-shopee-ai-empty-state__badge {
      display: inline-flex !important;
      align-items: center !important;
      height: 28px !important;
      padding: 0 11px !important;
      border-radius: 999px !important;
      background: #fff7f0 !important;
      border: 1px solid rgba(251, 112, 11, 0.28) !important;
      color: #fb700b !important;
      font-size: 12px !important;
      line-height: 1 !important;
      font-weight: 800 !important;
      white-space: nowrap !important;
    }
    .volt-shopee-ai-empty-state__title {
      margin: 2px 0 0 !important;
      max-width: 580px !important;
      font-size: 26px !important;
      line-height: 1.16 !important;
      font-weight: 800 !important;
      color: #20242c !important;
      letter-spacing: 0 !important;
    }
    .volt-shopee-ai-empty-state__copy {
      max-width: 560px !important;
      margin: 0 !important;
      font-size: 15px !important;
      line-height: 1.55 !important;
      font-weight: 400 !important;
      color: #626977 !important;
    }
    .volt-shopee-ai-empty-state__banner {
      width: 100% !important;
      box-sizing: border-box !important;
      margin-top: 2px !important;
      padding: 18px 20px !important;
      border-radius: 20px !important;
      border: 1px solid rgba(251, 112, 11, 0.26) !important;
      background:
        radial-gradient(circle at 12% 18%, rgba(251, 112, 11, 0.18), transparent 34%),
        linear-gradient(135deg, rgba(255, 247, 240, 0.96), rgba(255, 255, 255, 0.98) 54%, rgba(32, 36, 44, 0.045)) !important;
      box-shadow: 0 16px 44px rgba(251, 112, 11, 0.11) !important;
      text-align: left !important;
    }
    .volt-shopee-ai-empty-state__banner-kicker {
      margin: 0 0 5px !important;
      color: #fb700b !important;
      font-size: 12px !important;
      line-height: 1.2 !important;
      font-weight: 800 !important;
      letter-spacing: 0.08em !important;
      text-transform: uppercase !important;
    }
    .volt-shopee-ai-empty-state__banner-title {
      margin: 0 !important;
      color: #20242c !important;
      font-size: 18px !important;
      line-height: 1.28 !important;
      font-weight: 800 !important;
    }
    .volt-shopee-ai-empty-state__banner-copy {
      margin: 7px 0 0 !important;
      color: #5b6270 !important;
      font-size: 13px !important;
      line-height: 1.48 !important;
      font-weight: 500 !important;
    }
    .volt-shopee-ai-empty-state__features {
      display: flex !important;
      flex-wrap: wrap !important;
      justify-content: center !important;
      gap: 8px !important;
      margin: 1px 0 0 !important;
      padding: 0 !important;
      list-style: none !important;
    }
    .volt-shopee-ai-empty-state__features li {
      display: inline-flex !important;
      align-items: center !important;
      height: 30px !important;
      padding: 0 11px !important;
      border-radius: 999px !important;
      border: 1px solid #e5e7eb !important;
      background: #fff !important;
      color: #4b5563 !important;
      font-size: 12px !important;
      font-weight: 700 !important;
      white-space: nowrap !important;
    }
    .volt-shopee-ai-empty-state__features li strong {
      color: #20242c !important;
      font-weight: 800 !important;
    }
    .volt-shopee-ai-empty-state__actions {
      display: flex !important;
      justify-content: center !important;
      gap: 10px !important;
      margin-top: 2px !important;
      flex-wrap: wrap !important;
    }
    .volt-shopee-ai-empty-state__button {
      height: 40px !important;
      border-radius: 999px !important;
      padding: 0 18px !important;
      border: 1px solid transparent !important;
      font-size: 13px !important;
      font-weight: 800 !important;
      font-family: inherit !important;
      cursor: pointer !important;
      transition: transform .12s ease, box-shadow .12s ease, background .12s ease !important;
    }
    .volt-shopee-ai-empty-state__button:hover {
      transform: translateY(-1px) !important;
    }
    .volt-shopee-ai-empty-state__button:focus-visible {
      outline: 3px solid rgba(251, 112, 11, 0.24) !important;
      outline-offset: 2px !important;
    }
    .volt-shopee-ai-empty-state__button--primary {
      background: #fb700b !important;
      color: #fff !important;
      box-shadow: 0 10px 22px rgba(251, 112, 11, 0.24) !important;
    }
    .volt-shopee-ai-empty-state__button--secondary {
      background: #fff !important;
      color: #20242c !important;
      border-color: #dfe3ea !important;
    }
    .volt-shopee-ai-empty-state__footnote {
      margin: 0 !important;
      color: #7b8190 !important;
      font-size: 12px !important;
      line-height: 1.4 !important;
    }
    @media (max-width: 720px) {
      .volt-shopee-ai-empty-state {
        padding: 24px 18px !important;
      }
      .volt-shopee-ai-empty-state__title {
        font-size: 22px !important;
      }
      .volt-shopee-ai-empty-state__banner {
        text-align: center !important;
      }
      .volt-shopee-ai-empty-state__button {
        width: 100% !important;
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
  root.innerHTML = `
    <div class="volt-shopee-ai-empty-state__panel">
      <div class="volt-shopee-ai-empty-state__topline">
        <div class="volt-shopee-ai-empty-state__brand">
          ${voltWordmarkSvg()}
        </div>
        <span class="volt-shopee-ai-empty-state__badge">ERP multicanal</span>
      </div>
      <h2 class="volt-shopee-ai-empty-state__title">Sua operação Shopee não precisa viver em planilha</h2>
      <p class="volt-shopee-ai-empty-state__copy">
        A Volt centraliza catálogo, pedidos, estoque, compras, financeiro e integrações.
        O chat com IA é só uma das rotinas do ERP para vender mais sem aumentar a equipe.
      </p>
      <div class="volt-shopee-ai-empty-state__banner" role="note" aria-label="Assinar Volt">
        <p class="volt-shopee-ai-empty-state__banner-kicker">Teste grátis por 3 dias</p>
        <p class="volt-shopee-ai-empty-state__banner-title">
          Assine o SaaS ERP da Volt para trocar retrabalho por operação conectada:
          anúncios com IA, margem em tempo real, ofertas automáticas e atendimento assistido.
        </p>
        <p class="volt-shopee-ai-empty-state__banner-copy">
          Feito para sellers brasileiros que vendem na Shopee e querem escalar com controle,
          não com mais abas, planilhas e improviso.
        </p>
      </div>
      <ul class="volt-shopee-ai-empty-state__features" aria-label="Recursos da Volt">
        <li><strong>Catálogo</strong> mestre</li>
        <li><strong>Anúncios</strong> com IA</li>
        <li><strong>Ofertas</strong> automáticas</li>
        <li><strong>Margem</strong> em tempo real</li>
        <li><strong>Pedidos</strong> e estoque</li>
        <li><strong>Chat</strong> assistido</li>
      </ul>
      <div class="volt-shopee-ai-empty-state__actions">
        <button type="button" class="volt-shopee-ai-empty-state__button volt-shopee-ai-empty-state__button--primary" data-volt-empty-action="upgrade">
          Assinar ERP Volt
        </button>
        <button type="button" class="volt-shopee-ai-empty-state__button volt-shopee-ai-empty-state__button--secondary" data-volt-empty-action="settings">
          Configurações
        </button>
      </div>
      <p class="volt-shopee-ai-empty-state__footnote">Sem cartão no teste · sem fidelidade · v${VOLT_VERSION}</p>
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

function virtualRowsEnd(inner: HTMLElement, host: HTMLElement): number {
  let end = 0;
  for (const child of Array.from(inner.children)) {
    if (child === host || !(child instanceof HTMLElement)) continue;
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

function syncVirtualDeckPlacement(
  host: HTMLElement,
  virtualList: HTMLElement,
  inner: HTMLElement,
): void {
  try {
    const previousReserve = Number(host.dataset.voltVirtualReserve ?? '0') || 0;
    const previousBase = Number(host.dataset.voltVirtualBase ?? '0') || 0;
    const rowsEnd = virtualRowsEnd(inner, host);
    const base =
      previousBase > 0
        ? Math.max(previousBase, rowsEnd)
        : Math.max(numericStylePx(inner.style.height), rowsEnd);
    const wasNearBottom =
      virtualList.scrollHeight -
        virtualList.scrollTop -
        virtualList.clientHeight <
      48;
    const activeInsideDeck =
      !!host.shadowRoot?.activeElement &&
      host.shadowRoot.activeElement instanceof HTMLElement;

    host.style.position = 'absolute';
    host.style.left = '0px';
    host.style.top = `${base}px`;
    host.style.width = '100%';
    host.style.boxSizing = 'border-box';
    host.style.zIndex = '1';

    const hostHeight = Math.ceil(
      host.getBoundingClientRect().height || host.scrollHeight || 0,
    );
    const reserve = hostHeight > 0 ? hostHeight + 12 : 0;
    const nextHeight = Math.ceil(base + reserve);

    host.dataset.voltVirtualBase = String(Math.ceil(base));
    host.dataset.voltVirtualReserve = String(reserve);
    inner.style.height = `${nextHeight}px`;
    inner.style.maxHeight = `${nextHeight}px`;

    const revealNewDeck = previousReserve === 0 && reserve > 0;
    if (
      !activeInsideDeck &&
      (wasNearBottom || revealNewDeck) &&
      virtualList.clientHeight > 0
    ) {
      const targetScrollTop =
        reserve > virtualList.clientHeight
          ? base
          : Math.max(0, virtualList.scrollHeight - virtualList.clientHeight);
      virtualList.scrollTop = targetScrollTop;
      if (revealNewDeck) {
        requestAnimationFrame(() => {
          if (host.isConnected && virtualList.isConnected) {
            virtualList.scrollTop = targetScrollTop;
          }
        });
      }
    }
  } catch {
    /* keep native Shopee scroll intact on placement failures */
  }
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

  if (slots.deck.host && !slots.deck.host.isConnected) {
    try { slots.deck.root?.unmount(); } catch { /* swallow */ }
    try { slots.deck.metricsObserver?.disconnect(); } catch { /* swallow */ }
    try { slots.deck.resizeObserver?.disconnect(); } catch { /* swallow */ }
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
      slots.deck.root = null;
      slots.deck.host = null;
      slots.deck.metricsObserver = null;
      slots.deck.resizeObserver = null;
      // Fall through to fresh mount below.
    } else {
      syncShopeeMetrics(existing, msgsContainer);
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
    const obs = new MutationObserver(() => {
      scheduleMetricsSync();
    });
    obs.observe(msgsContainer, { childList: true, subtree: true });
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
  return !!deck && !!virtual && deck.parentElement === virtual.inner;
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
