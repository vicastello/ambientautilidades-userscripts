# Volt — Billing (Stripe)

Como configurar Stripe pra que o backend Volt processe assinaturas.

## Modelo de cobrança

- **Free**: 50 créditos one-shot, sem reset, sem cartão.
- **Starter / Pro / Scale**: assinatura mensal recorrente, créditos resetam todo mês no aniversário da assinatura.
- **Enterprise**: contrato manual, fora do Stripe.
- **BYOK**: independe do plano — vendedor paga o provedor direto, créditos não consomem.

Moeda: **BRL** (R$). Métodos: cartão de crédito + pix (Stripe BR ativo).

## Setup no Stripe Dashboard (uma vez)

### 1. Conta Stripe Brasil

1. Crie conta em [dashboard.stripe.com](https://dashboard.stripe.com) → escolha "Brasil" como país.
2. Complete verificação KYC (CNPJ, conta bancária BR).
3. Ative **Pix** em Settings → Payment methods.
4. Habilite **Customer Portal** em Settings → Billing → Customer portal:
   - Funcionalidades: cancelar assinatura, atualizar pagamento, baixar invoices.
   - Branding: logo Volt, cor primária `#4F46E5`.
   - URL de retorno: `https://voltbr.com/conta`

### 2. Products + Prices

Crie 3 products (Starter, Pro, Scale) cada um com 1 price recurring monthly em BRL:

| Product | Price (mensal) | Lookup key | Env var |
|---|---|---|---|
| Volt Starter | R$ 29,00 | `volt_starter_monthly` | `STRIPE_PRICE_STARTER` |
| Volt Pro | R$ 79,00 | `volt_pro_monthly` | `STRIPE_PRICE_PRO` |
| Volt Scale | R$ 199,00 | `volt_scale_monthly` | `STRIPE_PRICE_SCALE` |

Pra cada price criado, copie o ID (`price_1Abc...`) e cole no env do Render correspondente.

**Truque:** use **lookup keys** ao criar prices via dashboard. O backend pode buscar por lookup key se o price ID mudar — mais resiliente. Configurado por padrão em `backend/src/lib/stripe/plans.ts`.

### 3. Webhook endpoint

1. Stripe Dashboard → Developers → Webhooks → Add endpoint.
2. URL: `https://api.voltbr.com/billing/webhook`
3. Eventos a escutar:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.paid`
   - `invoice.payment_failed`
4. Copie o **signing secret** (`whsec_...`) → cole em `STRIPE_WEBHOOK_SECRET` no Render.

### 4. Test mode primeiro

- Use chaves `sk_test_` + `pk_test_` em staging
- Test cards: `4242 4242 4242 4242` / qualquer CVC / data futura
- Test pix: usa botão "Simulate payment" no test mode
- **Sempre** teste o fluxo completo (signup → checkout → webhook chega → user vira pro → renovação) em test mode antes de habilitar live keys.

## Fluxo de assinatura (end-to-end)

```
Extensão (popup Plans)
  → click "Assinar Pro"
  → POST /billing/checkout-session { priceId }   (backend Volt)
    backend cria Stripe Checkout Session
    retorna { url }
  → window.open(url) — checkout no Stripe
  → user paga
  → Stripe redirect pra success_url (https://voltbr.com/conta?status=ok)
  
Em paralelo:
Stripe → POST /billing/webhook
  ← evento checkout.session.completed
  ← evento customer.subscription.created
    backend:
      - cria/atualiza row em `subscriptions`
      - atualiza users.plan = 'pro', users.credits = 2000, users.stripe_customer_id
      - dispatch email "boas-vindas ao Pro"

Extensão (próximo /me) → vê plan='pro', credits=2000
```

## Renovação mensal

```
Stripe (todo mês na data da assinatura)
  → cria invoice → cobra cartão → emite invoice.paid
  → POST /billing/webhook { type: 'invoice.paid', subscription: ... }
    backend:
      - reseta users.credits = creditsForPlan(sub.plan) (2000 pro Pro)
      - registra payment_event
      - dispatch receipt email
```

## Cancelamento

User clica "Cancelar" no Customer Portal → Stripe agenda `cancel_at_period_end=true`.

```
Stripe → customer.subscription.updated { cancel_at_period_end: true }
  backend grava o flag mas não muda plano ainda — user continua Pro até period_end.

Stripe (no period_end) → customer.subscription.deleted
  backend:
    - users.plan = 'free'
    - users.credits = 0 (ou mantém o que sobrou? ver decisão)
    - dispatch email "cancelamento concluído"
```

**Decisão pendente:** ao cancelar, mantém créditos não usados (mais generoso) ou zera (mais conservador)? Default no código: **mantém** — usuário pode usar até esgotar mesmo sendo "free".

## Falha de pagamento

```
Stripe → invoice.payment_failed
  backend:
    - subscriptions.status = 'past_due'
    - dispatch email "atualize seu pagamento"
    - NÃO bloqueia uso ainda (Stripe tenta retry 4x em ~3 semanas)

Após 4 tentativas falhadas:
Stripe → customer.subscription.deleted
  → fluxo de cancelamento acima
```

## Idempotência

Webhooks Stripe podem chegar duplicados. O backend grava `event.id` em `payment_events.stripe_event_id` (UNIQUE). Tentativa de inserir duplicado retorna 200 imediatamente sem reprocessar.

## Customer Portal session

Endpoint que abre o portal do Stripe pra cliente gerir cartão/cancelar:

```
POST /billing/portal-session
  → backend cria portal session com return_url=https://voltbr.com/conta
  → retorna { url }
Extensão abre em nova aba.
```

## Plan IDs por ambiente

`backend/src/lib/stripe/plans.ts` mapeia env → plan internal id:

```ts
const PLAN_FROM_PRICE: Record<string, PlanId> = {
  [env.STRIPE_PRICE_STARTER]: 'starter',
  [env.STRIPE_PRICE_PRO]: 'pro',
  [env.STRIPE_PRICE_SCALE]: 'scale',
};
```

Quando o webhook chega com `price.id`, o backend traduz pro plan interno. Mudou o price no Stripe? Mude o env. Lookup keys evitam isso (configurado).

## Compliance

- **PCI-DSS:** Stripe Checkout = SAQ A (mais simples). A Volt **nunca** vê número de cartão.
- **Pix:** processado integralmente pelo Stripe BR; nada extra.
- **NF-e:** Stripe BR emite recibo, mas **não emite NF-e**. Pra emissão fiscal, integrar com Nota.fiscal.io ou similar — fora do escopo da v1.
- **LGPD:** dados de cobrança ficam no Stripe (controlador conjunto); a Volt guarda só `stripe_customer_id` + `subscription_id` + plan/status.

## Test scenarios (smoke checklist antes de ir live)

- [ ] Signup novo → free, 50 credits
- [ ] Upgrade pra Pro via Checkout (cartão test) → webhook chega → user vira pro com 2000 credits
- [ ] Upgrade pra Pro via Pix test → mesma coisa
- [ ] Customer Portal abre com info correta
- [ ] Cancelar via portal → continua Pro até period_end
- [ ] Após period_end (use clock simulator do Stripe) → vira free
- [ ] Falha de pagamento → past_due, email de aviso
- [ ] Webhook duplicado não duplica processamento (idempotência)
- [ ] Tentar usar `gpt-5-mini` no Free pós-cancelamento → 403
- [ ] Mudança Pro → Scale via portal → créditos refletem após próxima invoice

## Fora de escopo da Fase 2.1

- **Anual com desconto** — adiciona depois quando tiver tração
- **Cupom / promo codes** — Stripe suporta nativamente; configurar quando precisar
- **Boleto** — Stripe BR não suporta nativo; integrar com Pagar.me se demanda surgir
- **Múltiplas lojas no mesmo plano** — exige modelo de billing diferente (per-seat); fica pra v2 do Scale
