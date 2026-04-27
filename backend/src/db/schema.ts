import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ---------------------------------------------------------------------------
// users
// ---------------------------------------------------------------------------
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    storeName: text('store_name').notNull(),
    credits: integer('credits').notNull().default(0),
    plan: text('plan').notNull().default('free'),
    stripeCustomerId: text('stripe_customer_id'),
    byokProvider: text('byok_provider'),
    byokKeyEncrypted: text('byok_key_encrypted'),
    byokKeyIv: text('byok_key_iv'),
    byokKeyPreview: text('byok_key_preview'),
    termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true, mode: 'date' }),
    termsVersion: text('terms_version'),
    preferences: jsonb('preferences').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    emailUnique: uniqueIndex('users_email_unique').on(t.email),
    stripeCustomerUnique: uniqueIndex('users_stripe_customer_unique').on(t.stripeCustomerId),
  }),
);

// ---------------------------------------------------------------------------
// messages — chat history per buyer
// ---------------------------------------------------------------------------
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    buyerId: text('buyer_id').notNull(),
    role: text('role').notNull(), // 'user' | 'assistant' | 'system'
    content: text('content').notNull(),
    model: text('model'),
    wasEdited: boolean('was_edited').notNull().default(false),
    finalText: text('final_text'),
    feedbackAction: text('feedback_action'), // 'accepted' | 'edited' | 'rejected'
    metadataJson: jsonb('metadata_json'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userBuyerCreatedIdx: index('messages_user_buyer_created_idx').on(
      t.userId,
      t.buyerId,
      t.createdAt,
    ),
    feedbackIdx: index('messages_feedback_idx').on(t.userId, t.buyerId, t.feedbackAction),
  }),
);

// ---------------------------------------------------------------------------
// ai_feedback_reviews — admin triage queue for suggestion improvements
// ---------------------------------------------------------------------------
export const aiFeedbackReviews = pgTable(
  'ai_feedback_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    sourceMessageId: uuid('source_message_id').references(() => messages.id, {
      onDelete: 'set null',
    }),
    source: text('source').notNull().default('extension_improvement_pill'),
    rawNote: text('raw_note').notNull(),
    sanitizedNote: text('sanitized_note').notNull(),
    generatedText: text('generated_text').notNull(),
    sanitizedGeneratedText: text('sanitized_generated_text').notNull(),
    reason: text('reason'),
    classification: text('classification').notNull(), // store_only | global_candidate | unclear
    status: text('status').notNull().default('pending'), // pending | store_only | promoted | rejected | implemented
    contextJson: jsonb('context_json'),
    adminNotes: text('admin_notes'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true, mode: 'date' }),
    promotedAt: timestamp('promoted_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    statusCreatedIdx: index('ai_feedback_reviews_status_created_idx').on(t.status, t.createdAt),
    classificationIdx: index('ai_feedback_reviews_classification_idx').on(t.classification),
    userCreatedIdx: index('ai_feedback_reviews_user_created_idx').on(t.userId, t.createdAt),
  }),
);

// ---------------------------------------------------------------------------
// ai_response_memories — per-store contextual rules learned from feedback
// ---------------------------------------------------------------------------
export const aiResponseMemories = pgTable(
  'ai_response_memories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sourceMessageId: uuid('source_message_id').references(() => messages.id, {
      onDelete: 'set null',
    }),
    sourceReviewId: uuid('source_review_id').references(() => aiFeedbackReviews.id, {
      onDelete: 'set null',
    }),
    source: text('source').notNull(), // custom_improvement | accepted_custom_instruction
    memoryHash: text('memory_hash').notNull(),
    memoryText: text('memory_text').notNull(),
    intent: text('intent'),
    productKey: text('product_key'),
    productTitle: text('product_title'),
    keywordsJson: jsonb('keywords_json').notNull().default(sql`'[]'::jsonb`),
    contextJson: jsonb('context_json'),
    status: text('status').notNull().default('active'), // active | disabled
    weight: integer('weight').notNull().default(1),
    lastMatchedAt: timestamp('last_matched_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userHashUnique: uniqueIndex('ai_response_memories_user_hash_unique').on(
      t.userId,
      t.memoryHash,
    ),
    userStatusUpdatedIdx: index('ai_response_memories_user_status_updated_idx').on(
      t.userId,
      t.status,
      t.updatedAt,
    ),
    userIntentStatusIdx: index('ai_response_memories_user_intent_status_idx').on(
      t.userId,
      t.intent,
      t.status,
    ),
    userProductStatusIdx: index('ai_response_memories_user_product_status_idx').on(
      t.userId,
      t.productKey,
      t.status,
    ),
  }),
);

// ---------------------------------------------------------------------------
// banners
// ---------------------------------------------------------------------------
export const banners = pgTable('banners', {
  id: uuid('id').primaryKey().defaultRandom(),
  title: text('title').notNull(),
  subtitle: text('subtitle'),
  ctaText: text('cta_text'),
  ctaUrl: text('cta_url'),
  variant: text('variant').notNull().default('announcement'),
  dismissible: boolean('dismissible').notNull().default(true),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
    .notNull()
    .defaultNow(),
});

