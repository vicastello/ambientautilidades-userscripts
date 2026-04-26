import type { EmailTemplate } from './_types.js';

export interface AdminFeedbackReviewData {
  reviewId: string;
  userEmail?: string;
  storeName?: string;
  classification: string;
  status: string;
  signals: string[];
  sanitizedNote: string;
  sanitizedGeneratedText: string;
}

export const adminFeedbackReviewTemplate: EmailTemplate<AdminFeedbackReviewData> = {
  subject: (d) => `Volt — melhoria de IA para revisar (${d.classification})`,
  text: (d) =>
    [
      'Nova melhoria enviada pela extensão Volt.',
      '',
      `Review ID: ${d.reviewId}`,
      `Loja: ${d.storeName ?? 'não informado'}`,
      `Usuário: ${d.userEmail ?? 'não informado'}`,
      `Classificação: ${d.classification}`,
      `Status: ${d.status}`,
      `Sinais: ${d.signals.length ? d.signals.join(', ') : 'nenhum'}`,
      '',
      'Melhoria sanitizada:',
      d.sanitizedNote,
      '',
      'Sugestão original sanitizada:',
      d.sanitizedGeneratedText,
      '',
      'Use a rota admin /admin/feedback-reviews para revisar e promover regras globais.',
      '',
      '— Volt',
    ].join('\n'),
  html: (d) => `
<!DOCTYPE html><html lang="pt-BR"><body style="margin:0;padding:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;color:#111;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f5f7;padding:32px 0;">
    <tr><td align="center">
      <table role="presentation" width="640" cellspacing="0" cellpadding="0" style="background:#fff;border-radius:12px;padding:32px;">
        <tr><td style="font-size:18px;font-weight:700;color:#ff5a00;">Volt</td></tr>
        <tr><td style="padding-top:16px;font-size:22px;font-weight:700;">Melhoria de IA para revisão</td></tr>
        <tr><td style="padding-top:10px;font-size:14px;line-height:1.55;color:#555;">
          Uma orientação enviada pelo botão <strong>Melhorar</strong> foi classificada como
          <strong>${escapeHtml(d.classification)}</strong>. O conteúdo abaixo foi sanitizado antes do envio.
        </td></tr>
        <tr><td style="padding-top:18px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #eceff3;border-radius:10px;">
            ${metaRow('Review ID', d.reviewId)}
            ${metaRow('Loja', d.storeName ?? 'não informado')}
            ${metaRow('Usuário', d.userEmail ?? 'não informado')}
            ${metaRow('Status', d.status)}
            ${metaRow('Sinais', d.signals.length ? d.signals.join(', ') : 'nenhum')}
          </table>
        </td></tr>
        ${textBlock('Melhoria sanitizada', d.sanitizedNote)}
        ${textBlock('Sugestão original sanitizada', d.sanitizedGeneratedText)}
      </table>
    </td></tr>
  </table>
</body></html>`,
};

function metaRow(label: string, value: string): string {
  return `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #eceff3;color:#667085;font-size:13px;width:140px;">${escapeHtml(label)}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eceff3;color:#101828;font-size:13px;">${escapeHtml(value)}</td>
    </tr>`;
}

function textBlock(label: string, value: string): string {
  return `
    <tr><td style="padding-top:20px;font-size:14px;font-weight:700;color:#101828;">${escapeHtml(label)}</td></tr>
    <tr><td style="padding-top:8px;">
      <div style="border:1px solid #eceff3;border-radius:10px;background:#fbfbfc;padding:14px;font-size:15px;line-height:1.55;color:#333;white-space:pre-wrap;">${escapeHtml(value)}</div>
    </td></tr>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
