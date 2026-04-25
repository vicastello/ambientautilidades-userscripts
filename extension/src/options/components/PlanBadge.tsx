/**
 * Volt — PlanBadge.
 * Colored pill per plan tier. Token-only colors.
 */

import type { Plan } from '@/shared/types';

interface PlanBadgeProps {
  plan: Plan;
  size?: 'sm' | 'md';
}

const PLAN_LABEL: Record<Plan, string> = {
  free: 'Free',
  starter: 'Starter',
  pro: 'Pro',
  scale: 'Scale',
  enterprise: 'Enterprise',
};

const PLAN_STYLES: Record<Plan, string> = {
  // neutral
  free: 'border-volt-border bg-volt-neutral-900/60 text-volt-neutral-300',
  // primary (soft)
  starter:
    'border-volt-primary-500/40 bg-volt-primary-500/15 text-volt-primary-300',
  // primary-bold
  pro: 'border-volt-primary-600 bg-volt-primary-600 text-white',
  // spark (energy)
  scale:
    'border-volt-spark-500/50 bg-volt-spark-500/15 text-volt-spark-400',
  // elevated / dignified
  enterprise:
    'border-volt-neutral-600 bg-volt-neutral-700 text-volt-neutral-50',
};

export function PlanBadge({ plan, size = 'md' }: PlanBadgeProps) {
  const cls = PLAN_STYLES[plan] ?? PLAN_STYLES.free;
  const sizeCls =
    size === 'sm'
      ? 'px-2 py-0.5 text-[11px]'
      : 'px-2.5 py-1 text-[12px]';

  return (
    <span
      className={[
        'inline-flex items-center gap-1 rounded-volt-full border font-semibold uppercase tracking-wide',
        cls,
        sizeCls,
      ].join(' ')}
      aria-label={`Plano ${PLAN_LABEL[plan]}`}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-volt-full bg-current opacity-80" />
      {PLAN_LABEL[plan] ?? plan}
    </span>
  );
}
