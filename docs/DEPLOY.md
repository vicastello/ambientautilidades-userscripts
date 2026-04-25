# Volt — Deploy do backend

Backend de produção roda em **Vercel**, postgres em **Neon (Vercel Postgres)**, BR via region `gru1`.

## Stack de deploy

- **Hosting:** Vercel (Pro plan — preview deploys, edge BR, observability)
- **Banco:** Neon serverless (driver HTTP `@neondatabase/serverless` — sem connection pool issue em serverless)
- **Build:** TypeScript → Vercel function única (`api/index.ts` exporta o Express app inteiro)
- **Region:** `gru1` (São Paulo) — configurado em `backend/vercel.json`
- **Domínio:** `api.voltbr.com` (CNAME pra Vercel; cert TLS automático)
- **CI:** GitHub Actions só pra typecheck/build em PRs; deploy auto via Vercel ↔ GitHub integration

## Setup inicial (uma vez)

### 1. Vercel

1. https://vercel.com/signup — Continue with GitHub
2. Após logar, **Add New Project** → import `vicastello/ambientautilidades-userscripts`
3. **Root Directory:** `backend`
4. **Framework Preset:** Other (não detecta automaticamente — ok)
5. **Build Command:** já vem do `vercel.json` (`npm run build && npm run migrate`)
6. **Install Command:** `npm install`
7. Deploy primeira vez (vai falhar por falta de env vars — ok, configurar a seguir)

### 2. Neon Postgres

Em Vercel → Project → **Storage** → **Create Database** → Postgres (Neon).

- Plano: **Pro** ($20/mês) pra começar — pode escalar depois
- Region: **São Paulo (sa-east-1)** se Neon tiver, senão us-east-1 (Vercel rotea por gru1 ainda)
- Vercel injeta `DATABASE_URL` automático no projeto

### 3. Env vars (Vercel dashboard → Settings → Environment Variables)

Marcar pra Production + Preview:

```
NODE_ENV=production
LOG_LEVEL=info

# DATABASE_URL — auto-injetada pelo Neon integration

JWT_SECRET=<openssl rand -base64 32>
JWT_REFRESH_SECRET=<openssl rand -base64 32 — DIFERENTE>
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL_DAYS=90

BYOK_ENCRYPTION_KEY=<openssl rand -hex 32>

VOLT_OPENAI_KEY=sk-proj-... (conta Volt)
VOLT_ANTHROPIC_KEY=sk-ant-... (opcional)

SIGNUP_FREE_CREDITS=50

# Stripe (live mode em prod, test mode em preview)
STRIPE_SECRET_KEY=sk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRICE_STARTER=price_...
STRIPE_PRICE_PRO=price_...
STRIPE_PRICE_SCALE=price_...
STRIPE_LOOKUP_KEY_STARTER=volt_starter_monthly
STRIPE_LOOKUP_KEY_PRO=volt_pro_monthly
STRIPE_LOOKUP_KEY_SCALE=volt_scale_monthly

RESEND_API_KEY=re_...
RESEND_FROM=Volt <no-reply@voltbr.com>

APP_URL=https://voltbr.com
CORS_ORIGIN=chrome-extension://*,https://voltbr.com

# opcional
SENTRY_DSN=
```

Algumas vars (Stripe price IDs, Resend, etc.) são **diferentes em preview vs prod** — usar test keys em preview.

### 4. Custom domain (api.voltbr.com)

1. Vercel → Project → **Settings → Domains** → add `api.voltbr.com`
2. Vercel mostra um CNAME tipo `cname.vercel-dns.com`
3. No Hostinger DNS:
   - Type: **CNAME**
   - Name: `api`
   - Points to: `cname.vercel-dns.com` (o que Vercel der)
   - TTL: Auto
4. Vercel emite cert TLS automático

### 5. Stripe webhook endpoint

Atualizar URL do webhook no Stripe Dashboard pra:
```
https://api.voltbr.com/billing/webhook
```

