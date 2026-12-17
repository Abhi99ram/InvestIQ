// Server-side authentication: password hashing, signed session cookies, admin checks.
// Uses only Node's crypto module.
import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { prisma } from './prisma';

const SESSION_COOKIE = 'iq_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Admins are decided on the server. Override with ADMIN_EMAILS="a@x.com,b@y.com".
const DEFAULT_ADMINS = ['investiq.helpdesk@gmail.com', 'alapatisubhashchowdary1233@gmail.com'];

function adminList() {
  const env = process.env.ADMIN_EMAILS;
  const list = env ? env.split(',') : DEFAULT_ADMINS;
  return list.map(e => e.trim().toLowerCase()).filter(Boolean);
}

export function isAdminEmail(email) {
  return Boolean(email) && adminList().includes(String(email).toLowerCase());
}

function secret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // Fallback: derive a stable server-only secret from the database URL (never sent to clients).
  if (process.env.DATABASE_URL) {
    return crypto.createHash('sha256').update('investiq-session-v1:' + process.env.DATABASE_URL).digest('hex');
  }
  throw new Error('SESSION_SECRET is not configured');
}

// ── Passwords ────────────────────────────────────────────────────────────────
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function isHashed(stored) {
  return typeof stored === 'string' && stored.startsWith('scrypt$');
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Verifies against a scrypt hash, or a legacy plaintext value (migrated on next login). */
export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || !stored) return false;
  if (!isHashed(stored)) return safeEqual(password, stored);
  const [, saltHex, hashHex] = stored.split('$');
  if (!saltHex || !hashHex) return false;
  const hash = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  const expected = Buffer.from(hashHex, 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

// SHA-256 of passwords that were published in this public repository's history (seed/test
// scripts). Accounts still using them must reset via an emailed code.
const LEAKED_PASSWORD_SHA256 = new Set([
  '768f9a7a81261f4fd6f7b5cb2e49020a603a265293624c1952c987d528df4a45',
  'ef92b778bafe771e89245b89ecbc08a44a4e166c06659911881f383d4473e94f',
]);

export function isLeakedPassword(password) {
  return LEAKED_PASSWORD_SHA256.has(crypto.createHash('sha256').update(String(password)).digest('hex'));
}

/** Short fingerprint of the stored password: changes whenever the password changes, which
 *  invalidates every older session and reset token. */
function passwordVersion(user) {
  return crypto.createHash('sha256').update(String(user.password || '')).digest('hex').slice(0, 16);
}

// ── Signed tokens ────────────────────────────────────────────────────────────
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function unsign(token) {
  if (!token || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  try {
    const expected = crypto.createHmac('sha256', secret()).update(body).digest('base64url');
    if (!safeEqual(sig, expected)) return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

// ── Sessions ─────────────────────────────────────────────────────────────────
export function setSessionCookie(response, user) {
  const token = sign({ typ: 'session', uid: user.id, email: user.email.toLowerCase(), pwv: passwordVersion(user), exp: Date.now() + SESSION_TTL_MS });
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
  return response;
}

export function clearSessionCookie(response) {
  response.cookies.set(SESSION_COOKIE, '', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 0 });
  return response;
}

/** The logged-in user (full DB row) or null. */
export async function getSessionUser(request) {
  const payload = unsign(request.cookies?.get(SESSION_COOKIE)?.value);
  if (!payload || payload.typ !== 'session') return null;
  const user = await prisma.user.findUnique({ where: { id: payload.uid } }).catch(() => null);
  if (!user) return null;
  if (user.email.toLowerCase() !== payload.email) return null;
  if (passwordVersion(user) !== payload.pwv) return null;
  return user;
}

/** Use in route handlers: `const { user, error } = await requireUser(req); if (error) return error;` */
export async function requireUser(request, { admin = false } = {}) {
  const user = await getSessionUser(request);
  if (!user) {
    return { user: null, error: NextResponse.json({ error: 'Please log in again.', code: 'UNAUTHENTICATED' }, { status: 401 }) };
  }
  if (admin && !isAdminEmail(user.email)) {
    return { user, error: NextResponse.json({ error: 'Admin access required' }, { status: 403 }) };
  }
  return { user, error: null };
}

/** Fields that are safe to send to the browser. */
export function publicUser(user) {
  if (!user) return null;
  return { id: user.id, name: user.name, email: user.email, mobile: user.mobile, isAdmin: isAdminEmail(user.email) };
}

// ── Password reset ───────────────────────────────────────────────────────────
export function createResetToken(user) {
  return sign({ typ: 'reset', uid: user.id, email: user.email.toLowerCase(), pwv: passwordVersion(user), exp: Date.now() + RESET_TTL_MS });
}

/** True only for an unexpired token issued for this user's current password (so it is single-use). */
export function verifyResetToken(token, user) {
  const payload = unsign(token);
  if (!payload || payload.typ !== 'reset' || !user) return false;
  return payload.uid === user.id && payload.email === user.email.toLowerCase() && payload.pwv === passwordVersion(user);
}

// ── One-time codes ───────────────────────────────────────────────────────────
export function generateOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

export function hashOtp(otp) {
  return crypto.createHmac('sha256', secret()).update(String(otp)).digest('hex');
}

export function otpMatches(otp, expectedHash) {
  return safeEqual(hashOtp(otp), String(expectedHash || ''));
}

/** Optional shared secret for cron endpoints (Vercel sends `Authorization: Bearer $CRON_SECRET`). */
export function cronAuthorized(request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) return true;
  const header = request.headers.get('authorization') || '';
  const key = new URL(request.url).searchParams.get('key') || '';
  return safeEqual(header, `Bearer ${expected}`) || safeEqual(key, expected);
}
