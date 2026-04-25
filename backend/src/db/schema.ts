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
// Inferred row / insert types
// ---------------------------------------------------------------------------
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type Banner = typeof banners.$inferSelect;
export type Subscription = typeof subscriptions.$inferSelect;
export type NewSubscription = typeof subscriptions.$inferInsert;
export type PaymentEvent = typeof paymentEvents.$inferSelect;
export type RefreshToken = typeof refreshTokens.$inferSelect;
export type PasswordReset = typeof passwordResets.$inferSelect;
export type EmailLogRow = typeof emailLog.$inferSelect;
