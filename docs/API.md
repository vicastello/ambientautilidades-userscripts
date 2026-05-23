# Volt Extension — API Contract

Contrato entre a extensão Chrome e o backend Volt. O backend-stub local implementa essa mesma spec pra desenvolvimento.

## Base URL

- Dev (stub): `http://localhost:8787`
- Staging: _TBD_
- Prod: _TBD_

Extensão lê de `chrome.storage.local` a chave `voltApiBaseUrl` (default: `http://localhost:8787`).

## Auth

JWT Bearer via header `Authorization: Bearer <token>`. Token armazenado em `chrome.storage.local` sob a chave `voltAuthToken`. Refresh não implementado na v1 — token expira em 30 dias e usuário relogga.

### `POST /auth/signup`

```json
// request
{ "email": "user@example.com", "password": "min 8 chars", "storeName": "Minha Loja Shopee" }

// 201
{ "token": "jwt...", "user": { "id": "uuid", "email": "...", "storeName": "...", "credits": 50, "plan": "free" } }

// 409 — email já existe
{ "error": "email_already_exists" }

// 400 — validação
{ "error": "validation_error", "fields": { "email": "...", "password": "..." } }
```

Novos usuários ganham `credits: 50` de trial no plano Free (configurável via env `SIGNUP_FREE_CREDITS`).

### `POST /auth/login`

```json
// request
{ "email": "...", "password": "..." }

// 200
{ "token": "jwt...", "user": {...} }

// 401
{ "error": "invalid_credentials" }
```

### `GET /me`

Autenticado. Retorna usuário + config da loja.

```json
{
  "id": "uuid",
  "email": "...",
  "storeName": "Minha Loja Shopee",
  "credits": 42,
  "plan": "free" | "starter" | "pro" | "scale" | "enterprise",
  "preferences": {
    "defaultTone": "amigavel",
    "defaultLength": "medio",
    "fidelityLevel": 0.7,
    "provider": "volt" | "byok",
    "byokProvider": "openai" | "anthropic" | null,
    "byokModel": "gpt-5-nano" | null
  }
}
```

### `PATCH /me`

Atualiza `storeName` ou `preferences`. Body parcial.

### `PUT /me/byok-key`

```json
// request
{ "provider": "openai", "apiKey": "sk-..." }

// 200
{ "ok": true, "provider": "openai", "keyPreview": "sk-...XYZ" }
```

Chave guardada criptografada no backend (AES-GCM com chave do servidor). Nunca retorna a chave full — só os últimos 4 chars via `keyPreview`.

### `DELETE /me/byok-key`

Remove a chave BYOK.

## Chat

### `POST /chat/completions`

Endpoint principal. Relay pra OpenAI/Anthropic (se modo Volt) ou executa com a chave BYOK do usuário.

```json
// request
{
  "buyerId": "shopee_buyer_123",       // obrigatório — ancora histórico/learning
  "messages": [                         // mensagens do usuário pro modelo; backend injeta contexto
    { "role": "user", "content": "..." }
  ],
  "tone": "amigavel",
  "length": "medio",
  "fidelity": 0.7,
  "model": "gpt-5-nano",               // opcional; se omitido usa default (gpt-5-nano)
  "mediaAttachments": [                // opcional; até 2 anexos recentes do comprador
    {
      "id": "shopee-media-abc",
      "kind": "image",                 // "image" ou "video_thumbnail"
      "source": "shopee_chat",
      "url": "https://down-br.img.susercontent.com/file/...",
      "dataUrl": "data:image/jpeg;base64,...", // opcional, redimensionado no cliente
      "note": "Imagem enviada pelo comprador no chat da Shopee.",
      "capturedAt": "2026-05-23T18:00:00.000Z"
    }
  ],
  "suggestionContext": {               // opcional; usado em /chat/suggest para recuperar memórias contextuais
    "version": 1,
    "source": "shopee_seller_extension",
    "intent": "product_usage",
    "product": { "title": "Kit 3 Floreiras..." },
    "order": { "item": { "variant": "Marrom" } },
    "messages": [{ "role": "user", "content": "Vocês vendem só o pratinho?" }]
  }
}

// 200 — resposta completa (sem streaming na v1)
{
  "id": "msg_uuid",
  "content": "texto gerado",
  "model": "gpt-5-nano",
  "creditsUsed": 1,
  "creditsRemaining": 49,
  "usedByok": false
}

// 402 — sem créditos e sem BYOK
{ "error": "insufficient_credits" }

// 403 — modelo não disponível no plano atual (modo Volt)
{
  "error": "model_not_allowed_for_plan",
  "detail": "O modelo \"gpt-5-mini\" (tier mini) não está disponível no plano starter.",
  "plan": "starter",
  "allowedTiers": ["nano"]
}

// 400 — erro do provider
{ "error": "provider_error", "detail": "..." }
```