Mantém os mesmos 6 events (`checkout.session.completed`, `customer.subscription.{created,updated,deleted}`, `invoice.{paid,payment_failed}`).

## Local dev

Continua igual:
```bash
brew services start postgresql@14
cd backend
cp .env.example .env  # preencher secrets
npm install
npm run db:generate    # após mudar schema
npm run migrate
npm run dev            # http://localhost:8788
```

O cliente (`src/db/client.ts`) detecta o driver automaticamente:
- `DATABASE_URL` contém `neon.tech` ou `pooler.supabase.com` OU env `VERCEL=1` → driver Neon HTTP
- Caso contrário → `pg.Pool` local

## Migrations

`npm run migrate` (drizzle-kit) roda **antes** do `next start` em prod via `vercel.json` build command. Pra rodar manualmente contra Neon:

```bash
DATABASE_URL=postgres://...neon.tech/... npm run migrate
```

## Health checks

- `GET /health` — liveness (não toca DB)
- `GET /ready` — readiness (faz `SELECT 1` via Drizzle)

Vercel não tem health check probe nativo (functions são stateless). Configure UptimeRobot / Better Stack pra pingar `/health` a cada minuto.

## Logs

- Estruturados JSON via pino
- Vercel captura stdout → ver em **Logs** do Project
- Em dev local: `LOG_LEVEL=debug` pra request bodies
- Erros sobem pro Sentry se `SENTRY_DSN` setado

## Custos esperados (USD)

| Item | Plan | $/mês |
|---|---|---|
| Vercel Pro | per-seat | 20 |
| Neon Postgres | Pro | 20 |
| Domínio voltbr.com (anual) | — | ~1 |
| Stripe | per-tx (~3.99% + R$0,39) | variável |
| Resend | 3k emails free → $20/mês | 0–20 |
| **Mínimo fixo** | | **~$41/mês** |

A 1.000 sellers ativos: ~$45–50 (overage de invocações + compute time minor).

## Cron mensal (futuro)

Pra reset de créditos no aniversário de cada subscription, adicionar em `vercel.json`:

```json
"crons": [
  { "path": "/internal/cron/reset-credits", "schedule": "0 3 * * *" }
]
```

Endpoint precisa autenticação por header `x-vercel-cron`. Não implementado v1.

## Troubleshooting

- **Function timeout** (60s default Pro): Stripe webhook deve responder <5s. Se ultrapassar, mover trabalho pra fila (Vercel Queues beta) ou Inngest.
- **Cold start lento (~500-800ms primeira req)**: ativar **Fluid Compute** em Project → Settings → Functions (~50ms cold). Custo idêntico.
- **CORS bloqueia extensão Chrome**: confirmar `CORS_ORIGIN` inclui `chrome-extension://<seu-extension-id>` em prod (id muda entre dev unpacked e Web Store publicado).
- **Stripe webhook 400 "signature"**: confirmar `STRIPE_WEBHOOK_SECRET` corresponde ao endpoint do Stripe Dashboard (cada endpoint tem secret diferente).
- **Neon `connection limit exceeded`**: o driver HTTP não tem pool — se aparecer erro, geralmente é Drizzle usando `pg.Pool` por engano. Verificar `src/db/client.ts` e `process.env.VERCEL=1` ou URL contém `neon.tech`.
- **Migrations não rodaram**: `vercel.json` build command já tem `npm run migrate`. Se falhou, ver Build Logs no Vercel — geralmente é `DATABASE_URL` ausente no build env (precisa marcar a env var pra "Production, Preview, Development").

## Fora do escopo desta versão

- Multi-region (gru1 + iad1) — adicionar quando passar de 5k sellers
- Vercel Queues / Inngest — só quando criarmos jobs longos
- Cron de reconciliação — quando billing virar live
- Backup pg_dump → S3 — Neon Pro já tem PITR (point-in-time recovery 7 dias)

## Deprecated

- `backend/Dockerfile` e `backend/render.yaml` ficam no repo só como referência. Não são usados em prod.
