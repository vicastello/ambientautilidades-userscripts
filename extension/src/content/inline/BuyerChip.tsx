/**
 * Volt — Buyer-bar chip.
 * Pequeno chip "⚡ Volt · 49" inserido na barra de info do comprador.
 * Click abre o popup da extensão (configs, planos, BYOK).
 */

import { useSyncExternalStore } from 'react';
import { Logo } from '@/popup/components/Logo';
import { panelStore } from '../state/panelStore';

function openOptions() {
  try {
    if (chrome?.runtime?.openOptionsPage) chrome.runtime.openOptionsPage();
  } catch {
    /* swallow */
  }
}

export function BuyerChip() {
  const state = useSyncExternalStore(panelStore.subscribe, panelStore.getState);
  if (!state.user) return null;
  const credits = Math.max(0, state.user.credits | 0);
  return (
    <button
      type="button"
      className="vi-buyer-chip"
      onClick={openOptions}
      title="Volt — abrir configurações"
    >
      <Logo variant="mark" size={11} markColor="currentColor" title="Volt" />
      Volt · {credits.toLocaleString('pt-BR')}
    </button>
  );
}
