import { NextResponse } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { requireUser, isAdminEmail } from '../../../lib/auth';
import { sendMail } from '../../../lib/mailer';
import { emailLayout, p, box, MAIL_HEADERS } from '../../../lib/emailTemplates';
import { rateLimit } from '../../../lib/rateLimit';

export const dynamic = 'force-dynamic';

// ── SMS via Fast2SMS (only when FAST2SMS_API_KEY is configured) ──────────────
async function sendAlertSms(mobile, message) {
  const apiKey = process.env.FAST2SMS_API_KEY;
  if (!apiKey || !mobile) return false;
  const mobileClean = String(mobile).replace(/^\+91/, '').replace(/\s+/g, '').trim();
  if (!/^[0-9]{10}$/.test(mobileClean)) return false;

  try {
    const url = new URL('https://www.fast2sms.com/dev/bulkV2');
    url.searchParams.set('authorization', apiKey);
    url.searchParams.set('message', message.slice(0, 160));
    url.searchParams.set('language', 'english');
    url.searchParams.set('route', 'q');
    url.searchParams.set('numbers', mobileClean);
    const res = await fetch(url.toString(), { method: 'GET', headers: { 'cache-control': 'no-cache' } });
    const data = await res.json();
    return data.return === true;
  } catch (err) {
    console.error('[Alert SMS Error]', err.message);
    return false;
  }
}

// Sends an alert notification to the LOGGED-IN user (their own email/mobile from the database).
// Admins may send a test to another user with { targetEmail }.
export async function POST(request) {
  const { user: me, error } = await requireUser(request);
  if (error) return error;

  const rl = rateLimit(`alert-send:${me.id}`, 20, 60 * 60 * 1000);
  if (!rl.ok) return NextResponse.json({ error: 'Alert limit reached. Try again later.' }, { status: 429 });

  try {
    const { alertDetails = {}, targetEmail } = await request.json().catch(() => ({}));

    let recipient = me;
    if (targetEmail && isAdminEmail(me.email)) {
      recipient = await prisma.user.findUnique({ where: { email: String(targetEmail).toLowerCase() } });
      if (!recipient) return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const symbol = String(alertDetails.symbol || 'Market').slice(0, 32);
    const message = String(alertDetails.message || 'Your alert has been triggered.').slice(0, 300);

    const emailSent = await sendMail({
      fromName: 'InvestIQ Alerts',
      to: recipient.email,
      subject: `InvestIQ Alert: ${symbol}`,
      text: `Hello,\n\nYour alert for ${symbol} has been triggered.\n\n${message}\n\nManage alerts from your InvestIQ watchlist.`,
      html: emailLayout({
        title: 'InvestIQ Price Alert',
        bodyHtml: p('Hello,') + p(`Your alert for ${symbol} has been triggered.`) + box([`Symbol: ${symbol}`, `Details: ${message}`])
          + p('Log in to InvestIQ to manage your watchlist and alerts.'),
        footer: 'You receive this because you set an alert on InvestIQ. Delete the alert or close your account to stop these emails.',
      }),
      headers: MAIL_HEADERS,
    });

    const smsSent = await sendAlertSms(recipient.mobile, `InvestIQ Alert: ${symbol} - ${message}`);

    return NextResponse.json({ success: true, message: 'Alert processed', emailSent, smsSent, isRealEmail: emailSent });
  } catch (err) {
    console.error('Alert Processing Error:', err);
    return NextResponse.json({ error: 'Failed to process alert' }, { status: 500 });
  }
}
