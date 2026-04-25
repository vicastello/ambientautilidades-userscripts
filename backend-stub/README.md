# Volt Backend Stub

Development-only backend implementing the Volt Chrome extension API contract
(see `../docs/API.md`). Uses Node 20 + Express + SQLite. **Not for production.**

## Install

```bash
cd backend-stub
npm install
```

## Environment

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Required values:

- `JWT_SECRET` — any long random string for the dev machine
- `BYOK_ENCRYPTION_KEY` — 64 hex chars (32 bytes). Generate with:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- `VOLT_OPENAI_KEY` — optional. Needed to exercise Volt-managed (non-BYOK) chat
  calls end-to-end. Without it, `POST /chat/completions` in Volt mode returns
  `503 provider_unavailable`.
- `VOLT_ANTHROPIC_KEY` — reserved for future Volt-side routing; not used by the
  current flow (Volt mode defaults to OpenAI).

## Seed

Creates one active upgrade banner:

```bash
npm run seed
```

## Run

```bash
npm run dev        # tsx watch
# or
npm run build && npm start
```

Health check:

```bash
curl http://localhost:8787/health
```

## Endpoint smoke tests (curl)

```bash
# signup
curl -s -X POST http://localhost:8787/auth/signup \
  -H 'content-type: application/json' \
  -d '{"email":"seller@example.com","password":"hunter22!","storeName":"Loja Teste"}'

# login
TOKEN=$(curl -s -X POST http://localhost:8787/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"seller@example.com","password":"hunter22!"}' \
  | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d).token))")

# me
curl -s http://localhost:8787/me -H "Authorization: Bearer $TOKEN"

# patch preferences
curl -s -X PATCH http://localhost:8787/me \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"preferences":{"defaultTone":"formal","fidelityLevel":0.5}}'

# register BYOK key
curl -s -X PUT http://localhost:8787/me/byok-key \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"provider":"openai","apiKey":"sk-dev-xxxxxxxxxxxx1234"}'

# delete BYOK
curl -s -X DELETE http://localhost:8787/me/byok-key -H "Authorization: Bearer $TOKEN"

# chat completion (requires VOLT_OPENAI_KEY in .env or BYOK set + provider=byok)
curl -s -X POST http://localhost:8787/chat/completions \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{
    "buyerId":"shopee_buyer_123",
    "messages":[{"role":"user","content":"O produto já saiu para entrega?"}],
    "tone":"amigavel",
    "length":"medio",
    "fidelity":0.7
  }'

# conversation history
curl -s "http://localhost:8787/conversations/shopee_buyer_123?limit=50" \
  -H "Authorization: Bearer $TOKEN"

# feedback on a generated message
curl -s -X POST http://localhost:8787/conversations/shopee_buyer_123/feedback \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"messageId":"<msg uuid>","action":"edited","finalText":"resposta final enviada"}'

# banner
curl -s http://localhost:8787/banner/current

# legal
curl -s http://localhost:8787/legal/terms
curl -s -X POST http://localhost:8787/legal/accept \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"termsVersion":"v1"}'
```

## Data

SQLite file at `./volt.db` (path overridable via `DATABASE_PATH`). Safe to
delete to reset state; `CREATE TABLE IF NOT EXISTS` will rebuild on next boot.

## Security notes (dev only)

- BYOK API keys are encrypted at rest with AES-256-GCM using
  `BYOK_ENCRYPTION_KEY`. Only the last-4-char `keyPreview` is returned via API.
- No rate limiting, no prod hardening. Do not expose this server to the public
  internet.
- Error responses never leak stack traces; internal errors collapse to a
  generic `internal_error` JSON body.