// ---------------------------------------------------------------------------
// subscriptions — one row per Stripe subscription, unique per user
// ---------------------------------------------------------------------------
export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    stripeSubscriptionId: text('stripe_subscription_id').notNull(),
    stripePriceId: text('stripe_price_id').notNull(),
    plan: text('plan').notNull(),
    status: text('status').notNull(), // active | past_due | canceled | trialing | incomplete | unpaid
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true, mode: 'date' }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true, mode: 'date' }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    userUnique: uniqueIndex('subscriptions_user_unique').on(t.userId),
    stripeSubUnique: uniqueIndex('subscriptions_stripe_sub_unique').on(t.stripeSubscriptionId),
  }),
);

// ---------------------------------------------------------------------------
// payment_events — Stripe webhook idempotency
// ---------------------------------------------------------------------------
export const paymentEvents = pgTable(
  'payment_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    stripeEventId: text('stripe_event_id').notNull(),
    eventType: text('event_type').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    payloadJson: jsonb('payload_json').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    eventUnique: uniqueIndex('payment_events_stripe_event_unique').on(t.stripeEventId),
  }),
);

// ---------------------------------------------------------------------------
// refresh_tokens — rotation + revocation tracking
// ---------------------------------------------------------------------------
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    userAgent: text('user_agent'),
    ip: text('ip'),
  },
  (t) => ({
    tokenHashUnique: uniqueIndex('refresh_tokens_token_hash_unique').on(t.tokenHash),
    userIdx: index('refresh_tokens_user_idx').on(t.userId),
  }),
);

// ---------------------------------------------------------------------------
// password_resets — one-time tokens
// ---------------------------------------------------------------------------
export const passwordResets = pgTable(
  'password_resets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    tokenHashUnique: uniqueIndex('password_resets_token_hash_unique').on(t.tokenHash),
    userIdx: index('password_resets_user_idx').on(t.userId),
  }),
);

// ---------------------------------------------------------------------------
// email_log — idempotency + audit
// ---------------------------------------------------------------------------
export const emailLog = pgTable(
  'email_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    template: text('template').notNull(),
    toEmail: text('to_email').notNull(),
    toEmailHash: text('to_email_hash').notNull(),
    subject: text('subject').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    error: text('error'),
  },
  (t) => ({
    templateRecipientIdx: index('email_log_template_recipient_idx').on(
      t.template,
      t.toEmailHash,
      t.sentAt,
    ),
  }),
);

// ---------------------------------------------------------------------------
// oauth_clients — apps registrados no IDP Volt (extension, app.voltbr.com, etc)
// ---------------------------------------------------------------------------
export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** ID público do client (ex: 'volt-extension', 'app-voltbr-com'). */
    clientId: text('client_id').notNull(),
    name: text('name').notNull(),
    /** PKCE-only clients (extension/SPA) não têm secret. Confidential clients têm. */
    clientSecretHash: text('client_secret_hash'),
    /** Lista de redirect URIs permitidos (exact match, exceto se contém wildcard). */
    redirectUris: jsonb('redirect_uris').notNull().default(sql`'[]'::jsonb`),
    /** Scopes permitidos pra esse client. */
    allowedScopes: jsonb('allowed_scopes').notNull().default(sql`'["openid","profile","email"]'::jsonb`),
    /** Trusted = pula a tela de consentimento (pra apps de 1ª parte da Volt). */
    trusted: boolean('trusted').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    clientIdUnique: uniqueIndex('oauth_clients_client_id_unique').on(t.clientId),
  }),
);

// ---------------------------------------------------------------------------
// oauth_codes — authorization codes one-time (PKCE S256)
// ---------------------------------------------------------------------------
export const oauthCodes = pgTable(
  'oauth_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Hash do code (SHA-256 hex). Code real só viaja no redirect, nunca persistido. */
    codeHash: text('code_hash').notNull(),
    clientId: text('client_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    scope: text('scope').notNull(),
    /** PKCE: hash do code_verifier que o client enviará no /token. S256 base64url. */
    codeChallenge: text('code_challenge').notNull(),
    codeChallengeMethod: text('code_challenge_method').notNull().default('S256'),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    /** Marca quando trocado — single-use, segunda tentativa = revoga sessão (reuse detection). */
    usedAt: timestamp('used_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => ({
    codeHashUnique: uniqueIndex('oauth_codes_code_hash_unique').on(t.codeHash),
    expiresIdx: index('oauth_codes_expires_idx').on(t.expiresAt),
  }),
);

// ---------------------------------------------------------------------------
// Inferred row / insert types
// ---------------------------------------------------------------------------
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type AiFeedbackReview = typeof aiFeedbackReviews.$inferSelect;
export type NewAiFeedbackReview = typeof aiFeedbackReviews.$inferInsert;
export type AiResponseMemory = typeof aiResponseMemories.$inferSelect;
export type NewAiResponseMemory = typeof aiResponseMemories.$inferInsert;
export type Banner = typeof banners.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
export type NewSubscription = typeof subscriptions.$inferInsert;
export type PaymentEvent = typeof paymentEvents.$inferSelect;
export type RefreshToken = typeof refreshTokens.$inferSelect;
export type PasswordReset = typeof passwordResets.$inferSelect;
export type EmailLogRow = typeof emailLog.$inferSelect;
export type OauthClient = typeof oauthClients.$inferSelect;
export type NewOauthClient = typeof oauthClients.$inferInsert;
export type OauthCode = typeof oauthCodes.$inferSelect;
export type NewOauthCode = typeof oauthCodes.$inferInsert;
