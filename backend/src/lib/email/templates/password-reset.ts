import type { EmailTemplate } from './_types.js';

export interface PasswordResetData {
  resetUrl: string;
  expiresInMinutes: number;
}

export const passwordResetTemplate: EmailTemplate<PasswordResetData> = {
  subject: () => 'Redefinição de senha — Volt',
  text: (d) =>
    [
      'Recebemos uma solicitação para redefinir sua senha na Volt.',
      '',
      `Para criar uma nova senha, acesse o link abaixo (expira em ${d.expiresInMinutes} minutos):`,
      d.resetUrl,
      '',
      'Se você não fez essa solicitação, pode ignorar este e-mail — sua senha continua a mesma.',
      '— Time Volt',
    ].join('\n'),
  html: (d) => `
<!DOCTYPE html><html lang="pt-BR"><body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f5f7;padding:32px 0;">
    <tr><td align="center">
      <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background:#fff;border-radius:12px;padding:32px;">
        <tr><td style="font-size:18px;font-weight:600;color:#4F46E5;">Volt</td></tr>
        <tr><td style="padding-top:16px;font-size:24px;font-weight:600;">Redefinir senha</td></tr>
        <tr><td style="padding-top:12px;font-size:15px;line-height:1.5;color:#444;">
          Recebemos uma solicitação para redefinir sua senha. Clique no botão abaixo para escolher uma nova senha.
          O link expira em <strong>${d.expiresInMinutes} minutos</strong>.
        </td></tr>
        <tr><td style="padding-top:24px;">
          <a href="${escapeAttr(d.resetUrl)}" style="background:#4F46E5;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600;">Redefinir senha</a>
        </td></tr>
        <tr><td style="padding-top:24px;font-size:13px;color:#888;">
          Se você não fez essa solicitação, pode ignorar este e-mail. Sua senha continua a mesma.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`,
};

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
