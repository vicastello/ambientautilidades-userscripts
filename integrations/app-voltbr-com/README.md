# Integração `app.voltbr.com` com IDP Volt

Tudo que você precisa pra plugar o `app.voltbr.com` no IDP central
(`api.voltbr.com/oauth/*`) — leitura de 5 minutos, deploy em 1 dia.

## Arquivos neste bundle

| Arquivo | O que é | Onde colar |
|---|---|---|
| [`volt-idp-client.ts`](./volt-idp-client.ts) | Lib TypeScript pronta (zero deps) | `lib/volt-idp-client.ts` |
| [`example-route-handler.ts`](./example-route-handler.ts) | Exemplos de uso (login + migration + middleware) | só referência, não copiar como está |

## Setup (primeira vez)

### 1. Adicione a env var no app.voltbr.com (Vercel/onde-quer-que)

```
VOLT_IDP_SERVICE_TOKEN=mtCb6o7z+BoiYwKYayhbHQfUMraGgMzinpdltx5LYquubNqL4tQ1JHlQEgOHEEz0
```

> Esse é o **mesmo token** que está no `api.voltbr.com` como
> `VOLT_SERVICE_TOKEN`. Os dois apps compartilham — é o trust boundary.

### 2. Cole `volt-idp-client.ts` em `lib/volt-idp-client.ts` (ou similar)

Sem deps externos. Funciona com Node 18+ (fetch nativo).

### 3. Plugue no seu handler de login

**Estratégia recomendada (transição transparente):**

```ts
// app/api/auth/sign-in/route.ts  (App Router)
import { voltIdp } from '@/lib/volt-idp-client'

export async function POST(req: Request) {
  const { email, password } = await req.json()

  // 1. Caminho atual: validar contra Supabase
  const result = await supabase.auth.signInWithPassword({ email, password })
  if (result.error) return Response.json({ error: 'invalid_credentials' }, { status: 401 })

  // 2. Em paralelo: sync com IDP (fire-and-forget)
  void voltIdp.migrate({
    email,
    password,
    storeName: result.data.user.user_metadata?.storeName,
    externalId: result.data.user.id,
  }).catch(console.error)

  // 3. Setar cookie/session como sempre
  return Response.json({ user: result.data.user })
}
```

**Resultado pro usuário:**
- Loga normalmente no `app.voltbr.com` (UX 100% igual)
- Em paralelo, IDP recebe a senha e re-hasha com bcrypt
- Próxima vez que tentar logar na **extensão Volt**: mesma senha funciona ✓

## Cutover final (depois de N dias)

Quando >95% dos users tiverem logado pelo menos uma vez (= migrated), troca pra
caminho IDP-only:

```ts
const result = await voltIdp.loginBridge({ email, password })
if (!result.ok) return Response.json({ error: result.error }, { status: 401 })
return Response.json({
  user: result.user,
  // (opcional) setar cookie com result.accessToken pra chamadas server posteriores
})
```

E desativa Supabase Auth.

## Como funciona

```
┌──────────────────┐                 ┌──────────────────────────────┐
│ Browser do user  │                 │ app.voltbr.com (Next.js)     │
│                  │                 │                              │
│ POST /sign-in    │ email+password  │ Server Action / Route Handler│
│ {email,password} │ ─────────────►  │                              │
│                  │                 │  ┌──────────────────────────┐│
│                  │                 │  │ 1. Valida Supabase       ││
│                  │                 │  │ 2. fire-and-forget:      ││
│                  │                 │  │    voltIdp.migrate(...)  ││──┐
│                  │                 │  │    → re-sync senha       ││  │
│                  │                 │  │      bcrypt no IDP       ││  │
│                  │                 │  └──────────────────────────┘│  │
│                  │   { user, ok }  │                              │  │
│                  │ ◄────────────── │                              │  │
└──────────────────┘                 └──────────────────────────────┘  │
                                                                       │
                                              ┌────────────────────────┘
                                              ▼
                                ┌──────────────────────────────┐
                                │ api.voltbr.com IDP           │
                                │ POST /oauth/migrate          │
                                │  X-Volt-Service-Token: ...   │
                                │                              │
                                │  bcrypt(password, cost=12)   │
                                │  UPSERT users WHERE email=…  │
                                │                              │
                                │  → { ok, action, userId }    │
                                └──────────────────────────────┘
```

