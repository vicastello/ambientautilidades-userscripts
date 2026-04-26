/**
 * Volt — Inline auth/terms banner.
 * Fica acima da toolbar. Some quando user logado + termos aceitos.
 */

import { useState, useSyncExternalStore } from 'react';
import { Logo } from '@/popup/components/Logo';
import { sendMessage } from '@/shared/messages';
import { panelStore } from '../state/panelStore';

function openOptions() {
  try {
    if (chrome?.runtime?.openOptionsPage) chrome.runtime.openOptionsPage();
  } catch {
    /* swallow */
  }
}

export function Banner() {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getState);
  const [acceptingTerms, setAcceptingTerms] = useState(false);
  const [termsError, setTermsError] = useState<string | null>(null);

  if (!state.authChecked) return null;

  const needsAuth = !state.user;
  const needsTerms = !!state.user && !state.user.termsAcceptedAt;

  if (!needsAuth && !needsTerms) return null;

  async function acceptTerms() {
    setAcceptingTerms(true);
    setTermsError(null);
    try {
      const doc = await sendMessage({ type: 'terms:get' });
      await sendMessage({
        type: 'terms:accept',
        payload: { version: doc.version },
      });
      // Refresh user
      const { user, authenticated } = await sendMessage({ type: 'auth:getUser' });
      panelStore.patch({ user: authenticated ? user : null });
    } catch (err) {
      setTermsError(err instanceof Error ? err.message : 'Falha ao aceitar.');
    } finally {
      setAcceptingTerms(false);
    }
  }

  return (
    <div className="vi-banner" role="status">
      <Logo variant="mark" size={14} markColor="var(--vi-orange)" title="Volt" />
      <span className="vi-banner-text">
        {needsAuth
          ? 'Faça login na Volt pra gerar respostas com IA.'
          : termsError
          ? termsError
          : 'Aceite os termos da Volt pra começar — processamento de mensagens em conformidade com a LGPD.'}
      </span>
      {needsAuth ? (
        <button type="button" className="vi-banner-cta" onClick={openOptions}>
          Entrar
        </button>
      ) : (
        <button
          type="button"
          className="vi-banner-cta"
          onClick={() => void acceptTerms()}
          disabled={acceptingTerms}
        >
          {acceptingTerms ? 'Aceitando…' : 'Aceitar e continuar'}
        </button>
      )}
    </div>
  );
}
