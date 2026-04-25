import type { EmailTemplate } from './_types.js';

export interface LowCreditsData {
  creditsRemaining: number;
  plan: string;
  upgradeUrl: string;
}

export const lowCreditsTemplate: EmailTemplate<LowCreditsData> = {
  subject: (d) => `Volt — ${d.creditsRemaining} créditos restantes`,
  text: (d) =>
    [
      `Você está com ${d.creditsRemaining} créditos restantes no plano ${d.plan}.`,
      '',
      'Para continuar respondendo sem interrupção, considere fazer upgrade:',
      d.upgradeUrl,
      '',
      '— Time Volt',
    ].join('\n'),
  html: (d) => `
<!DOCTYPE html><html lang="pt-BR"><body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f5f7;padding:32px 0;">
    <tr><td align="center">
      <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background:#fff;border-radius:12px;padding:32px;">
        <tr><td style="font-size:18px;font-weight:600;color:#4F46E5;">Volt</td></tr>
        <tr><td style="padding-top:16px;font-size:22px;font-weight:600;">Seus créditos estão acabando</td></tr>
        <tr><td style="padding-top:12px;font-size:15px;line-height:1.5;color:#444;">
          Você tem <strong>${d.creditsRemaining}</strong> créditos restantes no plano <strong>${escapeHtml(d.plan)}</strong>.
          Faça upgrade para continuar respondendo sem interrupção.
        </td></tr>
        <tr><td style="padding-top:24px;">
          <a href="${escapeAttr(d.upgradeUrl)}" style="background:#4F46E5;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;">Ver planos</a>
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
