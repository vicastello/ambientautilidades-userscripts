import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../src/content/inline/contextReadiness.ts');
const semanticSnapshotPath = path.resolve(
  __dirname,
  '../src/content/inline/conversationSnapshot.ts',
);
const source = readFileSync(sourcePath, 'utf8');
const trainingContextSource = readFileSync(
  path.resolve(__dirname, '../src/content/inline/trainingContext.ts'),
  'utf8',
);
const semanticSnapshotSource = readFileSync(semanticSnapshotPath, 'utf8');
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
const moduleCache = new Map();

function resolveTsModule(parentPath, id) {
  if (!id.startsWith('.')) {
    throw new Error(`Unexpected runtime import in context readiness check: ${id}`);
  }
  const base = path.resolve(path.dirname(parentPath), id);
  const candidates = path.extname(base)
    ? [base]
    : [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')];
  const found = candidates.find((candidate) => {
    try {
      readFileSync(candidate);
      return true;
    } catch {
      return false;
    }
  });
  if (!found) {
    throw new Error(`Could not resolve ${id} from ${parentPath}`);
  }
  return found;
}

function loadTsModule(filePath) {
  const absolutePath = path.resolve(filePath);
  const cached = moduleCache.get(absolutePath);
  if (cached) return cached.exports;
  const module = { exports: {} };
  moduleCache.set(absolutePath, module);
  const sourceText = readFileSync(absolutePath, 'utf8');
  const { outputText } = ts.transpileModule(sourceText, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
    fileName: absolutePath,
  });
  const context = {
    module,
    exports: module.exports,
    require(id) {
      return loadTsModule(resolveTsModule(absolutePath, id));
    },
  };
  vm.runInNewContext(outputText, context, { filename: `${path.basename(absolutePath)}.cjs` });
  return module.exports;
}

const { assessContextReadiness } = loadTsModule(sourcePath);
const { buildConversationSemanticSnapshot } = loadTsModule(semanticSnapshotPath);
if (typeof assessContextReadiness !== 'function') {
  throw new Error('assessContextReadiness was not exported');
}
if (typeof buildConversationSemanticSnapshot !== 'function') {
  throw new Error('buildConversationSemanticSnapshot was not exported');
}

const buyer = (text, extra = {}) => ({ role: 'buyer', text, ...extra });
const seller = (text) => ({ role: 'seller', text });
const automatedSeller =
  'Olá! Você está falando com a equipe da Ambienta Utilidades. É um prazer te atender! Envie sua pergunta ou pedido e retornaremos o mais rápido possível Resposta Automática';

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
    scraped: [buyer('Tem branco?'), seller(automatedSeller)],
  }),
);
assert.equal(result.ready, true);
assert.equal(result.status, 'ready');
assert.equal(
  buildConversationSemanticSnapshot(
    base({
      scraped: [buyer('Tem branco?'), seller(automatedSeller)],
    }),
  ).currentBuyerTurnText,
  'Tem branco?',
);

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
  /buildConversationSemanticSnapshot/.test(source) &&
    /buildConversationSemanticSnapshot/.test(trainingContextSource) &&
    /conversationSubjectProduct/.test(semanticSnapshotSource) &&
    /currentBuyerTurnText/.test(semanticSnapshotSource),
  'context readiness and training context must share the centralized semantic conversation snapshot',
);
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
  /snapshot_changed_after_response/.test(suggestionsGenSource) &&
    /currentContext\.contextSnapshot\?\.id/.test(suggestionsGenSource) &&
    /suggestionContext\.contextSnapshot\?\.id/.test(suggestionsGenSource),
  'manual generation must discard backend responses when the semantic snapshot changed during the request',
);
assert.ok(
  /function isSuggestionSnapshotFresh/.test(suggestionDeckSource) &&
    /stale_context/.test(suggestionDeckSource) &&
    /A conversa mudou depois que esta sugestão foi gerada/.test(suggestionDeckSource),
  'insert/send actions must refuse stale suggestions generated for a previous semantic snapshot',
);
assert.ok(
  /import \{ suggestionKey \} from '\.\/buildPrompt';/.test(toolbarSource) &&
    /currentSuggestionsLoading/.test(toolbarSource) &&
    /suggestionsAreCurrent/.test(toolbarSource),
  'Toolbar must ignore stale suggestion loading/error state from a previous conversation key',
);

console.log('Context readiness checks passed');
