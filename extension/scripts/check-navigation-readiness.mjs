import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return readFileSync(path.join(root, relativePath), 'utf8');
}

const app = read('src/options/App.tsx');
const shell = read('src/options/layout/Shell.tsx');
const dashboard = read('src/popup/screens/Dashboard.tsx');
const plans = read('src/popup/screens/Plans.tsx');
const contentIndex = read('src/content/index.tsx');
const toolbar = read('src/content/inline/Toolbar.tsx');
const suggestionDeck = read('src/content/inline/SuggestionDeck.tsx');
const banner = read('src/content/inline/Banner.tsx');
const buyerChip = read('src/content/inline/BuyerChip.tsx');
const background = read('src/background/index.ts');

assert.ok(
  /const BASE_NAV: ShellNavItem\[\]/.test(app) &&
    /const ADVANCED_NAV_ITEM/.test(app) &&
    /function shouldShowAdvanced/.test(app) &&
    /BUILD_ENV !== 'production'/.test(app) &&
    /isInternalAdmin\(user\?\.email\)/.test(app),
  'options navigation must keep Advanced hidden from regular production users',
);

assert.ok(
  /const ALL_NAV: ShellNavItem\[\]/.test(app) &&
    /hashchange/.test(app) &&
    /window\.history\.replaceState/.test(app),
  'options must support safe hash deep links between sections',
);

assert.ok(
  /SHOPEE_CHAT_URL/.test(shell) &&
    /Abrir Shopee/.test(shell) &&
    /window\.open\(SHOPEE_CHAT_URL, '_blank', 'noopener,noreferrer'\)/.test(shell),
  'options shell must expose a clear path back to the Shopee chat',
);

assert.ok(
  /Abrir painel na Shopee/.test(dashboard) &&
    /Configurações/.test(dashboard) &&
    /onViewPlans/.test(dashboard) &&
    /chrome\.runtime\.openOptionsPage/.test(dashboard),
  'popup dashboard must expose Shopee, plans, settings, and logout actions',
);

assert.ok(
  /api\.getPlans/.test(plans) &&
    /api\.createCheckoutSession/.test(plans) &&
    /PRICING_FALLBACK_URL/.test(plans) &&
    /billing_unavailable/.test(plans),
  'plans screen must use real API data and provide checkout fallback',
);

assert.ok(
  /replaceShopeeAiEmptyState/.test(contentIndex) &&
    /data-volt-empty-action="upgrade"/.test(contentIndex) &&
    /data-volt-empty-action="settings"/.test(contentIndex) &&
    /data-volt-empty-action="tour"/.test(contentIndex),
  'Shopee empty state must replace the generic Shopee AI CTA with Volt CTAs',
);

assert.ok(
  /role="toolbar"/.test(toolbar) &&
    /Aprimorar em 3 versões/.test(toolbar) &&
    /Regenerar 3 sugestões/.test(toolbar) &&
    /v\{/.test(toolbar),
  'inline toolbar must expose generation, draft improvement, tone/length controls, and version pill',
);

assert.ok(
  /aria-label="Enviar agora"/.test(suggestionDeck) &&
    /aria-label="Inserir no campo"/.test(suggestionDeck) &&
    /aria-label="Feedback da sugestão"/.test(suggestionDeck) &&
    /stale_context/.test(suggestionDeck),
  'suggestion deck must expose insert/send/feedback actions and stale-context protection',
);

assert.ok(
  /vi-banner-cta/.test(banner) &&
    /openOptions/.test(banner) &&
    /terms:accept/.test(banner),
  'auth/legal banner must provide settings and terms acceptance actions',
);

assert.ok(
  /Volt ·/.test(buyerChip) &&
    /chrome\.runtime\.openOptionsPage/.test(buyerChip),
  'buyer chip must show account/credit context and open settings',
);

assert.ok(
  /details\.reason === 'update'/.test(background) &&
    /reloadShopeeTabs/.test(background) &&
    /ui:openPopup/.test(background),
  'background must refresh Shopee tabs on update and broker popup navigation',
);

console.log('Navigation readiness checks passed');
