import type { EmailTemplate } from './_types.js';

export interface WelcomeData {
  name: string;
  storeName: string;
  appUrl: string;
}

export const welcomeTemplate: EmailTemplate<WelcomeData> = {
  subject: () => 'Bem-vinda à Volt — sua assistente de atendimento Shopee',
  text: (d) =>
    [
      `Olá, ${d.name}!`,
      '',
      `Sua conta da Volt foi criada com sucesso para a loja "${d.storeName}".`,
      'Você ganhou 50 créditos para experimentar a geração de respostas no plano Free.',
      '',
      `Acesse o painel: ${d.appUrl}/conta`,
      '',
      'Qualquer dúvida, é só responder este e-mail.',
      '— Time Volt',
    ].join('\n'),
  html: (d) => `
<!DOCTYPE html><html lang="pt-BR"><body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f5f7;padding:32px 0;">
    <tr><td align="center">
      <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background:#fff;border-radius:12px;padding:32px;">
        <tr><td style="font-size:18px;font-weight:600;color:#4F46E5;">Volt</td></tr>
        <tr><td style="padding-top:16px;font-size:24px;font-weight:600;">Bem-vinda, ${escapeHtml(d.name)}!</td></tr>
        <tr><td style="padding-top:12px;font-size:15px;line-height:1.5;color:#444;">
          Sua conta foi criada com sucesso para a loja <strong>${escapeHtml(d.storeName)}</strong>.
          Você ganhou <strong>50 créditos</strong> para experimentar a geração de respostas no plano Free.
        </td></tr>
        <tr><td style="padding-top:24px;">
          <a href="${escapeAttr(d.appUrl)}/conta" style="background:#4F46E5;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;">Acessar painel</a>
        </td></tr>
        <tr><td style="padding-top:24px;font-size:13px;color:#888;">— Time Volt</td></tr>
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