### Gating de modelos por plano (modo Volt)

| Plano | Tiers permitidos |
|---|---|
| Free, Starter | `nano` (gpt-5-nano) |
| Pro | `nano` + `mini` (gpt-5-mini) |
| Scale, Enterprise | `nano` + `mini` + `premium` (Haiku, Sonnet) |

No modo **BYOK** não há gating — o vendedor pode usar qualquer modelo suportado pelo provider da chave dele.

Backend:
1. Busca últimas 20 mensagens do buyer (histórico)
2. Busca últimos 5 "exemplos preferidos" (respostas editadas/aceitas pelo vendedor)
3. Monta system prompt com `storeName` + tom + comprimento + fidelidade
4. Chama provider (Volt credits ou BYOK)
5. Grava a resposta no histórico
6. Deduz créditos (se modo Volt)

### `GET /conversations/:buyerId`

Histórico de um buyer.

```json
{
  "buyerId": "shopee_buyer_123",
  "messages": [
    { "id": "uuid", "role": "user|assistant", "content": "...", "createdAt": "iso", "wasEdited": false, "finalText": null }
  ]
}
```

### `POST /conversations/:buyerId/feedback`

Registra ação do vendedor sobre uma resposta gerada.

```json
// request
{ "messageId": "uuid", "action": "accepted" | "edited" | "rejected", "finalText": "texto que foi efetivamente enviado (se editado)" }

// 200
{ "ok": true }
```

Respostas com `action: accepted|edited` viram "exemplos preferidos" usados como few-shot nas próximas gerações daquele buyer.

### `POST /conversations/:buyerId/suggestion-feedback`

Registra feedback sobre uma sugestão inline da extensão. Quando `reason` é
`custom_improvement`, o texto de `finalText` é tratado como orientação escrita
pelo vendedor no botão "Melhorar": continua salvo no histórico da loja e também
entra numa fila administrativa sanitizada para revisão.

```json
// request
{
  "generatedText": "resposta sugerida pela Volt",
  "action": "accepted" | "rejected",
  "reason": "accepted" | "ignored_order_context" | "asked_unnecessary_confirmation" | "custom_improvement",
  "finalText": "não peça para confirmar a cor quando a aba Pedido já mostra a variação",
  "context": {
    "version": 1,
    "source": "shopee_seller_extension",
    "messages": [{ "role": "user", "content": "..." }]
  }
}

// 200
{ "ok": true }
```

### `GET /admin/feedback-reviews`

Fila administrativa para revisar melhorias enviadas pelo botão "Melhorar".
Protegida por `X-Volt-Service-Token`; retorna somente campos sanitizados para
evitar vazamento acidental de dados sensíveis do comprador.

Query params opcionais: `status`, `classification`, `limit`.

