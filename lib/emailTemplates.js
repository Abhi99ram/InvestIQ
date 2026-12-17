import { escapeHtml, HELPDESK_EMAIL } from './mailer';

/** Shared transactional email shell. `bodyHtml` must already be escaped. */
export function emailLayout({ title, accent = '#0f172a', bodyHtml, footer }) {
  return `
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 520px; margin: 0 auto; padding: 25px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff; color: #1e293b; line-height: 1.6;">
    <h2 style="color: ${accent}; font-size: 20px; font-weight: 600; margin: 0 0 16px;">${escapeHtml(title)}</h2>
    ${bodyHtml}
    <p style="margin: 24px 0 0;">Sincerely,</p>
    <p style="margin: 4px 0 0; font-weight: 500; color: #475569;">The InvestIQ Support Team</p>
    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 25px 0 15px;" />
    <p style="font-size: 11px; color: #94a3b8; line-height: 1.5; margin: 0;">${escapeHtml(footer || `Questions? Contact ${HELPDESK_EMAIL}.`)}</p>
  </div>`;
}

export function p(text) {
  return `<p style="margin: 0 0 14px;">${escapeHtml(text)}</p>`;
}

export function box(lines) {
  return `<div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 15px; border-radius: 8px; margin: 18px 0;">${lines
    .map(l => `<p style="margin: 0 0 6px; font-size: 14px;">${escapeHtml(l)}</p>`)
    .join('')}</div>`;
}

export const MAIL_HEADERS = {
  'X-Priority': '3',
  'X-Auto-Response-Suppress': 'OOF, AutoReply',
};
