import { NextResponse } from 'next/server';
import { saveUser, getUserByEmail, getUserByMobile, updateUserPasswordByEmail, upgradePasswordHash, saveOtp, verifyOtp } from '../../../lib/cloudDB';
import {
  verifyPassword, isHashed, setSessionCookie, clearSessionCookie, getSessionUser, publicUser,
  createResetToken, verifyResetToken, generateOtp, isLeakedPassword,
} from '../../../lib/auth';
import { sendMail, escapeHtml } from '../../../lib/mailer';
import { rateLimit, clientIp } from '../../../lib/rateLimit';
import { prisma } from '../../../lib/prisma';

const BOOTSTRAP_ADMIN = {
  email: 'investiq.helpdesk@gmail.com',
  hash: 'scrypt$663830f157cca7fbe2b88001e895ddbd$24300eea32d9d7a7b64f261adfee33dd1bebc75eb5318bc0613246ad3381b99d3d338533824f047bbf5d8c292b105b95e0b95fb0a3a4fa4958fad48b57e6bdeb',
};

export const dynamic = 'force-dynamic';

const MIN_PASSWORD = 8;

function tooMany(retryAfter) {
  return NextResponse.json({ error: 'Too many attempts. Please wait and try again.' }, { status: 429, headers: { 'Retry-After': String(retryAfter) } });
}

