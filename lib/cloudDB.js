import { prisma } from './prisma';
import { hashPassword, hashOtp, otpMatches } from './auth';

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_GAP_MS = 60 * 1000;

// ── USERS ────────────────────────────────────────────────────────────────────
export async function getUsers() {
  return await prisma.user.findMany({ orderBy: { createdAt: 'desc' } });
}

export async function saveUser(newUser) {
  const email = newUser.email.toLowerCase();
  const existingEmail = await prisma.user.findUnique({ where: { email } });
  if (existingEmail) throw new Error('Email already registered');

  if (newUser.mobile) {
    const existingMobile = await prisma.user.findUnique({ where: { mobile: newUser.mobile } });
    if (existingMobile) throw new Error('Mobile number already registered');
  }

  return await prisma.user.create({
    data: {
      name: newUser.name || null,
      email,
      password: hashPassword(newUser.password),
      mobile: newUser.mobile || '',
      alerts: newUser.alerts || [],
    },
  });
}

export async function getUserByEmail(email) {
  if (!email) return null;
  const normalized = String(email).trim().toLowerCase();
  const exact = await prisma.user.findUnique({ where: { email: normalized } });
  if (exact) return exact;
  // Older accounts may have been stored with capital letters.
  return await prisma.user.findFirst({ where: { email: { equals: normalized, mode: "insensitive" } } });
}

export async function getUserByMobile(mobile) {
  if (!mobile) return null;
  return await prisma.user.findUnique({ where: { mobile } });
}

/** Stores a scrypt hash of the new password and clears any pending OTP. */
export async function updateUserPasswordByEmail(email, newPassword) {
  if (!email) throw new Error('Email required');
  const user = await getUserByEmail(email);
  if (!user) throw new Error("User not found");
  return await prisma.user.update({
    where: { id: user.id },
    data: { password: hashPassword(newPassword), otp: null, otpExpiry: null },
  });
}

/** Re-hashes a legacy plaintext password after a successful login. */
export async function upgradePasswordHash(userId, plainPassword) {
  return await prisma.user.update({ where: { id: userId }, data: { password: hashPassword(plainPassword) } });
}

// ── OTP ──────────────────────────────────────────────────────────────────────
// The `otp` column holds "<attempts>:<hmac of code>" — the code itself is never stored.
function parseStoredOtp(value) {
  if (!value || !value.includes(':')) return null;
  const [attempts, hash] = value.split(':');
  return { attempts: Number(attempts) || 0, hash };
}

/** Returns { ok: false, reason: 'TOO_SOON' } if a code was sent less than a minute ago. */
export async function saveOtp(email, otp) {
  const user = await getUserByEmail(email);
  if (!user) return { ok: false, reason: 'NO_USER' };
  if (user.otpExpiry && user.otpExpiry.getTime() - OTP_TTL_MS + OTP_RESEND_GAP_MS > Date.now()) {
    return { ok: false, reason: 'TOO_SOON' };
  }
  await prisma.user.update({
    where: { id: user.id },
    data: { otp: `0:${hashOtp(otp)}`, otpExpiry: new Date(Date.now() + OTP_TTL_MS) },
  });
  return { ok: true };
}

/** Checks a code; wrong guesses count toward a limit, after which the code is destroyed. */
export async function verifyOtp(email, otp) {
  const user = await getUserByEmail(email);
  if (!user) return { ok: false, user: null };
  const stored = parseStoredOtp(user.otp);
  if (!stored || !user.otpExpiry || new Date() > user.otpExpiry) return { ok: false, user };

  if (!otpMatches(otp, stored.hash)) {
    const attempts = stored.attempts + 1;
    await prisma.user.update({
      where: { id: user.id },
      data: attempts >= MAX_OTP_ATTEMPTS ? { otp: null, otpExpiry: null } : { otp: `${attempts}:${stored.hash}` },
    });
    return { ok: false, user, locked: attempts >= MAX_OTP_ATTEMPTS };
  }

  await prisma.user.update({ where: { id: user.id }, data: { otp: null, otpExpiry: null } });
  return { ok: true, user };
}
