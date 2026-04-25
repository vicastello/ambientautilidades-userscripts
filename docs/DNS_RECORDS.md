# DNS Records pra `voltbr.com`

Adicionar no provedor de DNS (Hostinger, Cloudflare, Registro.br, etc.).

## Resend (envio de email)

| Tipo | Host / Name | Valor / Content | TTL | Prioridade |
|---|---|---|---|---|
| TXT | `resend._domainkey` | `p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCvag7UaQSgrU0l8fOJXt+WC60l9P3HXipY9zC+S/7nppMG9Xy5bloUK3iXGBL6Qov9EA664eKd+eajEspbv5S1RbVcSMdyJDQ4JXs617hQJHd+YydlEcPFPBrwMnIpVGEvEqs61N+S2KLek7dIimOIYUWVg7pkpGsHYlh3z1CWEQIDAQAB` | Auto | — |
| MX | `send` | `feedback-smtp.sa-east-1.amazonses.com` | 3600 | 10 |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` | 3600 | — |

**Opcional (só se quiser receber email no domínio):**
| MX | `@` | `inbound-smtp.sa-east-1.amazonaws.com` | 3600 | 4 |

## Próximos passos

1. Adicionar os 3 records (DKIM TXT, MX `send`, SPF TXT) no DNS do `voltbr.com`
2. Aguardar propagação (5min–1h dependendo do provedor)
3. Voltar em https://resend.com/domains/voltbr.com → click **Verify DNS records**
4. Quando ficar verde → trocar `RESEND_FROM` em `backend/.env` de `onboarding@resend.dev` pra `Volt <no-reply@voltbr.com>` (já configurado correto pra produção em `render.yaml`).

## Notas

- A região é **São Paulo (sa-east-1)** — escolhida pra latência mínima no Brasil.
- SPF record exige Resend único na `voltbr.com`. Se já tem outro provedor de email, mesclar: `v=spf1 include:amazonses.com include:_spf.outro.com ~all`.
- DKIM key é única dessa conta Resend — não compartilhar.

## Render (DNS pro backend `api.voltbr.com`)

Vai existir quando você criar a conta Render. Eu te entrego o CNAME na hora que rolar.

| Tipo | Host | Valor | TTL |
|---|---|---|---|
| CNAME | `api` | `<placeholder.onrender.com>` | Auto |
| (TXT) | `_acme-challenge.api` | (Render provê) | Auto |
