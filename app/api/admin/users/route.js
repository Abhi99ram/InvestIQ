import { NextResponse } from 'next/server';
import { getUsers } from '../../../../lib/cloudDB';
import { requireUser } from '../../../../lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const { error } = await requireUser(request, { admin: true });
  if (error) return error;

  try {
    const users = await getUsers();
    // Never send password hashes or one-time codes to the browser.
    const safe = users.map(({ password, otp, otpExpiry, ...rest }) => rest);
    return NextResponse.json({ success: true, users: safe });
  } catch (err) {
    console.error('Admin API Error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