```json
{
  "reviews": [
    {
      "id": "uuid",
      "userEmail": "loja@example.com",
      "storeName": "Loja",
      "sanitizedNote": "não peça confirmação de dado já visível",
      "sanitizedGeneratedText": "texto sugerido",
      "classification": "store_only" | "global_candidate" | "unclear",
      "status": "pending" | "store_only" | "promoted" | "rejected" | "implemented",
      "createdAt": "iso"
    }
  ]
}
```

### `PATCH /admin/feedback-reviews/:id`

Atualiza o status da revisão administrativa.

```json
// request
{ "status": "promoted", "adminNotes": "Virou regra global: não pedir dado visível no pedido." }

// 200
{ "review": { "id": "uuid", "status": "promoted", "reviewedAt": "iso", "promotedAt": "iso" } }
```

### `GET /admin/response-memories`

Lista memórias contextuais por loja. Essas memórias são criadas quando o
vendedor aceita uma sugestão feita com "Instrução opcional" ou envia uma
correção pelo botão "Melhorar". Protegida por `X-Volt-Service-Token`.

Query params opcionais: `status=active|disabled`, `userId`, `intent`, `limit`.

```json
{
  "memories": [
    {
      "id": "uuid",
      "userEmail": "loja@example.com",
      "memoryText": "Os pratinhos ficam embaixo do vaso, não dentro dele.",
      "intent": "product_usage",
      "productTitle": "Kit 3 Floreiras...",
      "keywordsJson": ["pratinho", "vaso", "marrom"],
      "status": "active",
      "weight": 2
    }
  ]
}
```

### `PATCH /admin/response-memories/:id`

Ativa ou desativa uma memória contextual.

```json
// request
{ "status": "disabled" }

// 200
{ "memory": { "id": "uuid", "status": "disabled", "updatedAt": "iso" } }
```

## Banner / Ads

### `GET /banner/current`

Banner promocional da Volt exibido no painel (rotaciona via backend).

```json
{
  "id": "banner_uuid",
  "title": "Volt Pro — 2.000 respostas/mês",
  "subtitle": "Upgrade por R$ 79/mês e dispare no atendimento Shopee.",
  "ctaText": "Ver planos",
  "ctaUrl": "https://voltbr.com/precos",
  "variant": "upgrade" | "announcement" | "tip",
  "dismissible": true,
  "imageUrl": null
}
```

Extensão cacheia por 1h e respeita `dismissible`: se usuário dispensar, guarda o id dispensado em `chrome.storage.local`.

## Plans

### `GET /plans`

Catálogo público de planos Volt. **Sem auth** — o site de marketing consome o mesmo endpoint.

```json
{
  "plans": [
    {
      "id": "free" | "starter" | "pro" | "scale" | "enterprise",
      "name": "Pro",
      "tagline": "...",
      "priceBRL": 79,
      "creditsPerMonth": 2000,
      "overagePerReplyBRL": 0.05,    // null em free/enterprise
      "defaultModel": "gpt-5-nano",
      "features": ["2.000 respostas/mês", "..."],
      "cta": "Assinar Pro",
      "highlight": true              // opcional
    }
  ]
}
```

Fonte da verdade: `backend-stub/src/lib/plans.ts`. Mudança de preço/catálogo **sempre** nesse arquivo — backend e extensão e site consomem de lá (ou via `GET /plans`).

### Modelo de créditos

- `1 crédito = 1 resposta no modelo base (gpt-5-nano)`.
- Modelos mais caros consomem múltiplos: mini = 2, Haiku = 5, Sonnet = 15 créditos.
- Respostas muito longas (> 800 tokens de output) cobram +1 crédito por múltiplo de 800.
- No modo **BYOK**, créditos não são consumidos — vendedor paga o provider direto.

## LGPD

### `GET /legal/terms`
### `POST /legal/accept`

```json
// request
{ "termsVersion": "v1" }
```

Aceite é obrigatório antes do primeiro uso. Campo `termsAcceptedAt` no `/me` indica status.
