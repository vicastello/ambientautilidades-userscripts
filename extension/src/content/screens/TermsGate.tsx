/**
 * Volt — Terms gate.
 *
 * Blocks chat generation (but NOT auth / banner) until the user accepts the
 * current LGPD terms version. Fetches content from the backend via
 * `terms:get` and POSTs acceptance via `terms:accept`.
 */

import { useEffect, useState } from 'react';
import { sendMessage } from '@/shared/messages';
import type { TermsDoc } from '@/shared/types';
import { Button } from '../components/Button';

interface TermsGateProps {
  onAccepted: () => void;
}

export function TermsGate({ onAccepted }: TermsGateProps) {
  const [doc, setDoc] = useState<TermsDoc | null>(null);
  const [loading, setLoading] = useState(true);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await sendMessage({ type: 'terms:get' });
        if (!cancelled) setDoc(res);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Falha ao carregar os termos.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleAccept() {
    if (!doc) return;
    setAccepting(true);
    setError(null);
    try {
      await sendMessage({ type: 'terms:accept', payload: { version: doc.version } });
      onAccepted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao aceitar os termos.');
    } finally {
      setAccepting(false);
    }
  }

  return (
    <div className="volt-stack">
      <div>
        <h2 className="volt-h2">Termos de uso e privacidade</h2>
        <p className="volt-muted">
          A Volt precisa do seu aceite pra processar mensagens dos seus
          clientes. Sem isso, a geração fica bloqueada.
        </p>
      </div>

      {loading && <div className="volt-skeleton" style={{ height: 120 }} />}

      {error && (
        <div role="alert" className="volt-alert">
          {error}
        </div>
      )}

      {doc && (
        <div
          className="volt-card volt-scroll"
          style={{ maxHeight: 220, overflowY: 'auto' }}
        >
          <div className="volt-card-title">Versão {doc.version}</div>
          <div
            className="volt-muted"
            style={{
              whiteSpace: 'pre-wrap',
              color: 'var(--volt-text)',
              fontSize: 'var(--volt-font-size-sm)',
              lineHeight: 'var(--volt-line-sm)',
            }}
          >
            {doc.content}
          </div>
        </div>
      )}

      <Button
        variant="primary"
        fullWidth
        loading={accepting}
        disabled={!doc || loading}
        onClick={() => {
          void handleAccept();
        }}
      >
        Aceitar e continuar
      </Button>
    </div>
  );
}
