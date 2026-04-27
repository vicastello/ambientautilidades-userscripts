/**
 * Volt — Catálogo de planos e custo de créditos por modelo.
 *
 * Nano custa 1 crédito por resposta. Mini custa 2 créditos por resposta.
 * Modelos mais caros consomem múltiplos créditos por resposta.
 * Preços em BRL. Valores validados em 2026-04-23; revisar com billing real.
 *
 * NOTE: Ported 1:1 from backend-stub/src/lib/plans.ts. This file is the
 * single source of truth for plan catalog + model tiers + gating helpers.
 */

export type PlanId = 'free' | 'starter' | 'pro' | 'scale' | 'enterprise';

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  priceBRL: number;
  creditsPerMonth: number;
  overagePerReplyBRL: number | null;
  defaultModel: string;
  features: string[];
  cta: string;
  highlight?: boolean;
}

export const PLANS: Plan[] = [
  {
    id: 'free',
    name: 'Free',
    tagline: 'Pra experimentar antes de assinar.',
    priceBRL: 0,
    creditsPerMonth: 50,
    overagePerReplyBRL: null,
    defaultModel: 'gpt-5.4-mini',
    features: [
      '50 créditos de boas-vindas',
      'IA Volt otimizada pra atendimento',
      'Histórico por comprador',
      'Suporte por e-mail',
    ],
    cta: 'Começar grátis',
  },
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'Pra quem responde até ~20 clientes/dia.',
    priceBRL: 29,
    creditsPerMonth: 500,
    overagePerReplyBRL: 0.08,
    defaultModel: 'gpt-5.4-mini',
    features: [
      '500 créditos/mês',
      'IA Volt otimizada pra atendimento',
      'Histórico ilimitado por comprador',
      'Learning com exemplos aceitos',
    ],
    cta: 'Assinar Starter',
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'O plano mais escolhido por lojas ativas.',
    priceBRL: 79,
    creditsPerMonth: 2000,
    overagePerReplyBRL: 0.05,
    defaultModel: 'gpt-5.4-mini',
    features: [
      '2.000 créditos/mês',
      'IA Volt otimizada pra atendimento',
      'Tom/comprimento por loja',
      'Exportação do histórico',
      'Suporte prioritário',
    ],
    cta: 'Assinar Pro',
    highlight: true,
  },
  {
    id: 'scale',
    name: 'Scale',
    tagline: 'Volume alto e múltiplas lojas.',
    priceBRL: 199,
    creditsPerMonth: 8000,
    overagePerReplyBRL: 0.04,
    defaultModel: 'gpt-5.4-mini',
    features: [
      '8.000 créditos/mês',
      'IA Volt otimizada pra atendimento',
      'Múltiplas lojas (em breve)',
      'Relatórios de uso',
      'SLA de suporte em 24h',
    ],
    cta: 'Assinar Scale',
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'Volume customizado e SLA dedicado.',
    priceBRL: 0,
    creditsPerMonth: 25000,
    overagePerReplyBRL: null,
    defaultModel: 'gpt-5.4-mini',
    features: [
      '25.000+ créditos/mês',
      'Preço sob consulta',
      'SSO e integrações dedicadas',
      'SLA e onboarding',
    ],
    cta: 'Falar com vendas',
  },
];

export function getPlan(id: string): Plan | undefined {
  return PLANS.find((p) => p.id === id);
}

export function creditsForPlan(plan: PlanId): number {
  return getPlan(plan)?.creditsPerMonth ?? 0;
}

export const DEFAULT_PLAN_ID: PlanId = 'free';

/**
 * Quantos créditos uma chamada consome, por modelo.
 * Baseline: gpt-5-nano = 1. Modelos caros cobram mais.
 */
const MODEL_CREDIT_COST: Record<string, number> = {
  // Nano tier — 1 crédito
  'gpt-5-nano': 1,
  'gpt-5.4-nano': 1,
  'gpt-4.1-nano': 1,
  // Mini tier — 2 créditos
  'gpt-5-mini': 2,
  'gpt-5.4-mini': 2,
  'gpt-4.1-mini': 2,
  'gpt-4o-mini': 2,
  'gpt-4o': 6,
  // Anthropic
  'claude-haiku-4-5-20251001': 5,
  'claude-haiku-4-5': 5,
  'claude-sonnet-4-6': 15,
};

function modelCatalogKey(model: string): string {
  const normalized = model.toLowerCase();
  return normalized.startsWith('ft:') ? normalized.slice(3) : normalized;
}

export function creditsForModel(model: string): number {
  const normalized = modelCatalogKey(model);
  if (MODEL_CREDIT_COST[normalized]) return MODEL_CREDIT_COST[normalized];
  // fallback: tenta por prefixo (gpt-5-nano-2026-xx-xx, etc.)
  for (const key of Object.keys(MODEL_CREDIT_COST)) {
    if (normalized.startsWith(key)) return MODEL_CREDIT_COST[key];
  }
  return 2;
}

/**
 * Tier do modelo — usado pra gating por plano.
 * 'nano' disponível em todos os planos Volt.
 * 'mini' é o default Volt e está disponível em todos os planos (2x crédito).
 * 'premium' = Haiku/Sonnet, só Scale+.
 */
export type ModelTier = 'nano' | 'mini' | 'premium';

const MODEL_TIER: Record<string, ModelTier> = {
  'gpt-5-nano': 'nano',
  'gpt-5.4-nano': 'nano',
  'gpt-4.1-nano': 'nano',
  'gpt-5-mini': 'mini',
  'gpt-5.4-mini': 'mini',
  'gpt-4.1-mini': 'mini',
  'gpt-4o-mini': 'mini',
  'gpt-4o': 'premium',
  'claude-haiku-4-5-20251001': 'premium',
  'claude-haiku-4-5': 'premium',
  'claude-sonnet-4-6': 'premium',
};

export function tierForModel(model: string): ModelTier {
  const normalized = modelCatalogKey(model);
  if (MODEL_TIER[normalized]) return MODEL_TIER[normalized];
  for (const key of Object.keys(MODEL_TIER)) {
    if (normalized.startsWith(key)) return MODEL_TIER[key];
  }
  // Modelo desconhecido: trata como mini (conservador).
  return 'mini';
}

/**
 * Tiers permitidos por plano no modo Volt (créditos).
 * BYOK não passa por esse gating — usuário paga o provider direto.
 */
const PLAN_ALLOWED_TIERS: Record<PlanId, ModelTier[]> = {
  free: ['nano', 'mini'],
  starter: ['nano', 'mini'],
  pro: ['nano', 'mini'],
  scale: ['nano', 'mini', 'premium'],
  enterprise: ['nano', 'mini', 'premium'],
};

export function isModelAllowedForPlan(plan: string, model: string): boolean {
  const tiers = PLAN_ALLOWED_TIERS[plan as PlanId];
  if (!tiers) return false;
  return tiers.includes(tierForModel(model));
}

export function allowedModelsForPlan(plan: string): ModelTier[] {
  return PLAN_ALLOWED_TIERS[plan as PlanId] ?? ['nano'];
}
