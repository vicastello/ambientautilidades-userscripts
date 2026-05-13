import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../src/content/index.tsx');
const cssPath = path.resolve(__dirname, '../src/content/inline/styles-inline.css');
const source = readFileSync(sourcePath, 'utf8');
const css = readFileSync(cssPath, 'utf8');
const syncPlacementSource =
  source.match(/function syncVirtualDeckPlacement[\s\S]*?function isDeckPlacementHealthy/)?.[0] ?? '';

const expectations = [
  {
    name: 'suggestion deck keeps an explicit virtualized spacer',
    test: /VOLT_DECK_SPACER_ID\s*=\s*'volt-inline-suggestion-deck-spacer-v2'/.test(source),
  },
  {
    name: 'virtual row end ignores the Volt spacer',
    test: /child\.id\s*===\s*VOLT_DECK_SPACER_ID/.test(source),
  },
  {
    name: 'virtualized inner max-height is not forced by Volt',
    test: /removeProperty\('max-height'\)/.test(source) && !/setStyleIfChanged\(inner,\s*'max-height'/.test(source),
  },
  {
    name: 'health check validates spacer placement',
    test: /spacer\.dataset\.voltVirtualPlacementKey/.test(source) && /spacerEnd/.test(source),
  },
  {
    name: 'stale spacer is removed on deck unmount or parent changes',
    test: (source.match(/removeDeckSpacer\(\)/g) ?? []).length >= 4,
  },
  {
    name: 'wheel events over the conversation surface are forwarded to Shopee scroll',
    test:
      /bindConversationWheelForwarding/.test(source) &&
      /bindDocumentWheelForwarding/.test(source) &&
      /pointInsideElement/.test(source) &&
      /pointInsideConversationScrollLane/.test(source) &&
      /document\.addEventListener\(\s*['"]wheel['"]/.test(source) &&
      /scrollVirtualListByWheel/.test(source) &&
      /addEventListener\(\s*['"]wheel['"]/.test(source) &&
      /capture:\s*true/.test(source) &&
      /passive:\s*false/.test(source) &&
      /virtualList\.scrollTop\s*=\s*next/.test(source),
  },
  {
    name: 'placement sync only reveals deck once when user was already near the conversation end',
    test:
      /wasNearNativeEnd/.test(syncPlacementSource) &&
      /voltVirtualAutoRevealed/.test(syncPlacementSource) &&
      /hostHeight\s*>\s*0[\s\S]*wasNearNativeEnd[\s\S]*voltVirtualAutoRevealed/.test(syncPlacementSource) &&
      /virtualList\.scrollTop\s*<\s*targetTop[\s\S]*virtualList\.scrollTop\s*=\s*targetTop/.test(syncPlacementSource) &&
      /delete host\.dataset\.voltVirtualAutoRevealed/.test(source) &&
      !/scrollIntoView/.test(syncPlacementSource),
  },
  {
    name: 'deck host captures wheel while deck chrome stays click-transparent',
    test:
      /host\.style\.pointerEvents\s*=\s*['"]auto['"]/.test(source) &&
      /host\.style\.touchAction\s*=\s*['"]pan-y['"]/.test(source) &&
      /bindDeckWheelForwarding\(host\)/.test(source) &&
      /function bindDeckWheelForwarding[\s\S]*?addEventListener\(\s*['"]wheel['"][\s\S]*?\{\s*capture:\s*true,\s*passive:\s*false\s*\}/.test(
        source,
      ) &&
      /\.vi-deck-inline\s*\{[\s\S]*?pointer-events:\s*none;/.test(css) &&
      /\.vi-bubble,[\s\S]*?\{[\s\S]*?pointer-events:\s*auto;/.test(css),
  },
];

let failed = 0;
for (const expectation of expectations) {
  if (!expectation.test) {
    failed += 1;
    console.error(`FAIL ${expectation.name}`);
  }
}

if (failed > 0) {
  process.exitCode = 1;
} else {
  console.log('Scroll placement checks passed');
}
