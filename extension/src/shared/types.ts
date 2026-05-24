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
  /**
   * Stable client-side id for a single suggestion generation context.
   * Used by /chat/suggest to avoid charging twice when Shopee remounts the chat
   * or the service worker retries the same request.
   */
  clientRequestId?: string;
  idempotencyKey?: string;
  messages: Array<{ role: MessageRole; content: string }>;
  tone?: Tone;
  length?: Length;
  fidelity?: number;
  model?: string;
  mediaAttachments?: ChatMediaAttachment[];
  suggestionContext?: SuggestionTrainingContext | null;
}

export interface ChatMediaAttachment {
  id: string;
  kind: 'image' | 'video_thumbnail';
  source: 'shopee_chat';
  url?: string;
  dataUrl?: string;
  mimeType?: 'image/jpeg' | 'image/png' | 'image/webp';
  width?: number;
  height?: number;
  byteLength?: number;
  note?: string;
  capturedAt: string;
}

export interface ChatResponse {
  id: string;
  content: string;
  model: string;
  creditsUsed: number;
  creditsRemaining: number;
  usedByok: boolean;
  idempotentReplay?: boolean;
  latencyMs?: number;
  analysisPlan?: SuggestionAnalysisPlan;
  quality?: SuggestionQualityDebug;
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
  contextSnapshot?: SuggestionContextSnapshot;
}

export interface SuggestionContextSnapshot {
  id: string;
  createdAt: string;
  messageCount: number;
  buyerMessageCount: number;
  sellerMessageCount: number;
  lastMessageRole?: MessageRole;
  lastBuyerMessage?: {
    index: number;
    text: string;
    fingerprint?: string;
    kind?: string;
    hasImages?: boolean;
    productTitle?: string;
  } | null;
  currentBuyerTurn?: {
    text: string;
    messageCount: number;
    lastIndex?: number;
  };
  subject?: {
    source: 'recent_chat_product' | 'active_product' | 'order_sidebar' | 'none';
    title?: string;
    confidence: number;
  };
  sources?: {
    activeProductTitle?: string;
    recentSubjectTitle?: string;
    orderItemTitle?: string;
    orderStatus?: string;
    orderId?: string;
  };
  warnings?: string[];
  quality?: {
    status: 'ready' | 'waiting' | 'unsafe';
    score: number;
    blockers: string[];
    warnings: string[];
    summary: string;
  };
}

export interface SuggestionAnalysisPlan {
  action:
    | 'greeting'
    | 'thanks_close'
    | 'acknowledgement_close'
    | 'delivered_positive_close'
    | 'order_preference'
    | 'payment_followup'
    | 'product_question'
    | 'product_card_only'
    | 'product_usage'
    | 'binary_product_feature_question'
    | 'complaint_store_solution'
    | 'logistics_support'
    | 'return_or_broken_transport'
    | 'needs_clarification';
  last_buyer_meaning: string;
  facts_to_use: string[];
  forbidden_topics: string[];
  safe_next_step: string;
  confidence?: number;
}

export interface SuggestionQualityIssue {
  code: string;
  message: string;
  severity: 'warn' | 'error';
  stanceKey?: string;
}

export interface SuggestionQualityDebug {
  ok: boolean;
  issues: SuggestionQualityIssue[];
  repaired: boolean;
  deterministicFallback: boolean;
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