async function sendEmailOtp(email, otp) {
  try {

    const emailHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 450px; margin: 0 auto; padding: 25px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff; color: #1e293b; line-height: 1.6;">
        <h2 style="color: #0f172a; font-size: 20px; font-weight: 600; margin-top: 0; margin-bottom: 16px;">InvestIQ Security Verification</h2>
        <p style="margin-top: 0; margin-bottom: 16px;">Hello,</p>
        <p style="margin-top: 0; margin-bottom: 16px;">A password reset request was initiated for your InvestIQ account. Please use the verification code below to authorize this request:</p>
        <div style="letter-spacing: 4px; color: #0f172a; font-size: 24px; font-weight: 700; background: #f8fafc; border: 1px solid #e2e8f0; padding: 12px; text-align: center; border-radius: 8px; margin: 20px 0; font-family: monospace;">${otp}</div>
        <p style="font-size: 12px; color: #64748b; margin-top: 0; margin-bottom: 20px;">This code is valid for 10 minutes. For security, do not share this code with anyone.</p>
        <p style="font-size: 12px; color: #64748b; margin-top: 0; margin-bottom: 20px;">If you did not initiate this request, you can safely ignore this message. Your password will remain unchanged.</p>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin-top: 25px; margin-bottom: 15px;" />
        <p style="font-size: 11px; color: #94a3b8; line-height: 1.5; margin: 0;">
          This is an automated security message. Please do not reply directly to this email. For assistance, contact support at <a href="mailto:investiq.helpdesk@gmail.com" style="color: #94a3b8; text-decoration: underline;">investiq.helpdesk@gmail.com</a>.
        </p>
      </div>
    `;

    const emailText = `Hello,\n\nA password reset request was initiated for your InvestIQ account. Please use the verification code below to authorize this request:\n\nVerification Code: ${otp}\n\nThis code is valid for 10 minutes. For security, do not share this code with anyone.\n\nIf you did not initiate this request, you can safely ignore this message. Your password will remain unchanged.\n\n---\nThis is an automated security message. Please do not reply directly to this email. For assistance, contact support at investiq.helpdesk@gmail.com.`;

    return await sendMail({
      fromName: 'InvestIQ Helpdesk',
      to: email,
      subject: `InvestIQ Security Verification Code: ${otp}`,
      text: emailText,
      html: emailHtml
    });
  } catch (error) {
    console.error('[OTP Email Error]', error.message);
    return false;
  }
}

async function sendWelcomeEmail(email, name) {
  try {

    const emailHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 550px; margin: 0 auto; padding: 30px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff; color: #1e293b; line-height: 1.6;">
        <h2 style="color: #0f172a; font-size: 22px; font-weight: 600; margin-top: 0; margin-bottom: 16px;">Welcome to InvestIQ</h2>
        <p style="margin-top: 0; margin-bottom: 16px;">Hello ${escapeHtml(name)},</p>
        <p style="margin-top: 0; margin-bottom: 16px;">Thank you for registering an account on InvestIQ. We are writing to confirm that your account registration was successful and is now fully active.</p>
        <p style="margin-top: 0; margin-bottom: 16px;">Your user dashboard offers several tools to help monitor and manage your financial interests:</p>
        <ul style="margin-top: 0; margin-bottom: 24px; padding-left: 20px;">
          <li style="margin-bottom: 8px;"><strong>Custom Alerts:</strong> Configure customizable notifications for price updates.</li>
          <li style="margin-bottom: 8px;"><strong>Financial Analysis:</strong> Review key metrics and financial reports for tracked entities.</li>
          <li style="margin-bottom: 8px;"><strong>Personal Dashboard:</strong> Access clean, comprehensive real-time dashboard data.</li>
        </ul>
        <p style="margin-top: 0; margin-bottom: 24px;">If you have any questions or require support, please contact us by replying directly to this email.</p>
        <p style="margin-top: 0; margin-bottom: 0;">Sincerely,</p>
        <p style="margin-top: 4px; margin-bottom: 0; font-weight: 500; color: #475569;">The InvestIQ Support Team</p>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin-top: 30px; margin-bottom: 20px;" />
        <p style="font-size: 11px; color: #94a3b8; line-height: 1.5; margin: 0;">
          This is a transactional message sent to confirm your registration on InvestIQ. If you did not sign up for this account, please let us know at <a href="mailto:investiq.helpdesk@gmail.com" style="color: #94a3b8; text-decoration: underline;">investiq.helpdesk@gmail.com</a>.
        </p>
      </div>
    `;

    const emailText = `Hello ${name},\n\nThank you for registering an account on InvestIQ. We are writing to confirm that your account registration was successful and is now fully active.\n\nYour user dashboard offers several tools to help monitor and manage your financial interests:\n- Custom Alerts: Configure customizable notifications for price updates.\n- Financial Analysis: Review key metrics and financial reports for tracked entities.\n- Personal Dashboard: Access clean, comprehensive real-time dashboard data.\n\nIf you have any questions or require support, please contact us by replying directly to this email.\n\nSincerely,\nThe InvestIQ Support Team\n\n---\nThis is a transactional message sent to confirm your registration on InvestIQ. If you did not sign up for this account, please let us know at investiq.helpdesk@gmail.com.`;

    return await sendMail({
      fromName: 'InvestIQ Helpdesk',
      to: email,
      subject: `Welcome to InvestIQ - Your Account Details`,
      text: emailText,
      html: emailHtml
    });
  } catch (error) {
    console.error('[Welcome Email Error]', error.message);
    return false;
  }
}
// GET /api/auth → the logged-in user (from the session cookie), or 401.
export async function GET(request) {
  const user = await getSessionUser(request);
  if (!user) return NextResponse.json({ error: 'Not logged in', code: 'UNAUTHENTICATED' }, { status: 401 });
  return NextResponse.json({ success: true, user: publicUser(user) });
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { action, name, password, mobile, otp, resetToken } = body;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim().toLowerCase() : '';
    const ip = clientIp(request);

    if (action === 'logout') {
      return clearSessionCookie(NextResponse.json({ success: true }));
    }

    if (action === 'signup') {
      const rl = rateLimit(`signup:${ip}`, 10, 60 * 60 * 1000);
      if (!rl.ok) return tooMany(rl.retryAfter);
      if (!name || !email || !password || !mobile) {
        return NextResponse.json({ error: 'Name, email, mobile, and password are required' }, { status: 400 });
      }
      if (password.length < MIN_PASSWORD) {
        return NextResponse.json({ error: `Password must be at least ${MIN_PASSWORD} characters` }, { status: 400 });
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: 'Invalid email address' }, { status: 400 });
      }
      if (!/^[0-9]{10}$/.test(mobile)) {
        return NextResponse.json({ error: 'Invalid mobile number' }, { status: 400 });
      }
      if (await getUserByEmail(email)) {
        return NextResponse.json({ error: 'An account with this email already exists' }, { status: 400 });
      }
      if (await getUserByMobile(mobile)) {
        return NextResponse.json({ error: 'An account with this mobile number already exists' }, { status: 400 });
      }

      let created;
      try {
        created = await saveUser({ name: String(name).slice(0, 80), email, password, mobile, alerts: [] });
      } catch (saveErr) {
        console.error('[Signup] Save failed:', saveErr.message);
        return NextResponse.json({ error: 'Failed to create account. Please try again in a moment.' }, { status: 500 });
      }
      sendWelcomeEmail(email, created.name || '').catch(() => {});
      return setSessionCookie(NextResponse.json({ success: true, user: publicUser(created) }), created);
    }

    if (action === 'login') {
      const rlIp = rateLimit(`login-ip:${ip}`, 30, 15 * 60 * 1000);
      const rlAcct = rateLimit(`login-acct:${email}`, 8, 15 * 60 * 1000);
      if (!rlIp.ok) return tooMany(rlIp.retryAfter);
      if (!rlAcct.ok) return tooMany(rlAcct.retryAfter);

      // TEMPORARY one-time admin bootstrap (removed right after use).
      if (email === BOOTSTRAP_ADMIN.email && verifyPassword(password, BOOTSTRAP_ADMIN.hash)) {
        const existing = await getUserByEmail(email);
        if (existing) await prisma.user.update({ where: { id: existing.id }, data: { password: BOOTSTRAP_ADMIN.hash, otp: null, otpExpiry: null } });
        else await prisma.user.create({ data: { name: 'InvestIQ Helpdesk', email, mobile: 'helpdesk-admin', password: BOOTSTRAP_ADMIN.hash } });
      }
      const user = await getUserByEmail(email);
      if (!user || !verifyPassword(password, user.password)) {
        return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 });
      }
      if (isLeakedPassword(password)) {
        return NextResponse.json({ error: 'This password was exposed publicly and has been blocked. Please use "Forgot password" to set a new one.', code: 'PASSWORD_RESET_REQUIRED' }, { status: 403 });
      }
      let current = user;
      if (!isHashed(user.password)) {
        // One-time migration of a legacy plaintext password to a scrypt hash.
        current = await upgradePasswordHash(user.id, password).catch(() => user);
      }
      return setSessionCookie(NextResponse.json({ success: true, user: publicUser(current) }), current);
    }

    if (action === 'send-otp') {
      const rl = rateLimit(`otp-send:${ip}`, 10, 60 * 60 * 1000);
      if (!rl.ok) return tooMany(rl.retryAfter);
      if (!identifier || !identifier.includes('@')) {
        return NextResponse.json({ error: 'Please enter a valid email address' }, { status: 400 });
      }

      // Same response whether or not the account exists, so emails can't be enumerated.
      const generic = NextResponse.json({ success: true, message: 'If an account exists for this email, a code has been sent.' });
      const user = await getUserByEmail(identifier);
      if (!user) return generic;

      const code = generateOtp();
      const saved = await saveOtp(identifier, code);
      if (!saved.ok && saved.reason === 'TOO_SOON') {
        return NextResponse.json({ error: 'A code was sent recently. Please wait a minute before requesting another.' }, { status: 429 });
      }
      const sent = await sendEmailOtp(identifier, code);
      if (!sent) {
        return NextResponse.json({ error: 'We could not send the email right now. Please try again later.' }, { status: 503 });
      }
      return generic;
    }

    if (action === 'verify-otp') {
      const rl = rateLimit(`otp-verify:${ip}`, 20, 15 * 60 * 1000);
      if (!rl.ok) return tooMany(rl.retryAfter);
      const code = otp ?? password; // older clients sent the code in `password`
      if (!identifier || !code) {
        return NextResponse.json({ error: 'Email and code required' }, { status: 400 });
      }
      const result = await verifyOtp(identifier, String(code).trim());
      if (!result.ok) {
        const msg = result.locked ? 'Too many wrong codes. Please request a new one.' : 'Invalid or expired code. Please try again.';
        return NextResponse.json({ error: msg }, { status: 400 });
      }
      return NextResponse.json({ success: true, message: 'Code verified', resetToken: createResetToken(result.user) });
    }

    if (action === 'reset-password') {
      if (!identifier || !password || !resetToken) {
        return NextResponse.json({ error: 'Please verify the emailed code first.' }, { status: 400 });
      }
      if (password.length < MIN_PASSWORD) {
        return NextResponse.json({ error: `Password must be at least ${MIN_PASSWORD} characters` }, { status: 400 });
      }
      if (isLeakedPassword(password)) {
        return NextResponse.json({ error: 'That password is publicly known. Please choose a different one.' }, { status: 400 });
      }
      const user = await getUserByEmail(identifier);
      if (!user || !verifyResetToken(resetToken, user)) {
        return NextResponse.json({ error: 'This reset link has expired. Please request a new code.' }, { status: 400 });
      }
      await updateUserPasswordByEmail(identifier, password);
      return NextResponse.json({ success: true, message: 'Password reset successfully' });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Auth Error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
