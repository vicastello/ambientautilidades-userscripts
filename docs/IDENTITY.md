# Volt — Identity Provider (IDP)

`api.voltbr.com` opera como **IDP central de 1ª parte** pra todos os apps Volt
(extensão Chrome, app.voltbr.com, futuros mobile/back-office). Implementa
**OAuth 2.0 Authorization Code Flow + PKCE S256** (RFC 6749 + RFC 7636) com um
endpoint de migração pra importar usuários existentes do `app.voltbr.com`.

> **Estado atual:** IDP rodando em prod. Extensão ainda usa o `/auth/login`
> clássico — migração pra OAuth na extensão é trivial (1 PR), mas precisa o
> `app.voltbr.com` virar consumer pra fazer sentido na prática.

## Endpoints

| Método | Path | Descrição | Auth |
|---|---|---|---|
| POST | `/oauth/authorize` | Email+senha → authorization code (PKCE-bound) | público |
| POST | `/oauth/token` | code + code_verifier → access/refresh/id token | público |
| GET | `/oauth/userinfo` | OIDC userinfo | Bearer access_token |
| POST | `/oauth/migrate` | Importa user externo (idempotente) | `X-Volt-Service-Token` |

Todos sob `authLimiter` (5 req/min/IP) exceto `/userinfo` (sem limit, é leitura
de session).

## Tabelas (Drizzle)

- `oauth_clients`: apps registrados (`client_id` único, `redirect_uris[]`,
  `allowed_scopes[]`, `trusted` bool, `active` bool)
- `oauth_codes`: authorization codes one-time (`code_hash` SHA-256, `expires_at`
  60s, `used_at` pra reuse detection, `code_challenge` PKCE)

## Clients seedados em prod (Neon)

| client_id | Tipo | Redirect URIs |
|---|---|---|
| `volt-extension` | public/PKCE | `chrome-extension://*/popup.html`, `chrome-extension://*`, `http://localhost:5173/oauth/callback`, `https://beta.voltbr.com/oauth/callback` |
| `app-voltbr-com` | public/PKCE | `https://app.voltbr.com/oauth/callback`, `https://voltbr.com/oauth/callback`, `http://localhost:3000/oauth/callback` |

Ambos `trusted=true` (pulam consent screen porque são 1ª parte Volt) e suportam
scopes `openid profile email offline_access`.

## Fluxo PKCE — quick reference

```
Client                                                   IDP (api.voltbr.com)
──────                                                   ────────────────────
1. Gera code_verifier = randomBytes(48) base64url
2. code_challenge = base64url(SHA256(code_verifier))
3. POST /oauth/authorize
   { client_id, redirect_uri, response_type:'code',
     scope, code_challenge, code_challenge_method:'S256',
     email, password, state? }
                                                  →  Valida client + redirect_uri
                                                     Valida bcrypt(password)
                                                     Insert oauth_codes (60s TTL)
                                                  ←  { code, state, expires_in:60 }
4. POST /oauth/token
   { grant_type:'authorization_code', code,
     redirect_uri, client_id, code_verifier }
                                                  →  Valida code_hash existe + não usado
                                                     Valida SHA256(code_verifier) === code_challenge
                                                     Marca used_at (single-use)
                                                  ←  { access_token, refresh_token?,
                                                        id_token?, expires_in:900,
                                                        token_type:'Bearer', scope }
5. GET /oauth/userinfo  Authorization: Bearer <access_token>
                                                  ←  { sub, email, name, plan, credits }
```

## Integration — `app.voltbr.com` como consumer

### Opção A — login com proxy (1 dia, manter UX atual)

`app.voltbr.com` tem login próprio hoje. Pra unificar **sem mudar a UX**:

1. Quando user submete login no `app.voltbr.com`, em vez de validar contra DB
   local, faz `POST https://api.voltbr.com/oauth/authorize` com PKCE.
2. Pega `code`, troca por tokens em `/oauth/token`.
3. Cria sessão Next.js com cookie próprio assinado pelo `app.voltbr.com` —
   contém `sub` do IDP.
4. Toda chamada server-side do app valida o cookie + opcionalmente refresca
   contra `/oauth/userinfo` pra checar que conta ainda existe.

Pros: UX idêntica, user só vê tela de login do app. Contras: senha viaja pelo
backend do app (mas via TLS pra IDP, não persistida).

### Opção B — redirect SSO completo (3-5 dias, modelo correto)

`app.voltbr.com` redireciona pra `api.voltbr.com/login` (UI hospedada no IDP)
quando user precisa logar. Após login, redireciona de volta com `?code=…`.
Padrão OIDC. UX inicial requer 1 hop a mais, mas ganha:

- Login único compartilhado entre app + extensão sem código duplicado
- Suporte futuro pra "Continue with Google/Apple" no IDP, herda em todos
- Cookie de sessão único `.voltbr.com` apex (todos subdomains compartilham)