## API completa do client

```ts
voltIdp.loginBridge({ email, password, scope? })
  → { ok: true, user, accessToken, refreshToken, idToken, expiresIn, scope }
  → { ok: false, error: 'invalid_credentials' | 'invalid_client' | 'unauthorized' | 'network_error', detail?, status? }

voltIdp.migrate({ email, password, storeName?, externalId? })
  → { ok: true, action: 'created' | 'updated', userId }
  → { ok: false, error: 'unauthorized' | 'validation_error' | 'network_error', detail?, status? }

voltIdp.userinfo(accessToken)
  → { sub, email, name, plan, credits, ... }  // OIDC standard
  → null  // se token inválido
```

## Endpoints IDP usados

- `POST /oauth/migrate` — server-to-server, requer `X-Volt-Service-Token`
- `POST /oauth/login-bridge` — server-to-server, mesmo header
- `GET /oauth/userinfo` — público, requer `Authorization: Bearer <access_token>`

## Considerações de segurança

- **Service token NUNCA viaja pro browser.** Só usado em route handlers /
  server actions Next.js (server-side).
- **Senha em texto puro** trafega entre app.voltbr.com → IDP via TLS
  (HTTPS). IDP re-hasha com bcrypt cost 12 e descarta o texto puro.
- **Idempotente**: chamar `migrate` 100x pro mesmo email = 1 user no IDP
  (`UPSERT` com unique index).
- **Rate limit**: IDP limita 5 requests/minuto/IP em `/oauth/login-bridge` e
  `/oauth/migrate`. Pra produção, use service-to-service entre Vercel projects
  (mesma região = mesmo egress IP, ok).

## Troubleshooting

| Sintoma | Causa | Fix |
|---|---|---|
| `unauthorized` | service token errado/vazio | Confirmar `VOLT_IDP_SERVICE_TOKEN` no env |
| `invalid_client` | client_id desconhecido no IDP | Default é `app-voltbr-com` (já seedado). Conferir o que envia. |
| `invalid_credentials` (loginBridge) | senha não bate ou email nunca migrado | Garantir que `migrate` foi chamado pelo menos 1x antes |
| `validation_error` `password` | senha < 6 chars no `migrate` | Relaxar regra no app.voltbr.com OU validar antes |
| `network_error` | timeout (default 5s) ou IDP down | Aumentar timeout no constructor; checar status `api.voltbr.com/health` |

## Smoke test após colar

```bash
# Substituir por sua URL real
APP_URL=https://app.voltbr.com

# 1) Login (legacy + migration paralela)
curl -X POST $APP_URL/api/auth/sign-in \
  -H 'Content-Type: application/json' \
  -d '{"email":"você@volt.com","password":"sua-senha"}'

# 2) Verificar que IDP agora reconhece
curl -X POST https://api.voltbr.com/oauth/login-bridge \
  -H 'Content-Type: application/json' \
  -H "X-Volt-Service-Token: <mesmo-token>" \
  -d '{"email":"você@volt.com","password":"sua-senha"}'
# → deve retornar 200 com access_token (provando que migrate funcionou)
```

## Próximos passos (opcionais)

1. **Cookie compartilhado `.voltbr.com`**: setar cookie auth com
   `Domain=.voltbr.com; Secure; HttpOnly; SameSite=Lax` no app.voltbr.com.
   Extensão e qualquer subdomain Volt enxergam a sessão.
2. **OAuth UI hospedada**: criar `GET /oauth/login` no IDP renderizando form,
   pra usar fluxo redirect padrão (em vez de loginBridge server-to-server).
3. **Email verification**: bloquear cadastro com email de outra pessoa.
4. **Google/Apple OAuth no IDP**: depois do MVP, adicionar provedores externos
   sem tocar nos consumers.
