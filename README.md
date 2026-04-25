# Volt — Assistente Shopee

Monorepo da Volt. Hoje contém:

- **`extension/`** — Extensão Chrome MV3 (Volt), distribuída na Chrome Web Store e site da Volt. **É o produto.**
- **`backend-stub/`** — Backend de desenvolvimento local (Node + Express + SQLite). Implementa o contrato da API Volt pra extensão desenvolver contra algo real até o backend de produção existir.
- **`docs/`** — Contrato de API (`API.md`), arquitetura (`ARCHITECTURE.md`), design tokens placeholder (`BRANDING.md`).
- **`shopee/`** — Userscripts Tampermonkey legados (pré-Volt, branding "Ambienta Utilidades"). Mantidos pra referência da lógica de prompt — serão descontinuados conforme a extensão matura.
- **`_shared/`** — Helpers antigos dos userscripts.

## Quickstart dev

```bash
# 1) Backend stub
cd backend-stub
cp .env.example .env
# edite .env: gere JWT_SECRET (32 bytes) e BYOK_ENCRYPTION_KEY (64 hex)
# exemplo: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
npm install
npm run seed      # popula 1 banner de exemplo
npm run dev       # http://localhost:8787

# 2) Extensão (em outro terminal)
cd extension
npm install
npm run gen:icons # gera public/icons/{16,48,128}.png (placeholder azul)
npm run build     # dist/ pronto pra Chrome
```

Em `chrome://extensions` → ative Dev Mode → **Carregar sem compactação** → aponta pra `extension/dist/`.

Pra HMR durante dev: `npm run dev` no `extension/` e aponta o "Carregar sem compactação" pro mesmo `dist/`.

## Fluxo de auth (teste rápido)

Com backend rodando:
```bash
curl -X POST http://localhost:8787/auth/signup -H "Content-Type: application/json" \
  -d '{"email":"you@test.com","password":"senha12345","storeName":"Minha Loja"}'
```

Abrir a extensão → tela de login/cadastro → criar conta → ver Dashboard com `storeName` + créditos.

## Status do projeto (2026-04)

**Fase 1 em andamento** — scaffolding completo:
- [x] Contrato de API e arquitetura
- [x] Backend stub funcional (auth, /me, /chat, conversations, banner, legal)
- [x] Extensão MV3 build verde, typecheck limpo
- [x] Popup com Login/Signup wired ao backend
- [x] Design tokens Volt (placeholder — aguarda identidade oficial)

**Pendente Fase 1:**
- [ ] Painel no Shopee Seller (content script completo — porta do userscript)
- [ ] Página de Options (loja, BYOK key, preferências)
- [ ] Tela de aceite LGPD
- [ ] Banner component no popup
- [ ] Fonte Inter bundled (woff2 local)
- [ ] Identidade Volt oficial (logo/paleta) substituindo placeholder

**Fase 2** (depois): backend Volt de produção, créditos reais, billing, domínio `api.voltbr.com`.

**Fase 3**: learning avançado (embeddings, persona por buyer, sugestões proativas).

## Leituras importantes

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — processo MV3 (popup / service worker / content / options), fluxo de auth e chat.
- [`docs/API.md`](docs/API.md) — contrato completo de endpoints.
- [`docs/BRANDING.md`](docs/BRANDING.md) — tokens de design (placeholder, trocável em 1 arquivo).
- [`extension/README.md`](extension/README.md) e [`backend-stub/README.md`](backend-stub/README.md) — specs de cada subprojeto.

## Regras do repo

- Não commitar `.env`, chaves OpenAI/Anthropic, ou o `volt.db` do stub.
- Backend stub **não é produção** — sem rate limit sério, criptografia simples de BYOK, sem logs estruturados.
- A extensão nunca chama `api.openai.com` direto — tudo passa pelo service worker → backend Volt → provider.
