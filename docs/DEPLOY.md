# Volt — Deploy do backend de produção

Guia operacional pra subir `backend/` em produção. Não cobre o `backend-stub/` (esse roda só local).

## Stack

- **Runtime:** Node 20 LTS
- **Hosting:** [Render](https://render.com) — Web Service + Postgres managed
- **Build:** Docker (multi-stage) — `backend/Dockerfile`
- **Provisioning declarativo:** `backend/render.yaml` (one-click deploy + persistência das envs)
- **Domínio:** `api.voltbr.com` (DNS via Cloudflare ou Registro.br)
- **Banco:** Postgres 16
- **CI:** GitHub Actions — typecheck + build em PR; deploy auto no push em `main`

## Setup inicial (uma vez)

### 1. Provisionar Render

1. Crie conta em [render.com](https://render.com), conecte ao GitHub.
2. New → Blueprint → aponte pra `backend/render.yaml`.
3. Render cria automaticamente:
   - **Postgres** (`volt-db`, plan Starter — ~$7/mês, 1 GB)
   - **Web Service** (`volt-api`, plan Starter — ~$7/mês, 0.5 CPU / 512 MB) com `DATABASE_URL` injetada
4. Em **Environment** do Web Service, adicione manualmente:
   - `JWT_SECRET` — `openssl rand -base64 32`
   - `JWT_REFRESH_SECRET` — `openssl rand -base64 32` (diferente do anterior)
   - `BYOK_ENCRYPTION_KEY` — `openssl rand -hex 32`
   - `VOLT_OPENAI_KEY` — chave da conta OpenAI da Volt
   - `VOLT_ANTHROPIC_KEY` — chave da conta Anthropic da Volt (opcional)
   - `STRIPE_SECRET_KEY` — `sk_live_...` (Stripe)
   - `STRIPE_WEBHOOK_SECRET` — `whsec_...` (configurado depois, ver `BILLING.md`)
   - `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_SCALE` — IDs de price do Stripe (`price_...`)
   - `RESEND_API_KEY` — `re_...`
   - `RESEND_FROM` — `Volt <no-reply@voltbr.com>` (após verificar domínio)
   - `APP_URL` — `https://voltbr.com` (pra links em emails)
   - `CORS_ORIGIN` — `chrome-extension://<extension-id>,https://voltbr.com`
   - `SENTRY_DSN` — opcional, ativa quando preencher
   - `LOG_LEVEL` — `info` em prod, `debug` em staging

### 2. Custom domain

1. Em Render → Web Service `volt-api` → **Settings → Custom Domains** → adicione `api.voltbr.com`.
2. Render dá um CNAME (`xxxx.onrender.com`).
3. No DNS do `voltbr.com`:
   - Tipo: CNAME
   - Nome: `api`
   - Valor: o CNAME do Render
   - Proxy: **off** se for Cloudflare (Render gerencia o cert TLS)
4. Render emite cert TLS automático (Let's Encrypt). Aguarda 5-10 min.

### 3. CI/CD

`.github/workflows/backend.yml` (já incluído no repo) faz:
- `pull_request`: typecheck + build (sem deploy)
- `push` em `main` que toca `backend/**`: build → deploy via Render Deploy Hook

Configure os secrets no GitHub:
- `RENDER_DEPLOY_HOOK_BACKEND` — copie de Render → Settings → Deploy Hook

### 4. Migrations

Migrations rodam **automaticamente** no boot do Web Service via `npm run start` que chama `npm run migrate` antes (ver `package.json`).

Pra rodar manual em dev:
```bash
cd backend
npm run db:generate    # gera SQL a partir do schema.ts
npm run db:migrate     # aplica no DATABASE_URL local
npm run db:studio      # GUI Drizzle pra inspecionar
```

## Local dev contra Postgres real

Opção A — Postgres local via Docker:
```bash
docker run -d --name volt-pg \
  -e POSTGRES_PASSWORD=devpass \
  -e POSTGRES_DB=volt \
  -p 5432:5432 \
  postgres:16
```
Em `backend/.env`:
```
DATABASE_URL=postgres://postgres:devpass@localhost:5432/volt
```

Opção B — continuar usando `backend-stub/` (SQLite). Mais rápido pra iterar UI da extensão; sem billing/refresh.

## Health checks

- `GET /health` — liveness, retorna `{ ok: true, version, uptime }`
- `GET /ready` — readiness, valida conexão DB; retorna 503 se DB offline

Render usa `/health` por padrão (configurado em `render.yaml`).

## Logs

- Estruturados em JSON (pino)
- Render captura stdout → ver em **Logs** do Web Service
- `LOG_LEVEL=debug` em staging pra ver request bodies (sem secrets)
- Erros não esperados sobem pra Sentry se `SENTRY_DSN` setado

## Backup

Render Postgres tem backup diário automático (Starter plan = 7 dias retidos). Pra extra:
- Cron weekly que faz `pg_dump` → S3 (não no escopo da Fase 2.1)

## Custos esperados (USD)

| Item | Plan | $/mês |
|---|---|---|
| Render Web Service Starter | 0.5 CPU, 512MB | 7 |
| Render Postgres Starter | 1 GB | 7 |
| Stripe | per transaction (~3.99% + R$0.39) | variável |
| Resend | free até 3k emails/mês, depois $20/mês | 0–20 |
| Domínio | voltbr.com (anual) | ~1/mês |
| **Mínimo fixo** | | **~$15/mês** |

Escalar = subir plan do Render quando passar de ~50 reqs/sec.

## Fora do escopo da Fase 2.1

- Multi-region
- CDN próprio (Render já tem edge)
- Horizontal scaling com worker queue (BullMQ + Redis) — promove pra Fase 3 se chat virar gargalo
- Métricas customizadas (Prometheus / Grafana) — usa Render metrics built-in por enquanto

## Troubleshooting

- **Deploy falha em "migrate":** ver logs, geralmente `DATABASE_URL` errada ou schema com erro. Reverter via Render → Deploys → "Rollback to previous".
- **CORS bloqueia extensão:** confira `CORS_ORIGIN` inclui `chrome-extension://<seu-extension-id>`. Esse ID muda entre dev unpacked e Web Store publicado.
- **Stripe webhook 400:** confirme `STRIPE_WEBHOOK_SECRET` corresponde ao endpoint criado no Stripe Dashboard.
- **Email não chega:** Resend só envia de domínios verificados. Sem domínio = email só pra `vihcastello@gmail.com` (a conta dona). Verifique `voltbr.com` em Resend → Domains.
