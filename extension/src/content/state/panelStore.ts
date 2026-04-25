/**
 * Volt — Panel state store.
 *
 * Zero-deps vanilla store designed for useSyncExternalStore. Keeps the panel
 * decoupled from React lifecycle so DOM observers (in `dom/shopee.ts`) can
 * push updates without re-rendering the whole tree.
 */

import type { ChatResponse, Length, Tone, User } from '@/shared/types';
import type { ScrapedMessage, ScrapedProduct } from '../dom/shopee';

export interface PanelUiState {
  collapsed: boolean;
  position: { x: number; y: number } | null;
}

export interface PanelState {
  // Auth / gating
  user: User | null;
  authChecked: boolean;

  // Current conversation
  buyerId: string | null;
  buyerName: string;
  scraped: ScrapedMessage[];
  product: ScrapedProduct | null;

  // Controls
  tone: Tone;
  length: Length;
  fidelity: number;
  customInstruction: string;

  // Generation
  generating: boolean;
  lastResponse: ChatResponse | null;
  responseDraft: string; // user-editable copy of the generated text
  error: string | null;
  errorCode: string | null;
  feedbackSent: boolean;

  // UI
  ui: PanelUiState;
}

export type Listener = () => void;

const DEFAULT_STATE: PanelState = {
  user: null,
  authChecked: false,

  buyerId: null,
  buyerName: 'cliente',
  scraped: [],
  product: null,

  tone: 'amigavel',
  length: 'medio',
  fidelity: 0.7,
  customInstruction: '',

  generating: false,
  lastResponse: null,
  responseDraft: '',
  error: null,
  errorCode: null,
  feedbackSent: false,

  ui: {
    collapsed: false,
    position: null,
  },
};

class PanelStore {
  private state: PanelState = { ...DEFAULT_STATE };
  private listeners = new Set<Listener>();

  getState = (): PanelState => this.state;

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };

  private emit() {
    for (const l of this.listeners) l();
  }

  set<K extends keyof PanelState>(key: K, value: PanelState[K]): void {
    if (this.state[key] === value) return;
    this.state = { ...this.state, [key]: value };
    this.emit();
  }

  patch(partial: Partial<PanelState>): void {
    this.state = { ...this.state, ...partial };
    this.emit();
  }

  patchUi(partial: Partial<PanelUiState>): void {
    this.state = { ...this.state, ui: { ...this.state.ui, ...partial } };
    this.emit();
  }

  /**
   * Replace conversation context when the active buyer changes. Resets
   * generation-specific fields (response, draft, error) so we never carry
   * a previous buyer's draft into a new thread.
   */
  setBuyer(params: {
    buyerId: string;
    buyerName: string;
    scraped: ScrapedMessage[];
    product: ScrapedProduct | null;
  }): void {
    const prev = this.state;
    const buyerChanged = prev.buyerId !== params.buyerId;
    this.state = {
      ...prev,
      buyerId: params.buyerId,
      buyerName: params.buyerName,
      scraped: params.scraped,
      product: params.product,
      ...(buyerChanged
        ? {
            lastResponse: null,
            responseDraft: '',
            error: null,
            errorCode: null,
            feedbackSent: false,
            customInstruction: '',
          }
        : {}),
    };
    this.emit();
  }

  reset(): void {
    this.state = { ...DEFAULT_STATE, ui: this.state.ui };
    this.emit();
  }
}

export const panelStore = new PanelStore();
