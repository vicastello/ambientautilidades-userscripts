# Volt — Chrome Extension

Extensão Chrome MV3 para vendedores Shopee. React 18 + TypeScript + Vite + @crxjs + Tailwind.

Este diretório é o scaffold da **Fase 1** (auth + base visual). O painel flutuante no Shopee Seller e a página de configurações completa vêm nas próximas iterações.

## Requisitos

- Node 20+ (testado com Node 24)
- npm 10+
- Chrome/Chromium recente

## Instalação

```bash
cd extension
npm install
```

### (opcional) Gerar ícones PNG a partir do SVG

```bash
npm run gen:icons
```

O script `scripts/gen-icons.mjs` tenta usar `sharp` para rasterizar
`src/assets/logo/volt-mark.svg` nos tamanhos 16/48/128. Se `sharp` não
estiver instalado, gera PNGs placeholder (quadrado indigo sólido na cor
primária) via pipeline zero-dep. Os PNGs saem em `public/icons/`.

## Configurar backend

Copie `.env.example` para `.env.local` e ajuste se necessário:

```bash
cp .env.example .env.local
```

```env
VITE_VOLT_API_BASE_URL=http://localhost:8787
```

Em runtime, o cliente HTTP ainda respeita um override em
`chrome.storage.local.voltApiBaseUrl` (será editável pela página de options na
próxima iteração).

## Desenvolvimento

```bash
npm run dev
```

Isso sobe o Vite com `@crxjs/vite-plugin` e gera `dist/` com hot-reload para os
contextos da extensão.

Carregar no Chrome:

1. Abra `chrome://extensions`
2. Ative **Modo do desenvolvedor** (canto superior direito)
3. Clique **Carregar sem compactação** e selecione a pasta `extension/dist`
4. O Volt aparece na barra de extensões. Clique no ícone para abrir o popup.

## Build (produção)

```bash
npm run build
```

Saída: `dist/`. É a pasta que você "carrega sem compactação" no Chrome.

## Typecheck

```bash
npm run typecheck
```

Roda `tsc --noEmit` sem compilar nada.

## Arquitetura

Veja [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) para o modelo de
processos (service worker, popup, content script, options).

Veja [`../docs/API.md`](../docs/API.md) para o contrato HTTP.

## Identidade visual

**Placeholder.** Todos os tokens de design estão em
`src/shared/theme/tokens.css`. Troque esse arquivo quando a identidade oficial
da Volt chegar — a propagação acontece via Tailwind + CSS custom properties,
sem tocar em componentes. Detalhes em [`../docs/BRANDING.md`](../docs/BRANDING.md).

## Gaps conhecidos (entregues em iterações futuras)

- Painel flutuante no Shopee Seller (content script completo)
- Página de opções funcional (gestão da loja, chave BYOK, preferências)
- Banner promocional no popup
- Tela de aceite de Termos (LGPD)
- Fonte Inter bundlada localmente (hoje: fallback `system-ui`)
- Tema claro (v2)
- Streaming de respostas (v2)
