/**
 * Volt — Dashboard (post-login).
 * Mostra loja, plano, créditos e atalhos.
 */

import { Button } from '@/popup/components/Button';
import { Screen } from '@/popup/components/Screen';
import { Logo } from '@/popup/components/Logo';
import { VoltBanner } from '@/shared/components/VoltBanner';
import type { Plan, User } from '@/shared/types';

interface DashboardProps {
  user: User;
  onLogout: () => void;
  onViewPlans: () => void;
}

const SHOPEE_CHAT_URL = 'https://seller.shopee.com.br/new-webchat/conversations';

const PLAN_LABEL: Record<Plan, string> = {
  free: 'Free',
  starter: 'Starter',
  pro: 'Pro',
  scale: 'Scale',
  enterprise: 'Enterprise',
};

const PLAN_QUOTA: Record<Plan, number> = {
  free: 50,
  starter: 500,
  pro: 2000,
  scale: 8000,
  enterprise: 25000,
};

function openOptions() {
  if (chrome?.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  }
}

function openShopeePanel() {
  if (chrome?.tabs?.create) {
    chrome.tabs.create({ url: SHOPEE_CHAT_URL });
  } else {
    window.open(SHOPEE_CHAT_URL, '_blank', 'noopener,noreferrer');
  }
}

export function Dashboard({ user, onLogout, onViewPlans }: DashboardProps) {
  const planLabel = PLAN_LABEL[user.plan] ?? 'Free';
  const quota = PLAN_QUOTA[user.plan] ?? 50;
  const usedPct = Math.min(
    100,
    Math.max(0, Math.round(((quota - user.credits) / quota) * 100)),
  );
  const lowCredits = user.credits <= Math.max(5, Math.floor(quota * 0.1));

  return (
    <Screen>
      <section
        className="mb-4 rounded-volt-lg border border-volt-border bg-volt-surface p-4 shadow-volt-md"
        aria-label="Resumo da conta"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[12px] uppercase tracking-wide text-volt-text-dim">
              Loja conectada
            </p>
            <p
              className="mt-1 truncate text-volt-md font-semibold text-volt-text"
              title={user.storeName}
            >
              {user.storeName}
            </p>
            <p
              className="mt-0.5 truncate text-[12px] text-volt-text-dim"
              title={user.email}
            >
              {user.email}
            </p>
          </div>
          <span className="rounded-volt-full border border-volt-border bg-volt-neutral-900/60 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-volt-neutral-300">
            {planLabel}
          </span>
        </div>

        <div className="mt-4 rounded-volt-md bg-volt-neutral-900/60 px-3 py-2">
          <div className="flex items-center gap-3">
            <Logo variant="mark" size={18} />
            <div className="flex flex-1 items-baseline justify-between">
              <span className="text-[12px] text-volt-text-dim">Créditos restantes</span>
              <span
                className={
                  'text-volt-lg font-semibold ' +
                  (lowCredits ? 'text-volt-danger' : 'text-volt-spark-400')
                }
              >
                {user.credits.toLocaleString('pt-BR')}
              </span>
            </div>
          </div>
          <div
            className="mt-2 h-1.5 w-full overflow-hidden rounded-volt-full bg-volt-neutral-800"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={usedPct}
            aria-label={`${usedPct}% dos créditos usados`}
          >
            <div
              className={
                'h-full transition-[width] duration-300 ' +
                (lowCredits ? 'bg-volt-danger' : 'bg-volt-spark-500')
              }
              style={{ width: `${usedPct}%` }}
            />
          </div>
          <p className="mt-1 text-[11px] text-volt-text-dim">
            {user.credits.toLocaleString('pt-BR')} de {quota.toLocaleString('pt-BR')} respostas · plano {planLabel}
          </p>
        </div>
      </section>

      <VoltBanner className="mb-3" />

      <div className="flex flex-col gap-2">
        <Button variant="primary" size="md" fullWidth onClick={openShopeePanel}>
          Abrir painel na Shopee
        </Button>
        <Button variant="secondary" size="md" fullWidth onClick={onViewPlans}>
          {user.plan === 'free' ? 'Ver planos e fazer upgrade' : 'Ver planos'}
        </Button>
        <Button variant="ghost" size="sm" fullWidth onClick={openOptions}>
          Configurações
        </Button>
      </div>

      <div className="mt-auto pt-4">
        <Button variant="ghost" size="sm" fullWidth onClick={onLogout}>
          Sair
        </Button>
      </div>
    </Screen>
  );
}
