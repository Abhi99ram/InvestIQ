import { NextResponse } from 'next/server';
import { checkMail } from '../../../../lib/mailer';
import { clientIp, rateLimit } from '../../../../lib/rateLimit';

export const dynamic = 'force-dynamic';

// Reports whether the site can log in to Gmail (no email is sent, no secret is returned).
export async function GET(request) {
  if (!rateLimit(`mail-health:${clientIp(request)}`, 10, 60 * 60 * 1000).ok) {
    return NextResponse.json({ error: 'Too many checks' }, { status: 429 });
  }
  return NextResponse.json(await checkMail());
}
