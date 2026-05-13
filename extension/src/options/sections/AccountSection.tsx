/**
 * Volt — AccountSection.
 * Read-only account summary: email, plan, credits.
 * Logout handled by the shell top-bar button; this section only surfaces data.
 */

import { useState } from 'react';
import { Section } from '../components/Section';
import { PlanBadge } from '../components/PlanBadge';
import { Button } from '@/popup/components/Button';
import { api, ApiError, NetworkError } from '@/shared/api';
import { useToast } from '../components/Toast';
import type { User } from '@/shared/types';

interface AccountSectionProps {
  user: User;
}

function openExternal(url: string) {
  if (chrome?.tabs?.create) {
    chrome.tabs.create({ url });
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function AccountSection({ user }: AccountSectionProps) {
  const [openingPortal, setOpeningPortal] = useState(false);
  const toast = useToast();
  const isPaid = user.plan !== 'free' && user.plan !== 'enterprise';

  async function openPortal() {
    setOpeningPortal(true);
    try {
      const { url } = await api.createPortalSession();
      openExternal(url);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'no_stripe_customer') {
        toast.error('Você ainda não tem uma assinatura ativa.');
      } else if (err instanceof ApiError && err.code === 'billing_unavailable') {
        toast.error('Cobrança indisponível no momento.');
      } else if (err instanceof NetworkError) {
        toast.error('Sem conexão com o servidor Volt.');
      } else {
        toast.error('Não foi possível abrir o portal.');
      }
    } finally {
      setOpeningPortal(false);
    }
  }

  return (
    <Section
      id="conta"
      title="Conta"
      description="Informações da sua conta Volt. Pra editar e-mail ou senha, use o popup da extensão."
    >
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="E-mail">
          <span
            className="block truncate text-volt-md font-medium text-volt-text"
            title={user.email}
          >
            {user.email}
          </span>
        </Field>

        <Field label="Plano">
          <div className="flex items-center gap-2">
            <PlanBadge plan={user.plan} />
          </div>
        </Field>

        <Field label="Créditos disponíveis">
          <span className="block text-volt-2xl font-semibold tabular-nums text-volt-spark-400">
            {user.credits.toLocaleString('pt-BR')}
          </span>
          <span className="mt-0.5 block text-[12px] text-volt-text-dim">
            Saldo atualizado ao abrir. O consumo pode variar conforme o modelo e o processamento da IA.
          </span>
        </Field>

        <Field label="ID do usuário">
          <code
            className="block truncate rounded-volt-sm bg-volt-neutral-900/60 px-2 py-1 text-[12px] text-volt-text-dim"
            title={user.id}
          >
            {user.id}
          </code>
        </Field>
      </dl>

      <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-volt-border pt-6">
        {isPaid ? (
          <>
            <Button
              variant="secondary"
              size="md"
              loading={openingPortal}
              disabled={openingPortal}
              onClick={() => void openPortal()}
            >
              Gerenciar assinatura
            </Button>
            <span className="text-[12px] text-volt-text-dim">
              Atualize cartão, baixe invoices ou cancele pelo portal Stripe.
            </span>
          </>
        ) : (
          <span className="text-[12px] text-volt-text-dim">
            Pra acessar o portal de cobrança, assine um plano pago no popup → Planos.
          </span>
        )}
      </div>
    </Section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="mb-[6px] text-[12px] font-medium text-volt-neutral-400">
        {label}
      </dt>
      <dd className="m-0">{children}</dd>
    </div>
  );
}
