/**
 * Volt — Panel state store.
 *
 * Zero-deps vanilla store designed for useSyncExternalStore. Keeps the panel
 * decoupled from React lifecycle so DOM observers (in `dom/shopee.ts`) can
 * push updates without re-rendering the whole tree.
 */

import type {
  ChatResponse,
  Length,
  SuggestionAnalysisPlan,
  SuggestionQualityDebug,
  SuggestionTrainingContext,
  Tone,
  User,
} from '@/shared/types';
import type {
  ScrapedMessage,
  ScrapedOrder,
  ScrapedProduct,
} from '../dom/shopee';

export interface PanelUiState {
  collapsed: boolean;
  position: { x: number; y: number } | null;
}

/**
 * One generated suggestion card.
 *
 * `stance` is the per-intent stance key (e.g. "confirm_with_hook"). `label`,
 * `subtitle`, `emoji` come from the stance metadata so the deck can render
 * intent-aware headers ("Confirmar / Resolver / Detalhes" instead of always
 * "Sim / Não / Alternativa").
 */
export interface Suggestion {
  stance: string;
  label: string;
  subtitle: string;
  emoji: string;
  text: string;
  creditsRemaining: number;
  context?: SuggestionTrainingContext;
  debug?: {
    analysisPlan?: SuggestionAnalysisPlan;
    quality?: SuggestionQualityDebug;
    backendLatencyMs?: number;
    contextSnapshot?: SuggestionTrainingContext['contextSnapshot'];
  };
  /** When true, "Enviar agora" should ALSO click Shopee's "Falar com a Shopee"
   *  button after sending — used by shopee_redirect / refund stances. */
  triggerShopeeContact?: boolean;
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
  order: ScrapedOrder | null;

  // Controls
  tone: Tone;
  length: Length;
  fidelity: number;
  customInstruction: string;
  useEmojis: boolean;

  // Generation (manual single-response)
  generating: boolean;
  lastResponse: ChatResponse | null;
  responseDraft: string;
  error: string | null;
  errorCode: string | null;
  feedbackSent: boolean;

  // Suggestion deck (auto-gen 3 cards inline below last buyer msg)
  suggestions: Suggestion[];
  suggestionsBuyerId: string | null;
  suggestionsKey: string | null; // signature of buyer + last msg, dedupe regen
  suggestionsLoading: boolean;
  suggestionsError: string | null;
  suggestionsErrorCode: string | null;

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
  order: null,

  tone: 'amigavel',
  length: 'medio',
  fidelity: 0.7,
  customInstruction: '',
  useEmojis: false,

  generating: false,
  lastResponse: null,
  responseDraft: '',
  error: null,
  errorCode: null,
  feedbackSent: false,

  suggestions: [],
  suggestionsBuyerId: null,
  suggestionsKey: null,
  suggestionsLoading: false,
  suggestionsError: null,
  suggestionsErrorCode: null,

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
    order: ScrapedOrder | null;
  }): void {
    const prev = this.state;
    const buyerChanged = prev.buyerId !== params.buyerId;
    const scraped =
      !buyerChanged && params.scraped.length === 0 && prev.scraped.length > 0
        ? prev.scraped
        : params.scraped;
    this.state = {
      ...prev,
      buyerId: params.buyerId,
      buyerName: params.buyerName,
      scraped,
      product: params.product,
      order: params.order,
      ...(buyerChanged
        ? {
            lastResponse: null,
            responseDraft: '',
            error: null,
            errorCode: null,
            feedbackSent: false,
            customInstruction: '',
            suggestions: [],
            suggestionsBuyerId: null,
            suggestionsKey: null,
            suggestionsLoading: false,
            suggestionsError: null,
            suggestionsErrorCode: null,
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
