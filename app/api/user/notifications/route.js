import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireUser } from '../../../../lib/auth';

export const dynamic = 'force-dynamic';

function readAlerts(user) {
  if (Array.isArray(user.alerts)) return user.alerts;
  if (typeof user.alerts === 'string') {
    try { return JSON.parse(user.alerts); } catch { return []; }
  }
  return [];
}

// Triggered alerts for the logged-in user.
export async function GET(request) {
  const { user, error } = await requireUser(request);
  if (error) return error;
  const triggered = readAlerts(user).filter(a => a.triggered === true);
  return NextResponse.json({ count: triggered.length, alerts: triggered });
}

// Mark the logged-in user's triggered alerts as seen.
export async function POST(request) {
  const { user, error } = await requireUser(request);
  if (error) return error;
  try {
    const updated = readAlerts(user).map(a => (a.triggered ? { ...a, triggered: false } : a));
    await prisma.user.update({ where: { id: user.id }, data: { alerts: updated } });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[Notifications]', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
