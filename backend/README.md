# Volt — Production Backend

Production backend for the Volt Chrome extension. Implements the API contract in
[`docs/API.md`](../docs/API.md) with hardened auth (refresh tokens), Stripe
billing, transactional email via Resend, and Postgres persistence (Drizzle ORM).

## Stack

- Node 20 LTS + TypeScript 5
- Express 4 + helmet + express-rate-limit
- Postgres 16 + Drizzle ORM 0.36 (`pg` driver)
- jsonwebtoken (access 15m + refresh 90d, rotated on use)
- Stripe SDK 17 (subscriptions, customer portal, webhooks)
- Resend 4 (transactional email)
- Pino structured logs (with redaction)
- Docker multi-stage + Render Blueprint

## Quickstart (local dev)

```bash
# 1. Postgres in Docker
docker run -d --name volt-pg \
  -e POSTGRES_PASSWORD=devpass \
  -e POSTGRES_DB=volt \
  -p 5432:5432 \
  postgres:16

# 2. Install deps + configure env
cd backend
cp .env.example .env
# Edit .env — at minimum set DATABASE_URL, JWT_SECRET, JWT_REFRESH_SECRET, BYOK_ENCRYPTION_KEY
# JWT secrets: openssl rand -base64 32 (run twice, distinct values)
# BYOK encryption key: openssl rand -hex 32 (must be 64 hex chars)

# 3. Generate + apply migrations
npm install
npm run db:generate
npm run migrate

# 4. Run dev server (tsx watch)
npm run dev
```

The API listens on `http://localhost:8787` by default. Health check:
`curl http://localhost:8787/health`.

### Useful one-liners

```bash
# Type-check without emitting
npm run typecheck

# Build to dist/
npm run build

# Drizzle Studio — GUI for the DB
npm run db:studio
```

## Environment variables

See [`.env.example`](./.env.example) for the full list.

| Var | Required in prod | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `JWT_SECRET` / `JWT_REFRESH_SECRET` | yes | Distinct values, ≥16 chars, base64 recommended |
| `BYOK_ENCRYPTION_KEY` | yes | 64 hex chars (32 bytes); used for AES-256-GCM |
| `VOLT_OPENAI_KEY` | yes | Backing OpenAI key for Volt-managed chat |
| `VOLT_OPENAI_MODEL` | no | Optional model override for Volt-managed OpenAI chat. Defaults to `gpt-5.4-mini`; can point to a validated `ft:gpt-4.1-nano...` model |
| `STRIPE_SECRET_KEY` | yes | `sk_live_...` |
| `STRIPE_WEBHOOK_SECRET` | yes | `whsec_...` from the Stripe webhook endpoint |
| `STRIPE_PRICE_STARTER` / `_PRO` / `_SCALE` | recommended | Resolved via lookup keys if missing |
| `RESEND_API_KEY` | yes | Empty in dev = log-only |
| `ADMIN_FEEDBACK_EMAILS` | no | Comma-separated admin recipients for global-candidate suggestions from the extension's "Melhorar" flow |
| `APP_URL` | yes | Used for email links and Stripe redirect URLs |
| `CORS_ORIGIN` | yes | Comma-separated; supports `chrome-extension://*` glob |
| `SKIP_MIGRATE` | no | Set to `true` for emergency rollback (skips `migrate` in `start`) |

## Migrations

- Schema source of truth: [`src/db/schema.ts`](./src/db/schema.ts)
- Generate SQL after schema changes: `npm run db:generate`
- Apply migrations: `npm run migrate`
- The production `start` script auto-runs migrations on boot. Override with
  `SKIP_MIGRATE=true` for emergency rollbacks.

## Stripe webhooks (local testing)

Use the Stripe CLI to forward events to your local server:

```bash
stripe login
stripe listen --forward-to localhost:8787/billing/webhook
# Copy the printed `whsec_...` into STRIPE_WEBHOOK_SECRET in .env

# In another terminal, trigger an event:
stripe trigger checkout.session.completed
stripe trigger invoice.paid
stripe trigger customer.subscription.deleted
```

Webhook idempotency is enforced via `payment_events.stripe_event_id` — repeated
deliveries return 200 without re-processing.

## Deploy (Render Blueprint)

1. Push the repo to GitHub.
2. Render Dashboard → New → Blueprint → point at this repo's
   `backend/render.yaml`.
3. Render provisions:
   - `volt-db` (Postgres Starter, $7/mo)
   - `volt-api` (Web Service Starter, $7/mo, Docker)
4. Fill in the secrets prompted by Render (`sync: false` env vars).
5. Set the GitHub secret `RENDER_DEPLOY_HOOK_BACKEND` (Render → Settings →
   Deploy Hook) so CI can trigger deploys on pushes to `main`.

CI workflow: `.github/workflows/backend.yml`.

## Architecture notes

- **Auth tokens.** Access JWTs (15 min) carry `sub` + `email`. Refresh tokens
  (90 days) carry only `sub` + a unique `jti`; the SHA-256 of the `jti` is
  stored in `refresh_tokens` for rotation/revocation. Every refresh rotates the
  pair and revokes the previous row.
- **BYOK keys.** Stored AES-256-GCM encrypted (`byok_key_encrypted` +
  `byok_key_iv`); never returned to the client — only `keyPreview` (last 4
  chars).
- **Plans + model gating.** `src/lib/plans.ts` is the single source of truth
  (ported 1:1 from `backend-stub`). The chat route enforces tier gating only
  in Volt mode; BYOK bypasses gating.
- **Stripe sync.** `src/lib/stripe/sync.ts` upserts the `subscriptions` row
  and updates `users.plan`. Credits reset only on `created` and on every
  `invoice.paid` (renewal).
- **Cancel policy.** When `customer.subscription.deleted` fires we drop the
  user back to `free` but **keep remaining credits** — they paid for the cycle.
  Flip to a hard reset by changing `applySubscriptionDeleted`.
- **Email idempotency.** `email_log` records every send; the same
  template+recipient is suppressed within a 24h window unless `skipDedupe` is
  set (used for password resets).
- **AI improvement review.** Custom notes submitted through the extension's
  "Melhorar" action are stored in `ai_feedback_reviews`, sanitized for admin
  review, classified as store-only/global/unclear, and exposed through
  `/admin/feedback-reviews` with `X-Volt-Service-Token`.
- **Contextual response memories.** Accepted suggestions with an optional
  seller instruction and custom "Melhorar" notes create per-store memories in
  `ai_response_memories`. `/chat/suggest` retrieves only memories matching the
  current intent/product/keywords, avoiding cross-contamination between
  unrelated buyer questions.
- **Logging.** Pino with redact paths covering `Authorization`, BYOK fields,
  Stripe / JWT / Resend keys. Request log spam from `/health` and `/ready` is
  silenced.

## Health & readiness

- `GET /health` — liveness; never touches the DB.
- `GET /ready` — readiness; runs `SELECT 1` against Postgres.

## Out of scope (next iteration)

- Admin endpoints (impersonation, manual credit grants, user search)
- Monthly cron to detect drift from Stripe (reconcile job)
- BullMQ/Redis worker queue for heavier tasks (currently fire-and-forget for
  emails on the request path is fine)
- Sentry wiring (the env var exists; just hook it up in `src/lib/logger.ts`)
- pg_dump → S3 weekly backup
- Light theme / i18n / streaming responses (extension-side concerns)
