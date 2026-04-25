/**
 * Volt — ProviderSection.
 * Discrete switch between Volt credits and BYOK. Saves instantly on change
 * (per spec: autosave for single discrete choices is OK).
 */

import { useMemo, useState } from 'react';
import { Section } from '../components/Section';
import { sendMessage } from '@/shared/messages';
import { useToast } from '../components/Toast';
import type { Preferences, Provider, User } from '@/shared/types';

interface ProviderSectionProps {
  user: User;
  onUserUpdated: (next: User) => void;
  onOpenByok: () => void;
}

const DEFAULT_PREFS: Preferences = {
  defaultTone: 'amigavel',
  defaultLength: 'medio',
  fidelityLevel: 0.7,
  provider: 'volt',
  byokProvider: null,
  byokModel: null,
};

export function ProviderSection({
  user,
  onUserUpdated,
  onOpenByok,
}: ProviderSectionProps) {
  const prefs = useMemo<Preferences>(
    () => user.preferences ?? DEFAULT_PREFS,
    [user.preferences],
  );
  const [pending, setPending] = useState<Provider | null>(null);
  const toast = useToast();

  const current = prefs.provider;
  const hasByokKey = prefs.byokProvider != null;

  async function select(next: Provider) {
    if (next === current || pending) return;
    setPending(next);
    try {
      const updated = await sendMessage({
        type: 'me:patch',
        payload: { preferences: { provider: next } },
      });
      onUserUpdated(updated);
      toast.success(
        next === 'volt'
          ? 'Modo Volt ativado.'
          : 'Modo BYOK ativado.',
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Falha ao trocar o provedor.',
      );
    } finally {
      setPending(null);
    }
  }

  const showByokWarning = current === 'byok' && !hasByokKey;

  return (
    <Section
      id="provedor"
      title="Provedor de IA"
      description="Escolha como as respostas são cobradas. Você pode trocar a qualquer momento."
    >
      <div
        role="radiogroup"
        aria-label="Provedor de IA"
        className="flex flex-col gap-3"
      >
        <ProviderCard
          value="volt"
          checked={current === 'volt'}
          loading={pending === 'volt'}
          title="Créditos Volt"
          badge="Recomendado"
          description="Use os créditos do seu plano. Configure BYOK apenas se quiser modelo específico ou controle de custo."
          onSelect={select}
        />
        <ProviderCard
          value="byok"
          checked={current === 'byok'}
          loading={pending === 'byok'}
          title="Chave própria (BYOK)"
          description="Cobrado direto no seu provedor. Precisa adicionar chave na próxima seção."
          onSelect={select}
        />
      </div>

      {showByokWarning && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-3 rounded-volt-md border border-volt-warning/40 bg-volt-warning/10 px-4 py-3 text-[13px] text-volt-warning"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
          <div className="flex flex-1 flex-col gap-1">
            <p className="font-medium">Adicione uma chave BYOK antes de usar este modo</p>
            <p className="text-volt-text-dim">
              Sem chave cadastrada, as requisições vão falhar. Abra a seção{' '}
              <button
                type="button"
                onClick={onOpenByok}
                className="font-medium text-volt-warning underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-volt-primary-500"
              >
                Chave própria (BYOK)
              </button>{' '}
              pra registrar.
            </p>
          </div>
        </div>
      )}
    </Section>
  );
}

interface ProviderCardProps {
  value: Provider;
  checked: boolean;
  loading: boolean;
  title: string;
  description: string;
  badge?: string;
  onSelect: (v: Provider) => void;
}

function ProviderCard({
  value,
  checked,
  loading,
  title,
  description,
  badge,
  onSelect,
}: ProviderCardProps) {
  return (
    <label
      className={[
        'flex cursor-pointer items-start gap-3 rounded-volt-lg border p-4 transition-colors',
        'focus-within:ring-2 focus-within:ring-volt-primary-500',
        checked
          ? 'border-volt-primary-500 bg-volt-primary-600/10 shadow-volt-sm'
          : 'border-volt-border bg-volt-neutral-900/40 hover:border-volt-neutral-600',
      ].join(' ')}
    >
      <input
        type="radio"
        name="volt-provider"
        value={value}
        checked={checked}
        onChange={() => onSelect(value)}
        disabled={loading}
        className="sr-only"
      />
      <span
        aria-hidden="true"
        className={[
          'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-volt-full border-2 transition-colors',
          checked
            ? 'border-volt-primary-400 bg-volt-primary-500/20'
            : 'border-volt-neutral-600 bg-transparent',
        ].join(' ')}
      >
        {checked && (
          <span className="h-2 w-2 rounded-volt-full bg-volt-primary-400" />
        )}
      </span>
      <div className="flex flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-volt-md font-semibold text-volt-text">{title}</span>
          {badge && (
            <span className="rounded-volt-full border border-volt-primary-500/40 bg-volt-primary-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-volt-primary-300">
              {badge}
            </span>
          )}
          {loading && (
            <span className="text-[12px] text-volt-text-dim" aria-live="polite">
              salvando…
            </span>
          )}
        </div>
        <p className="text-[13px] leading-[18px] text-volt-text-dim">{description}</p>
      </div>
    </label>
  );
}
