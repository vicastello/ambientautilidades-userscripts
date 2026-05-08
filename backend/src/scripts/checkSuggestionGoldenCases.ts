import assert from 'node:assert/strict';
import {
  applyConversationIntelligenceToPlan,
  deriveConversationIntelligence,
} from '../lib/conversationIntelligence.js';
import { suggestionGoldenCases } from '../lib/suggestionGoldenCases.js';
import {
  buildDeterministicSuggestionPayload,
  validateSuggestionPayload,
  type SuggestionPlanForQuality,
} from '../lib/suggestionQuality.js';

const requestedStanceKeys = ['k1', 'k2', 'k3'];

function basePlan(action: SuggestionPlanForQuality['action']): SuggestionPlanForQuality {
  return {
    action,
    last_buyer_meaning: 'golden regression fallback',
    facts_to_use: [],
    forbidden_topics: [],
    safe_next_step: 'golden regression fallback',
    confidence: 0.2,
  };
}

function payload(texts: string[]): string {
  return JSON.stringify({
    stances: texts.map((text, index) => ({
      key: requestedStanceKeys[index] ?? `k${index + 1}`,
      text,
    })),
  });
}

function allTexts(raw: string): string {
  const parsed = JSON.parse(raw) as { stances?: Array<{ text?: unknown }> };
  return (parsed.stances ?? [])
    .map((stance) => (typeof stance.text === 'string' ? stance.text : ''))
    .join('\n');
}

let checked = 0;

for (const testCase of suggestionGoldenCases) {
  const label = `[suggestion-golden:${testCase.id}]`;
  const state = deriveConversationIntelligence(testCase.context);

  assert.equal(
    state.action,
    testCase.expectedAction,
    `${label} expected action ${testCase.expectedAction}, got ${state.action}. Signals: ${state.signals.join(', ')}`,
  );
  assert.equal(
    state.memoryPolicy,
    testCase.expectedMemoryPolicy,
    `${label} expected memory policy ${testCase.expectedMemoryPolicy}, got ${state.memoryPolicy}`,
  );

  for (const signal of testCase.expectedSignals ?? []) {
    assert.ok(
      state.signals.includes(signal),
      `${label} expected signal ${signal}, got ${state.signals.join(', ')}`,
    );
  }

  const plan = applyConversationIntelligenceToPlan(basePlan('needs_clarification'), state);
  assert.equal(
    plan.action,
    testCase.expectedAction,
    `${label} expected applied plan action ${testCase.expectedAction}, got ${plan.action}`,
  );

  const fallback = buildDeterministicSuggestionPayload({
    plan,
    context: testCase.context,
    requestedStanceKeys,
  });
  const fallbackText = allTexts(fallback);
  const fallbackValidation = validateSuggestionPayload({
    raw: fallback,
    plan,
    context: testCase.context,
    requestedStanceKeys,
  });

  assert.equal(
    fallbackValidation.ok,
    true,
    `${label} deterministic fallback failed validation: ${fallbackValidation.issues
      .map((issue) => issue.code)
      .join(', ')}\n${fallbackText}`,
  );

  for (const required of testCase.requiredFallback ?? []) {
    assert.match(fallbackText, required, `${label} deterministic fallback missed ${required}`);
  }
  for (const forbidden of testCase.forbiddenFallback ?? []) {
    assert.doesNotMatch(
      fallbackText,
      forbidden,
      `${label} deterministic fallback included forbidden pattern ${forbidden}\n${fallbackText}`,
    );
  }

  for (const badPayload of testCase.badPayloads ?? []) {
    const result = validateSuggestionPayload({
      raw: payload(badPayload.texts),
      plan: basePlan(testCase.expectedAction),
      context: testCase.context,
      requestedStanceKeys,
    });
    const actualCodes = result.issues.map((issue) => issue.code);
    for (const code of badPayload.issueCodes) {
      assert.ok(
        actualCodes.includes(code),
        `${label} expected bad payload issue ${code}, got ${actualCodes.join(', ')}`,
      );
    }
  }

  checked += 1;
}

console.log(`[suggestion-golden] ${checked} cases passed`);
