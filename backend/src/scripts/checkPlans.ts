import {
  PLANS,
  allowedModelsForPlan,
  creditsForModel,
  isModelAllowedForPlan,
  tierForModel,
} from '../lib/plans.js';
import { normalizeReasoningEffort } from '../lib/providers/openai.js';

const errors: string[] = [];

for (const plan of PLANS) {
  const tier = tierForModel(plan.defaultModel);
  const cost = creditsForModel(plan.defaultModel);
  if (!isModelAllowedForPlan(plan.id, plan.defaultModel)) {
    errors.push(
      `${plan.id}: default ${plan.defaultModel} (${tier}) is not allowed; allowed=${allowedModelsForPlan(
        plan.id,
      ).join(',')}`,
    );
  }
  if (!Number.isInteger(cost) || cost <= 0) {
    errors.push(`${plan.id}: default ${plan.defaultModel} has invalid credit cost ${cost}`);
  }
}

if (!isModelAllowedForPlan('free', 'gpt-5.4-mini')) {
  errors.push('free: gpt-5.4-mini must be available because it is the Volt default model');
}

if (normalizeReasoningEffort('gpt-5.4-mini', 'minimal') !== 'low') {
  errors.push('gpt-5.4-mini: minimal reasoning effort must normalize to low');
}

if (normalizeReasoningEffort('gpt-5.4-mini', 'low') !== 'low') {
  errors.push('gpt-5.4-mini: low reasoning effort must be preserved');
}

if (errors.length > 0) {
  console.error(errors.join('\n'));
  process.exit(1);
}

console.log(
  `plan check ok: ${PLANS.length} plans, default=${PLANS[0]?.defaultModel ?? 'unknown'}, cost=${creditsForModel(
    PLANS[0]?.defaultModel ?? '',
  )}`,
);
