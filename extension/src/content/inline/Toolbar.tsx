/**
 * Volt — Inline Toolbar (refeita em 2 rows).
 *
 * Row 1: brand wordmark + tom chips + créditos
 * Row 2: textarea de instrução opcional + Gerar (full-width input)
 *
 * "Gerar" agora dispara a regeneração do <SuggestionDeck> (3 cards inline)
 * em vez de enfiar uma única resposta direto no textarea — assim a UX bate
 * com a expectativa do usuário (3 sugestões, escolhe uma).
 *
 * Bug fix: agora envia `state.scraped` real ao backend (antes mandava só
 * "(gerar resposta ao cliente)" → IA respondia genérico).
 */

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Logo } from '@/popup/components/Logo';
import { storage } from '@/shared/storage';
import type { Length, Tone } from '@/shared/types';
import { panelStore } from '../state/panelStore';
import { generateSuggestions } from './suggestionsGen';
import { suggestionKey } from './buildPrompt';

const TONES: Array<{ value: Tone; label: string }> = [
  { value: 'amigavel', label: 'Amigável' },
  { value: 'profissional', label: 'Profissional' },
  { value: 'direto', label: 'Direto' },
];

const LENGTHS: Array<{ value: Length; label: string }> = [
  { value: 'curto', label: 'Curto' },
  { value: 'medio', label: 'Médio' },
  { value: 'longo', label: 'Longo' },
];

export function Toolbar() {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getState);
  const [hint, setHint] = useState('');

  useEffect(() => {
    setHint(state.customInstruction);
  }, [state.buyerId]);

  if (!state.authChecked) return null;
  if (!state.user || !state.user.termsAcceptedAt) return null;

  const credits = state.user?.credits ?? 0;
  const lowCredits = credits <= 5;
  const activeSuggestionKey = suggestionKey(state.scraped, state.product, state.order);
  const suggestionsAreCurrent =
    state.suggestionsBuyerId === state.buyerId &&
    state.suggestionsKey === activeSuggestionKey;
  const currentSuggestions = suggestionsAreCurrent ? state.suggestions : [];
  const currentSuggestionsLoading = suggestionsAreCurrent
    ? state.suggestionsLoading
    : false;
  const visibleError =
    state.errorCode === 'insufficient_credits' ||
    (suggestionsAreCurrent && state.suggestionsErrorCode === 'insufficient_credits')
      ? null
      : state.error || (suggestionsAreCurrent ? state.suggestionsError : null);

  function regenerate() {
    if (currentSuggestionsLoading) return;
    const trimmedHint = hint.trim();
    panelStore.set('customInstruction', trimmedHint);
    // Call the generator DIRECTLY with force:true. The previous version tried
    // to trigger via state poking ("scraped: [...state.scraped]") which the
    // deck's useEffect ignored when content didn't change → button stuck.
    void generateSuggestions({ force: true });
  }

  function onTone(t: Tone) {
    panelStore.set('tone', t);
    void storage.set('voltDefaultTone', t);
  }

  function onLength(l: Length) {
    panelStore.set('length', l);
    void storage.set('voltDefaultLength', l);
  }

  function toggleEmojis() {
    const next = !state.useEmojis;
    panelStore.set('useEmojis', next);
    void storage.set('voltUseEmojis', next);
  }

  return (
    <div className="vi-toolbar" role="toolbar" aria-label="Volt — controles">
      <div className="vi-toolbar-row vi-toolbar-row-1">
        <div className="vi-brand">
          <Logo
            variant="wordmark"
            size={14}
            markColor="var(--vi-orange)"
            title="Volt"
          />
        </div>
        <span className="vi-toolbar-label">Tom</span>
        {TONES.map((c) => (
          <button
            key={c.value}
            type="button"
            className="vi-chip"
            data-active={state.tone === c.value}
            onClick={() => onTone(c.value)}
            title={`Privilegia tom ${c.label.toLowerCase()} nas sugestões`}
          >
            {c.label}
          </button>
        ))}
        <span className="vi-toolbar-divider" />
        <span className="vi-toolbar-label">Tamanho</span>
        {LENGTHS.map((l) => (
          <button
            key={l.value}
            type="button"
            className="vi-chip"
            data-active={state.length === l.value}
            onClick={() => onLength(l.value)}
            title={`Resposta de tamanho ${l.label.toLowerCase()}`}
          >
            {l.label}
          </button>
        ))}
        <span className="vi-toolbar-divider" />
        <button
          type="button"
          className="vi-chip"
          data-active={state.useEmojis}
          onClick={toggleEmojis}
          title={state.useEmojis ? 'Emojis ativados — clique pra desativar' : 'Emojis desativados — clique pra ativar'}
          aria-pressed={state.useEmojis}
        >
          {state.useEmojis ? '😊 Com emojis' : '🚫 Sem emojis'}
        </button>
        <span
          className="vi-credits"
          data-low={lowCredits ? 'true' : 'false'}
          title={`${credits.toLocaleString('pt-BR')} créditos restantes no plano ${state.user.plan}`}
        >
          {credits.toLocaleString('pt-BR')} créditos
        </span>
        <span
          className="vi-version"
          title={`Volt ${(chrome?.runtime?.getManifest?.()?.version) ?? '?'}`}
        >
          v{(chrome?.runtime?.getManifest?.()?.version) ?? '?'}
        </span>
      </div>

      <div className="vi-toolbar-row vi-toolbar-row-2">
        <input
          className="vi-input"
          type="text"
          placeholder="Rascunho ou instrução opcional (ex: sinto muito, posso gerar um cupom...)"
          value={hint}
          onChange={(e) => setHint(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !currentSuggestionsLoading) {
              e.preventDefault();
              regenerate();
            }
          }}
          disabled={currentSuggestionsLoading}
        />
        <button
          type="button"
          className="vi-btn-primary"
          disabled={currentSuggestionsLoading || !state.buyerId}
          onClick={regenerate}
          title={state.buyerId ? 'Gerar 3 sugestões' : 'Abra uma conversa antes'}
        >
          {currentSuggestionsLoading ? (
            <>
              <span className="vi-spinner" aria-hidden /> Gerando…
            </>
          ) : (
            <>
              <Logo
                variant="mark"
                size={11}
                markColor="currentColor"
                title=""
              />{' '}
              {hint.trim()
                ? 'Aprimorar em 3 versões'
                : currentSuggestions.length > 0
                  ? 'Regenerar 3 sugestões'
                  : 'Gerar 3 sugestões'}
            </>
          )}
        </button>
      </div>

      {visibleError && <div className="vi-error">{visibleError}</div>}
    </div>
  );
}
