import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const chatSource = readFileSync(path.resolve(__dirname, '../routes/chat.ts'), 'utf8');
const conversationsSource = readFileSync(
  path.resolve(__dirname, '../routes/conversations.ts'),
  'utf8',
);

for (const required of [
  'clientRequestId',
  'idempotencyKey',
  'SUGGESTION_IDEMPOTENCY_TTL_MS',
  'SUGGESTION_CACHE_MODEL',
  'loadRecentSuggestionReplay',
  'persistSuggestionGeneration',
  'idempotentReplay: true',
  'creditsUsed: 0',
  "kind: 'suggestion_generation'",
  "model: SUGGESTION_CACHE_MODEL",
  "coalesce(${messages.model}, '') <> ${SUGGESTION_CACHE_MODEL}",
]) {
  assert.ok(chatSource.includes(required), `chat.ts missing idempotency guard: ${required}`);
}

assert.ok(
  conversationsSource.includes("coalesce(${messages.model}, '') <> ${SUGGESTION_CACHE_MODEL}"),
  'conversation history must hide suggestion idempotency cache rows',
);

console.log('[suggestion-idempotency] checks passed');
