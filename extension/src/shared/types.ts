/**
 * Volt — Shared types.
 * Mirror of the backend contract (docs/API.md).
 */

export type Plan = 'free' | 'starter' | 'pro' | 'scale' | 'enterprise';

export interface PlanInfo {
  id: Plan;
  name: string;
  tagline: string;
  priceBRL: number;
  creditsPerMonth: number;
  overagePerReplyBRL: number | null;
  defaultModel: string;
  features: string[];
  cta: string;
  highlight?: boolean;
}
export type Provider = 'volt' | 'byok';
export type ByokProvider = 'openai' | 'anthropic' | null;
export type Tone =
  | 'amigavel'
  | 'profissional'
  | 'formal'
  | 'empolgado'
  | 'direto';
export type Length = 'curto' | 'medio' | 'longo';

export interface Preferences {
  defaultTone: Tone;
  defaultLength: Length;
  /** 0..1 — quão fielmente seguir exemplos preferidos do vendedor */
  fidelityLevel: number;
  provider: Provider;
  byokProvider: ByokProvider;
  byokModel: string | null;
}

export interface User {
  id: string;
  email: string;
  storeName: string;
  credits: number;
  plan: Plan;
  preferences?: Preferences;
  termsAcceptedAt?: string | null;
}

export interface AuthResponse {
  token: string;
  /** Refresh token (90d, opcional pra compat com backend stub). */
  refreshToken?: string;
  user: User;
}

export interface RefreshResponse {
  token: string;
  refreshToken: string;
}

export type MessageRole = 'user' | 'assistant' | 'system';

export interface Message {
  id: string;
  role: MessageRole;
  content: string;
  createdAt: string;
  wasEdited?: boolean;
  finalText?: string | null;
}

export interface ChatRequest {
  buyerId: string;
  messages: Array<{ role: MessageRole; content: string }>;
  tone?: Tone;
  length?: Length;
  fidelity?: number;
  model?: string;
  suggestionContext?: SuggestionTrainingContext | null;
}

export interface ChatResponse {
  id: string;
  content: string;
  model: string;
  creditsUsed: number;
  creditsRemaining: number;
  usedByok: boolean;
}

export type BannerVariant = 'upgrade' | 'announcement' | 'tip';

export interface Banner {
  id: string;
  title: string;
  subtitle: string;
  ctaText: string;
  ctaUrl: string;
  variant: BannerVariant;
  dismissible: boolean;
  imageUrl: string | null;
}

export type FeedbackAction = 'accepted' | 'edited' | 'rejected';

export interface FeedbackBody {
  messageId: string;
  action: FeedbackAction;
  finalText?: string | null;
}

export type SuggestionFeedbackReason =
  | 'accepted'
  | 'bad_response'
  | 'ignored_order_context'
  | 'asked_unnecessary_confirmation'
  | 'custom_improvement';

export interface SuggestionTrainingContext {
  version: 1;
  source: 'shopee_seller_extension';
  conversationKey?: string;
  tone?: Tone;
  length?: Length;
  useEmojis?: boolean;
  customInstruction?: string | null;
  intent?: string;
  selectedStance?: string;
  messages: Array<{ role: MessageRole; content: string }>;
  product?: {
    title?: string;
    desc?: string;
  } | null;
  order?: {
    status?: string;
    item?: {
      title?: string;
      variant?: string;
      sku?: string;
      quantity?: number;
      price?: string;
    };
    facts?: string[];
  } | null;
}

export interface SuggestionFeedbackBody {
  generatedText: string;
  action: 'accepted' | 'rejected';
  reason?: SuggestionFeedbackReason | null;
  finalText?: string | null;
  context?: SuggestionTrainingContext | null;
}

export interface Conversation {
  buyerId: string;
  messages: Message[];
}

export interface TermsDoc {
  version: string;
  content: string;
}

export interface ByokKeyInfo {
  ok: boolean;
  provider: ByokProvider;
  keyPreview: string;
}

export interface CheckoutSession {
  url: string;
  sessionId?: string;
}

export interface PortalSession {
  url: string;
}
