import { creditsForModel } from './plans.js';
import type { ProviderUsage } from './providers/openai.js';

export type ProviderId = 'openai' | 'anthropic';

/**
 * Custo em créditos de uma chamada concluída.
 *
 * Regra: custo = custo-base do modelo (1 pra nano, 2 pra mini, etc.).
 * Respostas muito longas (>800 tokens de output) pagam 1 crédito extra
 * por múltiplo de 800 — raro, serve pra coibir abuso de `longo`.
 *
 * Ported from backend-stub/src/lib/credits.ts.
 */
export function calculateCreditCost(
  _provider: ProviderId,
  usage: ProviderUsage,
  model: string,
): number {
  const base = creditsForModel(model);
  const completion = usage.completion_tokens ?? 0;
  const overflow = Math.max(0, Math.floor((completion - 800) / 800));
  return Math.max(1, base + overflow);
}
