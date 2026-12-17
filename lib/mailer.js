// Single place that sends email. Credentials come ONLY from environment variables.
//   GMAIL_USER          sender mailbox (defaults to the public helpdesk address)
//   GMAIL_APP_PASSWORD  Gmail app password — never commit this
import nodemailer from 'nodemailer';

export const HELPDESK_EMAIL = process.env.GMAIL_USER || 'investiq.helpdesk@gmail.com';

let cached = null;

export function mailConfigured() {
  const p = process.env.GMAIL_APP_PASSWORD;
  return Boolean(p && p !== 'YOUR_GMAIL_APP_PASSWORD_HERE');
}

function getTransporter() {
  if (!mailConfigured()) return null;
  if (!cached) {
    cached = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: HELPDESK_EMAIL, pass: process.env.GMAIL_APP_PASSWORD },
    });
  }
  return cached;
}

/** Returns true when the message was handed to SMTP, false when mail is not configured or failed. */
export async function sendMail({ fromName = 'InvestIQ Helpdesk', ...message }) {
  const transporter = getTransporter();
  if (!transporter) {
    console.warn('[Mail] GMAIL_APP_PASSWORD is not set — email not sent:', message.subject);
    return false;
  }
  try {
    await transporter.sendMail({ from: `"${fromName}" <${HELPDESK_EMAIL}>`, replyTo: HELPDESK_EMAIL, ...message });
    return true;
  } catch (err) {
    console.error('[Mail] send failed:', err.message);
    return false;
  }
}

/** Checks the SMTP login without sending anything. Never returns the password. */
export async function checkMail() {
  const transporter = getTransporter();
  if (!transporter) return { configured: false, ok: false, sender: HELPDESK_EMAIL };
  try {
    await Promise.race([
      transporter.verify(),
      new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error("SMTP check timed out"), { code: "TIMEOUT" })), 10000)),
    ]);
    return { configured: true, ok: true, sender: HELPDESK_EMAIL };
  } catch (err) {
    return { configured: true, ok: false, sender: HELPDESK_EMAIL, code: err.code || null, message: String(err.response || err.message || "").slice(0, 200) };
  }
}

/** Escape user-supplied text before putting it into email HTML. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
