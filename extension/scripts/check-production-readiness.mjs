import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

function read(relativePath) {
  return readFileSync(path.join(root, relativePath), 'utf8');
}

const pkg = JSON.parse(read('package.json'));
const manifest = JSON.parse(read('manifest.json'));
const domAdapter = read('src/content/dom/shopee.ts');
const background = read('src/background/index.ts');
const contentIndex = read('src/content/index.tsx');
const suggestionDeck = read('src/content/inline/SuggestionDeck.tsx');
const suggestionsGen = read('src/content/inline/suggestionsGen.ts');

assert.equal(
  manifest.version,
  pkg.version,
  'manifest.json version must match package.json so the in-page version pill is reliable',
);

assert.ok(
  /details\.reason === 'update'/.test(background) &&
    /reloadShopeeTabs/.test(background) &&
    /chrome\.tabs\.reload/.test(background),
  'extension update must reload open Shopee tabs so auth/version/content scripts refresh',
);

assert.ok(
  /function getDomConversationHint/.test(domAdapter) &&
    /getActiveConversationElement/.test(domAdapter) &&
    /dom:\$\{domHint\}:\$\{slug\}/.test(domAdapter),
  'buyer id must try URL/DOM conversation hints before falling back to buyer name',
);

assert.ok(
  /closest<HTMLElement>\('\[data-cy="webchat-conversation-detail-input"\]'\)/.test(domAdapter) &&
    /r\.height >= 64/.test(domAdapter) &&
    /r\.width > 320/.test(domAdapter),
  'input wrap lookup must prefer Shopee data-cy and keep relaxed fallback bounds for toolbar/banner mounting',
);

assert.ok(
  !/TODO\(prod\): replace with a Shopee-provided stable id/.test(domAdapter),
  'buyer id TODO should not remain as the production behavior',
);

assert.ok(
  /snapshot_changed_after_response/.test(suggestionsGen) &&
    /currentContext\.contextSnapshot\?\.id/.test(suggestionsGen),
  'in-flight suggestions must be discarded when conversation context changes',
);

assert.ok(
  /__VOLT_LAST_SUGGESTION_DEBUG/.test(suggestionsGen) &&
    /__VOLT_SUGGESTION_DEBUG_HISTORY/.test(suggestionsGen) &&
    /function summarizeSuggestionContextForDiagnostics/.test(suggestionsGen) &&
    /function sanitizeDiagnosticDetails/.test(suggestionsGen),
  'suggestion runtime must expose sanitized diagnostics for context/quality debugging',
);

assert.ok(
  /logSuggest\('request_context'/.test(suggestionsGen) &&
    /clientRequestId/.test(suggestionsGen) &&
    /summarizeSuggestionContextForDiagnostics\(suggestionContext\)/.test(suggestionsGen),
  'suggestions must log a sanitized context snapshot before calling the backend',
);

assert.ok(
  /console\.info\('\[Volt\] suggest', event, safeDetails\)/.test(suggestionsGen) &&
    !/console\.info\('\[Volt\] suggest', event, details/.test(suggestionsGen),
  'suggestion logs must use sanitized diagnostic details instead of raw payloads',
);

assert.ok(
  /function isSuggestionSnapshotFresh/.test(suggestionDeck) &&
    /stale_context/.test(suggestionDeck) &&
    /state\.suggestionsKey === activeSuggestionKey/.test(suggestionDeck),
  'deck actions must block stale suggestions after a buyer/chat switch',
);

assert.ok(
  /function buildSupportDebugPayload/.test(suggestionDeck) &&
    /textHash/.test(suggestionDeck) &&
    /lastBuyerHash/.test(suggestionDeck) &&
    /subjectHash/.test(suggestionDeck) &&
    /Copiar diagnóstico/.test(suggestionDeck) &&
    /navigator\.clipboard\?\.writeText/.test(suggestionDeck),
  'admin debug must expose a copyable sanitized diagnostic payload without raw buyer text',
);

assert.ok(
  /handleStorageAuthChange/.test(contentIndex) &&
    /chrome\.storage\.onChanged\.addListener\(handleStorageAuthChange\)/.test(
      contentIndex,
    ) &&
    /changes\.voltAuthToken/.test(contentIndex) &&
    /changes\.voltUser/.test(contentIndex),
  'content script must refresh auth and remount when popup login/logout updates chrome.storage',
);

console.log('[prod-readiness] extension production readiness checks passed');
