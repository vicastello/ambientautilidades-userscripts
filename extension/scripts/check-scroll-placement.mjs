import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../src/content/index.tsx');
const source = readFileSync(sourcePath, 'utf8');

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
    name: 'wheel events over the shadow deck are forwarded to Shopee scroll',
    test:
      /bindDeckWheelForwarding/.test(source) &&
      /addEventListener\(\s*['"]wheel['"]/.test(source) &&
      /passive:\s*false/.test(source) &&
      /virtual\.list\.scrollTop\s*=\s*next/.test(source),
  },
  {
    name: 'placement sync does not auto-snap Shopee scroll',
    test: !/virtualList\.scrollTop\s*=/.test(source),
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
