import type { EmailTemplate } from './_types.js';

export interface PaymentFailedData {
  manageUrl: string;
  plan: string;
}

export const paymentFailedTemplate: EmailTemplate<PaymentFailedData> = {
  subject: () => 'Volt — falha na cobrança da sua assinatura',
  text: (d) =>
    [
      `Não conseguimos cobrar sua assinatura ${d.plan}.`,
      'Vamos tentar novamente automaticamente nos próximos dias.',
      'Para evitar interrupção, atualize seus dados de pagamento:',
      d.manageUrl,
      '',
      '— Time Volt',
    ].join('\n'),
  html: (d) => `
<!DOCTYPE html><html lang="pt-BR"><body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f5f7;padding:32px 0;">
    <tr><td align="center">
      <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background:#fff;border-radius:12px;padding:32px;">
        <tr><td style="font-size:18px;font-weight:600;color:#4F46E5;">Volt</td></tr>
        <tr><td style="padding-top:16px;font-size:22px;font-weight:600;">Falha na cobrança</td></tr>
        <tr><td style="padding-top:12px;font-size:15px;line-height:1.5;color:#444;">
          Não conseguimos cobrar sua assinatura <strong>${escapeHtml(d.plan)}</strong>. Vamos tentar novamente
          automaticamente, mas para evitar interrupção atualize seus dados de pagamento.
        </td></tr>
        <tr><td style="padding-top:24px;">
          <a href="${escapeAttr(d.manageUrl)}" style="background:#4F46E5;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;">Atualizar pagamento</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
};

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escapeAttr(s: string): string {
  return escapeHtml(s);
}
