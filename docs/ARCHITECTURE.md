# Volt Extension — Arquitetura

## Monorepo

```
ambientautilidades-userscripts/
├── shopee/                    # userscripts legados (mantidos, intocados na fase 1)
├── _shared/                   # helpers Tampermonkey legados
├── extension/                 # extensão Chrome MV3 (Volt)
├── backend-stub/              # backend mock local pra dev
├── site/                      # landing page pública (estático, dist em qualquer host)
└── docs/                      # contratos e especs (API.md, BRANDING.md, ARCHITECTURE.md)
```

## Extensão — MV3

**Stack:** Vite + @crxjs/vite-plugin + React 18 + TypeScript + Tailwind.

**Processos:**

| Contexto | O que roda | Por quê |
|---|---|---|
| **Service Worker** (`src/background/`) | Cliente HTTP do backend Volt, gerencia JWT, relay de chamadas do content script | Centraliza auth; content script nunca toca no token |
| **Popup** (`src/popup/`) | React SPA: Login, Signup, Dashboard, Settings, Credits | Primeira visão do usuário é aqui — Login/Signup |
| **Options** (`src/options/`) | Página cheia de configurações (loja, BYOK key, preferências) | UX melhor que popup pra forms longos |
| **Content Script** (`src/content/`) | Painel flutuante no Shopee Seller; DOM observers; injeção de resposta na textarea | Porta da lógica do userscript, mas desacoplada |

**Fluxo de auth:**
```
Popup → (login) → Service Worker → POST /auth/login → backend
    ← { token, user }
Service Worker → chrome.storage.local.set({ voltAuthToken, voltUser })
Popup → render Dashboard
Content Script → msg SW "getMe" → SW responde com cache → render painel
```

**Fluxo de chat:**
```
Content Script (usuário pediu resposta)
  → chrome.runtime.sendMessage({ type: 'chat:complete', payload })
    → Service Worker
      → POST /chat/completions (com Bearer token)
        → backend resolve (Volt credits ou BYOK)
      ← resposta
    ← resposta
  ← renderiza no painel
```

Content script NUNCA chama `api.openai.com` direto. Tudo via service worker → backend → provider. Isso:
- Centraliza créditos/billing
- Esconde BYOK key (fica no backend, não no cliente)
- Simplifica CSP

## Backend stub

**Stack:** Node 20 + Express + better-sqlite3 + bcrypt + jsonwebtoken + zod.

**Propósito:** implementar o contrato de `docs/API.md` pra desenvolvimento local. **Não é produção.** Usa SQLite arquivo, sem rate limit sério, sem encryption forte da BYOK key (AES-GCM simples com chave em env).

**Tabelas:**
- `users` (id, email, password_hash, store_name, credits, plan, byok_provider, byok_key_encrypted, terms_accepted_at, preferences_json, created_at)
- `messages` (id, user_id, buyer_id, role, content, created_at, was_edited, final_text, feedback_action)
- `ai_feedback_reviews` (id, user_id, source_message_id, raw_note, sanitized_note, generated_text, sanitized_generated_text, classification, status, context_json, reviewed_at, promoted_at, created_at)
- `ai_response_memories` (id, user_id, source_message_id, source_review_id, memory_text, intent, product_key, product_title, keywords_json, status, weight, last_matched_at, created_at, updated_at)
- `banners` (id, title, subtitle, cta_text, cta_url, variant, active, created_at) — seed com 1-2

**Providers suportados:** OpenAI e Anthropic. Cliente HTTP simples — recebe mensagens + config, chama provider, retorna texto.

**Modelo padrão:** `gpt-5-nano` (melhor custo-benefício pra SAC Shopee). Fonte do catálogo de planos e da tabela de custo por modelo: `backend-stub/src/lib/plans.ts`.

## Site público (`site/`)

Landing estática (HTML/CSS puro, sem build) pra:
- Distribuição fora da Chrome Web Store
- Página de planos (consome `GET /plans` ou cai pro hardcoded)
- Aceite legal (termos/privacidade) e funil de conversão

Deploy: qualquer host estático (Netlify, Cloudflare Pages, Vercel, S3+CloudFront). Para servir local em dev: `npx serve site` ou `python3 -m http.server --directory site 5173`.

## Storage (extensão)

- `chrome.storage.local`:
  - `voltAuthToken` — JWT
  - `voltUser` — cache do /me (invalidado periodicamente)
  - `voltApiBaseUrl` — override opcional (default: http://localhost:8787 em dev, prod URL em build release)
  - `voltDismissedBanners` — ids dispensados
  - `voltUIState` — estado UI do painel (posição, colapsado, etc)
- `IndexedDB` local — não usado na v1. Histórico é server-side.

## Fases

- **Fase 1** (atual): scaffold + auth + redesign + BYOK contra backend stub
- **Fase 2**: backend real Volt, créditos reais, billing
- **Fase 3**: learning avançado (embeddings, persona por buyer, sugestões proativas)

## Fora de escopo Fase 1

- Streaming de respostas (v1 retorna completa)
- Refresh tokens (token 30 dias, reloga)
- Multi-device sync ativo (funciona via backend, mas sem push)
- Light theme
- i18n (só pt-BR)
- Outros providers BYOK além de OpenAI/Anthropic
