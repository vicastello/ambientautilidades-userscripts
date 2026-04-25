/**
 * Volt — Plans screen.
 * Catálogo de planos (consome GET /plans). Highlight no Pro.
 */

import { useEffect, useState } from 'react';
import { Button } from '@/popup/components/Button';
import { Screen } from '@/popup/components/Screen';
import { api, ApiError, NetworkError } from '@/shared/api';
import type { Plan, PlanInfo } from '@/shared/types';

interface PlansProps {
  currentPlan: Plan;
  onBack: () => void;
}

const ENTERPRISE_CONTACT_URL = 'https://voltbr.com/contato';
const PRICING_FALLBACK_URL = 'https://voltbr.com/precos';

function formatPrice(priceBRL: number): string {
  if (priceBRL === 0) return 'Grátis';
  return `R$ ${priceBRL.toLocaleString('pt-BR')}/mês`;
}

function openExternal(url: string) {
  if (chrome?.tabs?.create) {
    chrome.tabs.create({ url });
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function Plans({ currentPlan, onBack }: PlansProps) {
  const [plans, setPlans] = useState<PlanInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkoutPending, setCheckoutPending] = useState<Plan | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { plans } = await api.getPlans();
        if (!cancelled) setPlans(plans);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof NetworkError) {
          setError('Sem conexão com o servidor Volt.');
        } else {
          setError('Não foi possível carregar os planos.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSubscribe(plan: PlanInfo) {
    if (plan.id === 'free') return;
    if (plan.id === 'enterprise') {
      openExternal(ENTERPRISE_CONTACT_URL);
      return;
    }
    setCheckoutError(null);
    setCheckoutPending(plan.id);
    try {
      const { url } = await api.createCheckoutSession(plan.id);
      openExternal(url);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'billing_unavailable') {
        setCheckoutError(
          'Cobrança ainda não habilitada. Abrindo página de planos no site…',
        );
        openExternal(`${PRICING_FALLBACK_URL}?plano=${plan.id}`);
      } else if (err instanceof NetworkError) {
        setCheckoutError('Sem conexão com o servidor Volt.');
      } else if (err instanceof ApiError) {
        setCheckoutError(err.message);
      } else {
        setCheckoutError('Não foi possível iniciar a cobrança.');
      }
    } finally {
      setCheckoutPending(null);
    }
  }

  return (
    <Screen onBack={onBack}>
      <div className="mb-4">
        <h1 className="text-volt-xl font-semibold">Planos Volt</h1>
        <p className="mt-1 text-[13px] text-volt-text-dim">
          Todos os planos rodam <span className="font-medium text-volt-text">gpt-5-nano</span> — o
          melhor custo-benefício pra SAC Shopee.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-volt-md border border-volt-danger/40 bg-volt-danger/10 px-3 py-2 text-[13px] text-volt-danger"
        >
          {error}
        </div>
      )}

      {!plans && !error && (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-1 items-center justify-center text-volt-text-dim"
        >
          Carregando planos…
        </div>
      )}

      {plans && (
        <ul className="flex flex-col gap-3">
          {plans.map((p) => {
            const isCurrent = p.id === currentPlan;
            const isEnterprise = p.id === 'enterprise';
            return (
              <li
                key={p.id}
                className={[
                  'rounded-volt-lg border p-4',
                  p.highlight
                    ? 'border-volt-primary-500 bg-volt-primary-900/30 shadow-volt-md'
                    : 'border-volt-border bg-volt-surface',
                ].join(' ')}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-volt-md font-semibold text-volt-text">{p.name}</h2>
                      {p.highlight && (
                        <span className="rounded-volt-full bg-volt-spark-500/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-volt-spark-400">
                          Mais escolhido
                        </span>
                      )}
                      {isCurrent && (
                        <span className="rounded-volt-full border border-volt-success/40 bg-volt-success/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-volt-success">
                          Atual
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] text-volt-text-dim">{p.tagline}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-volt-md font-semibold text-volt-text">
                      {isEnterprise ? 'Sob consulta' : formatPrice(p.priceBRL)}
                    </div>
                    {!isEnterprise && (
                      <div className="text-[11px] text-volt-text-dim">
                        {p.creditsPerMonth.toLocaleString('pt-BR')} respostas
                      </div>
                    )}
                  </div>
                </div>

                <ul className="mt-3 flex flex-col gap-1 text-[12px] text-volt-text-dim">
                  {p.features.map((f) => (
                    <li key={f} className="flex gap-2">
                      <span className="text-volt-spark-400" aria-hidden="true">
                        ⚡
                      </span>
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>

                {!isCurrent && (
                  <div className="mt-3">
                    <Button
                      size="sm"
                      variant={p.highlight ? 'primary' : 'secondary'}
                      fullWidth
                      loading={checkoutPending === p.id}
                      disabled={checkoutPending !== null && checkoutPending !== p.id}
                      onClick={() => void handleSubscribe(p)}
                    >
                      {p.cta}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {checkoutError && (
        <div
          role="alert"
          className="mt-3 rounded-volt-md border border-volt-warning/40 bg-volt-warning/10 px-3 py-2 text-[12px] text-volt-warning"
        >
          {checkoutError}
        </div>
      )}
    </Screen>
  );
}
