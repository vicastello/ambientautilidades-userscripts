# Volt — Design Tokens (Placeholder)

> **Status:** placeholder. A identidade real da Volt (logo, paleta, tipografia oficiais) ainda não foi recebida. Este documento define tokens **intercambiáveis** pra que a troca seja uma edição de 1 arquivo (`extension/src/shared/theme/tokens.css`) quando a identidade oficial chegar.

## Direção conceitual

Volt = energia, eletricidade, movimento. Placeholder tenta evocar:
- Premium SaaS (não neon-gamer, não cringe)
- Cor primária elétrica (indigo/roxo com saturação alta)
- Acento "spark" em amarelo-solar pra CTAs de energia
- Neutros slate para UI chrome
- Tipografia Inter (grátis, ótimo fallback, trocável)

## Paleta

```css
/* Primary — Electric Indigo */
--volt-primary-50:  #EEF2FF;
--volt-primary-100: #E0E7FF;
--volt-primary-200: #C7D2FE;
--volt-primary-300: #A5B4FC;
--volt-primary-400: #818CF8;
--volt-primary-500: #6366F1;  /* base */
--volt-primary-600: #4F46E5;  /* CTA default */
--volt-primary-700: #4338CA;
--volt-primary-800: #3730A3;
--volt-primary-900: #312E81;

/* Accent — Volt Spark (amarelo raio) */
--volt-spark-400: #FBBF24;
--volt-spark-500: #F59E0B;
--volt-spark-600: #D97706;

/* Neutrals — Slate */
--volt-neutral-0:   #FFFFFF;
--volt-neutral-50:  #F8FAFC;
--volt-neutral-100: #F1F5F9;
--volt-neutral-200: #E2E8F0;
--volt-neutral-300: #CBD5E1;
--volt-neutral-400: #94A3B8;
--volt-neutral-500: #64748B;
--volt-neutral-600: #475569;
--volt-neutral-700: #334155;
--volt-neutral-800: #1E293B;
--volt-neutral-900: #0F172A;
--volt-neutral-1000: #020617;

/* Semantic */
--volt-success: #10B981;
--volt-warning: #F59E0B;
--volt-danger:  #EF4444;
--volt-info:    #3B82F6;

/* Surfaces (dark mode) */
--volt-bg:        var(--volt-neutral-900);
--volt-surface:   var(--volt-neutral-800);
--volt-elevated:  var(--volt-neutral-700);
--volt-border:    rgba(148, 163, 184, 0.12);
--volt-text:      var(--volt-neutral-50);
--volt-text-dim:  var(--volt-neutral-400);
```

## Tipografia

- Família: `Inter, system-ui, -apple-system, sans-serif`
- Escala:
  - xs: 12px / 16px
  - sm: 13px / 18px
  - base: 14px / 20px  (padrão da extensão)
  - md: 15px / 22px
  - lg: 17px / 24px
  - xl: 20px / 28px
  - 2xl: 24px / 32px

Inter é grátis via Google Fonts mas, pra extensão, bundlar os weights 400/500/600/700 como woff2 local (CSP-safe, zero rede).

## Radii & Shadows

```css
--volt-radius-sm: 6px;
--volt-radius-md: 10px;
--volt-radius-lg: 14px;
--volt-radius-xl: 20px;
--volt-radius-full: 9999px;

--volt-shadow-sm: 0 1px 2px rgba(2, 6, 23, 0.08);
--volt-shadow-md: 0 4px 12px rgba(2, 6, 23, 0.12);
--volt-shadow-lg: 0 12px 32px rgba(2, 6, 23, 0.18);
--volt-shadow-glow: 0 0 0 3px rgba(99, 102, 241, 0.24);
```

## Logo (placeholder)

Logo temporário: bolt shape + wordmark "Volt" em Inter 700.

Arquivos a criar em `extension/src/assets/logo/`:
- `volt-mark.svg` — só o raio (usado em 16/32/48/128 como icon)
- `volt-wordmark.svg` — raio + texto "Volt" horizontal
- `volt-wordmark-dark.svg` — variante pra fundos claros

Bolt path SVG recomendado (placeholder, trocável):
```svg
<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" fill="currentColor"/>
</svg>
```

## Componentes — anatomia

### Button

```
Primary:    bg primary-600, hover primary-700, text white, radius md, shadow-sm
Secondary:  bg neutral-800, border neutral-700, text neutral-100, hover border neutral-600
Ghost:      transparent, text neutral-300, hover bg neutral-800/50
Danger:     bg danger, hover darker, text white
Size sm:    h 32px, px 12px, font 13px
Size md:    h 40px, px 16px, font 14px
Size lg:    h 48px, px 20px, font 15px
```

### Input

```
bg neutral-800, border neutral-700, text neutral-50, placeholder neutral-500
focus: border primary-500, shadow glow
h 40px (md), radius md, px 14px
label: 12px neutral-400 acima, margin 6px
error: border danger, helper text danger
```

### Card / Surface

```
bg surface, border neutral-800, radius lg, padding 20px
elevated variant: + shadow-md
```

## Dark por padrão

Todas as telas (popup, options, content panel) usam tema escuro como default. Light mode é **v2**, não escopo da fase 1. Mas tokens já preparados pra tematização.

## Glassmorphism do userscript

O userscript atual usa glassmorphism no painel Shopee. A extensão **substitui** por superfície sólida dark — mais acessível, mais profissional, melhor contraste. Glass pode voltar como tema opcional em v2.
