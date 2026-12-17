import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SESSION_SECRET ||= 'test-secret-only-for-unit-tests';
const auth = await import('../lib/auth.js');

test('passwords are hashed with scrypt and verified; legacy plaintext still verifies', () => {
  const h = auth.hashPassword('correct horse battery');
  assert.ok(auth.isHashed(h));
  assert.ok(auth.verifyPassword('correct horse battery', h));
  assert.ok(!auth.verifyPassword('wrong', h));
  assert.ok(auth.verifyPassword('legacy-pass', 'legacy-pass'));
  assert.ok(!auth.verifyPassword('legacy-pas', 'legacy-pass'));
});

test('known leaked passwords are refused', () => {
  assert.ok(auth.isLeakedPassword('password123'));
  assert.ok(!auth.isLeakedPassword('a-fresh-unique-passphrase'));
});

test('reset tokens are bound to the user and to the current password', () => {
  const user = { email: 'a@example.com', password: auth.hashPassword('old-password') };
  const token = auth.createResetToken(user);
  assert.ok(auth.verifyResetToken(token, user));
  assert.ok(!auth.verifyResetToken(token, { ...user, email: 'b@example.com' }));
  assert.ok(!auth.verifyResetToken(token, { ...user, password: auth.hashPassword('new-password') }));
  assert.ok(!auth.verifyResetToken(token.slice(0, -2) + 'xx', user));
  assert.ok(!auth.verifyResetToken('garbage', user));
});

test('OTPs are 6 digits and stored hashed', () => {
  const otp = auth.generateOtp();
  assert.match(otp, /^\d{6}$/);
  const h = auth.hashOtp(otp);
  assert.ok(!h.includes(otp));
  assert.ok(auth.otpMatches(otp, h));
  assert.ok(!auth.otpMatches('000000' === otp ? '111111' : '000000', h));
});
