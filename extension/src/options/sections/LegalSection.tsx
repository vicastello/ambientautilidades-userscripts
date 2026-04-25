/**
 * Volt — LegalSection.
 * Fetches and renders the current Terms. If user hasn't accepted, prompts for consent.
 */

import { useEffect, useState } from 'react';
import { Section } from '../components/Section';
import { Button } from '@/popup/components/Button';
import { sendMessage } from '@/shared/messages';
import { useToast } from '../components/Toast';
import type { TermsDoc, User } from '@/shared/types';

interface LegalSectionProps {
  user: User;
  onUserUpdated: (next: User) => void;
}

export function LegalSection({ user, onUserUpdated }: LegalSectionProps) {
  const [terms, setTerms] = useState<TermsDoc | null>(null);
  const [loadingTerms, setLoadingTerms] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const toast = useToast();

  const alreadyAccepted = Boolean(user.termsAcceptedAt);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingTerms(true);
      setLoadError(null);
      try {
        const doc = await sendMessage({ type: 'terms:get' });
        if (!cancelled) setTerms(doc);
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error ? err.message : 'Falha ao carregar termos.',
          );
        }
      } finally {
        if (!cancelled) setLoadingTerms(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onAccept() {
    if (!terms) return;
    if (!accepted) return;
    setSubmitting(true);
    try {
      const res = await sendMessage({
        type: 'terms:accept',
        payload: { version: terms.version },
      });
      onUserUpdated({ ...user, termsAcceptedAt: res.termsAcceptedAt });
      toast.success('Termos aceitos.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Falha ao registrar aceite.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Section
      id="lgpd"
      title="Privacidade (LGPD)"
      description="Tratamos dados de buyers da Shopee conforme a LGPD. Você controla o que guardamos."
    >
      {alreadyAccepted ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 rounded-volt-md border border-volt-success/40 bg-volt-success/10 px-3 py-2 text-[13px] text-volt-success">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <span>
              Termos aceitos em{' '}
              <strong>{formatDatePtBR(user.termsAcceptedAt!)}</strong>
              {terms?.version && <> · versão {terms.version}</>}
            </span>
          </div>
          <TermsBody terms={terms} loading={loadingTerms} error={loadError} />
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <TermsBody terms={terms} loading={loadingTerms} error={loadError} />

          <label className="flex items-start gap-2 text-[13px] text-volt-text">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.currentTarget.checked)}
              disabled={!terms || submitting}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-volt-primary-600"
              aria-describedby="volt-legal-hint"
            />
            <span>
              Li e aceito os{' '}
              <strong className="text-volt-text">Termos de Uso e Privacidade</strong>
              {terms?.version && <> (versão {terms.version})</>}.
            </span>
          </label>
          <p id="volt-legal-hint" className="text-[12px] text-volt-text-dim">
            Sem aceite não é possível gerar respostas.
          </p>

          <div className="flex justify-end">
            <Button
              variant="primary"
              onClick={onAccept}
              loading={submitting}
              disabled={!accepted || !terms || submitting}
            >
              Aceitar termos
            </Button>
          </div>
        </div>
      )}
    </Section>
  );
}

function TermsBody({
  terms,
  loading,
  error,
}: {
  terms: TermsDoc | null;
  loading: boolean;
  error: string | null;
}) {
  return (
    <div
      className="max-h-[280px] overflow-y-auto rounded-volt-md border border-volt-border bg-volt-neutral-900/50 p-4 text-[13px] leading-[20px] text-volt-text-dim"
      tabIndex={0}
      aria-label="Texto dos termos"
    >
      {loading && <p>Carregando termos…</p>}
      {!loading && error && (
        <p role="alert" className="text-volt-danger">
          {error}
        </p>
      )}
      {!loading && !error && terms && (
        <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-[20px] text-volt-text-dim">
          {terms.content}
        </pre>
      )}
      {!loading && !error && !terms && <p>Sem termos disponíveis.</p>}
    </div>
  );
}

function formatDatePtBR(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}