> **TODO:** o IDP hoje não tem **UI hospedada** de login (só endpoint POST). Pra
> Opção B, precisa adicionar `GET /oauth/login` que renderiza form + chama
> `/oauth/authorize` internamente. ~1 dia de trabalho.

## Migração de usuários existentes

`POST /oauth/migrate` (header `X-Volt-Service-Token: <env.VOLT_SERVICE_TOKEN>`)
importa um user da DB do `app.voltbr.com` pra DB do IDP.

```jsonc
// Request
{
  "email": "user@example.com",
  "password": "senha-original-em-texto-puro",  // re-hashada com bcrypt cost 12
  "storeName": "Loja Existente",
  "externalId": "supabase-uid-abc123"          // opcional, pra log
}

// Response 201 (criado) ou 200 (já existia, password atualizada)
{ "ok": true, "action": "created" | "updated", "userId": "uuid" }
```

**Como executar a migração one-shot:**

1. No backend do `app.voltbr.com`, tirar dump de `(email, hashed_password,
   external_id)` da tabela `auth.users` (Supabase) ou equivalente.
2. **Senha é o problema**: hashes Supabase (scrypt) ≠ bcrypt do nosso IDP.
   Soluções:
   - **(a)** Reset forçado: na primeira tentativa de login no IDP, se o user
     existir mas password não bater, dispara magic link via Resend pra ele
     definir senha nova.
   - **(b)** Captura no momento do login: durante uma janela de transição,
     interceptar logins no `app.voltbr.com`, validar contra Supabase, e em
     paralelo fazer `POST /oauth/migrate` com a senha em texto puro (que o
     user acabou de digitar). Após N dias, desativar o caminho legacy.

> Recomendo **(b)** — invisível pro user, sem reset de senha, completa a
> migração organicamente conforme o user loga.

## Variáveis de ambiente novas

```
# Required pra /oauth/migrate funcionar (gerar via openssl rand -base64 48)
VOLT_SERVICE_TOKEN=<token compartilhado entre app.voltbr.com e api.voltbr.com>
```

Se vazio, `/oauth/migrate` retorna 401 (desabilitado por segurança).

## Segurança

- **PKCE S256 obrigatório** — não aceitamos `plain` nem implicit flow
- **Authorization codes** vivem 60s, single-use (reuse detection retorna 400 e
  pode escalar pra revogar todos os tokens do user no futuro)
- **`code_hash` SHA-256** — nunca persistimos o code real
- **bcrypt cost 12** — alinhado com `/auth/signup`
- **Rate limit** 5/min/IP em todos os endpoints `/oauth/*` (exceto userinfo)
- **`redirect_uri` exact match** com whitelist do client (com suporte a `*` em
  positions específicas pra `chrome-extension://*` apenas)
- **Tokens JWT** assinados com `JWT_SECRET` (access 15min) e
  `JWT_REFRESH_SECRET` (refresh 90d) — chaves separadas
- **`/oauth/migrate`** trancado por service token (não exposto a users)

## Smoke test

```bash
# Gerar PKCE pair
V=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))")
C=$(node -e "console.log(require('crypto').createHash('sha256').update('$V').digest('base64url'))")

# /authorize
AUTH=$(curl -sX POST https://api.voltbr.com/oauth/authorize \
  -H 'Content-Type: application/json' \
  -d "{\"client_id\":\"volt-extension\",\"redirect_uri\":\"chrome-extension://abc/popup.html\",
       \"response_type\":\"code\",\"scope\":\"openid offline_access\",
       \"code_challenge\":\"$C\",\"code_challenge_method\":\"S256\",
       \"email\":\"você@volt.test\",\"password\":\"...\"}")
CODE=$(echo "$AUTH" | jq -r .code)

# /token
TR=$(curl -sX POST https://api.voltbr.com/oauth/token \
  -H 'Content-Type: application/json' \
  -d "{\"grant_type\":\"authorization_code\",\"code\":\"$CODE\",
       \"redirect_uri\":\"chrome-extension://abc/popup.html\",
       \"client_id\":\"volt-extension\",\"code_verifier\":\"$V\"}")
ACCESS=$(echo "$TR" | jq -r .access_token)

# /userinfo
curl -s https://api.voltbr.com/oauth/userinfo -H "Authorization: Bearer $ACCESS"
```

## Próximos passos

1. **`app.voltbr.com` integrar como consumer** (Opção A primeiro, B depois) —
   exige PR no repo do app principal
2. **Migration cutover** — escolher entre (a) reset forçado ou (b) captura
   durante login
3. **UI hospedada `/oauth/login`** — pra Opção B funcionar
4. **Email verification** no signup — bloqueia ataques de cadastro com email alheio
5. **OAuth + Google/Apple** no IDP — depois do MVP estabilizar
