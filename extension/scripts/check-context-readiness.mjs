import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../src/content/inline/contextReadiness.ts');
const source = readFileSync(sourcePath, 'utf8');
const suggestionDeckSource = readFileSync(
  path.resolve(__dirname, '../src/content/inline/SuggestionDeck.tsx'),
  'utf8',
);
const suggestionsGenSource = readFileSync(
  path.resolve(__dirname, '../src/content/inline/suggestionsGen.ts'),
  'utf8',
);
const toolbarSource = readFileSync(
  path.resolve(__dirname, '../src/content/inline/Toolbar.tsx'),
  'utf8',
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
  },
  fileName: sourcePath,
});

const module = { exports: {} };
const context = {
  module,
  exports: module.exports,
  require(id) {
    throw new Error(`Unexpected runtime import in context readiness check: ${id}`);
  },
};
vm.runInNewContext(outputText, context, { filename: 'contextReadiness.cjs' });

const { assessContextReadiness } = module.exports;
if (typeof assessContextReadiness !== 'function') {
  throw new Error('assessContextReadiness was not exported');
}

const buyer = (text, extra = {}) => ({ role: 'buyer', text, ...extra });
const seller = (text) => ({ role: 'seller', text });

function base(overrides = {}) {
  return {
    buyerId: 'buyer-1',
    scraped: [buyer('Oi, tem branco?')],
    product: { title: 'Kit 6 Vasos de Parede Plástico Resistente' },
    order: null,
    customInstruction: '',
    ...overrides,
  };
}

let result = assessContextReadiness(base());
assert.equal(result.ready, true);
assert.equal(result.status, 'ready');

result = assessContextReadiness(
  base({
    scraped: [
      buyer('Produto enviado sem mensagem', {
        kind: 'product_card',
        productTitle: 'Porta Escovas de Dente e Pasta com Tampa',
      }),
    ],
    product: null,
  }),
);
assert.equal(result.ready, true);
assert.equal(result.status, 'ready');

result = assessContextReadiness(
  base({
    scraped: [buyer('Tem branco'), seller('No branco, no momento não temos.')],
  }),
);
assert.equal(result.ready, false);
assert.equal(result.status, 'unsafe');
assert.ok(result.blockers.includes('seller_already_replied'));

result = assessContextReadiness(
  base({
    scraped: [buyer('Tem branco'), seller('No branco, no momento não temos.')],
    customInstruction: 'infelizmente não temos mesmo no branco',
  }),
);
assert.equal(result.ready, true);

result = assessContextReadiness(base({ scraped: [] }));
assert.equal(result.ready, false);
assert.ok(result.blockers.includes('empty_snapshot'));
assert.ok(result.blockers.includes('no_buyer_message'));

result = assessContextReadiness(
  base({
    scraped: [buyer('Oi'), buyer('Pode enviar hj por favor?'), buyer('2 pretas')],
    order: { status: 'A Enviar', item: { title: 'Saboneteiras ovais', quantity: 2 } },
  }),
);
assert.equal(result.ready, true);
assert.ok(result.warnings.includes('buyer_turn_spans_multiple_bubbles'));

result = assessContextReadiness(
  base({
    scraped: [
      buyer('Produto enviado sem mensagem', {
        kind: 'product_card',
        productTitle: 'Escorredor de Talheres 3 Divisórias',
      }),
    ],
    product: { title: 'Kit 6 Vasos de Parede Plástico Resistente' },
  }),
);
assert.equal(result.ready, true);
assert.ok(result.warnings.includes('recent_product_differs_from_header_product'));

assert.ok(
  /assessContextReadiness\(state,\s*\{\s*allowSellerDraft:\s*false\s*\}\)/.test(
    suggestionDeckSource,
  ) &&
    /assessContextReadiness\(current,\s*\{\s*allowSellerDraft:\s*false\s*\}\)/.test(
      suggestionDeckSource,
    ),
  'auto-trigger must preflight context before spending a generation attempt',
);
assert.ok(
  /context_not_ready/.test(suggestionsGenSource) &&
    /contextNotReadyMessage/.test(suggestionsGenSource),
  'manual generation must surface local context readiness errors before calling backend',
);
assert.ok(
  /const suggestionsAreCurrent\s*=/.test(suggestionDeckSource) &&
    /currentSuggestions/.test(suggestionDeckSource) &&
    /state\.suggestionsKey === activeSuggestionKey/.test(suggestionDeckSource),
  'SuggestionDeck must hide stale suggestions whose key no longer matches the active conversation',
);
assert.ok(
  /import \{ suggestionKey \} from '\.\/buildPrompt';/.test(toolbarSource) &&
    /currentSuggestionsLoading/.test(toolbarSource) &&
    /suggestionsAreCurrent/.test(toolbarSource),
  'Toolbar must ignore stale suggestion loading/error state from a previous conversation key',
);

console.log('Context readiness checks passed');
