import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireUser } from '../../../../lib/auth';

export const dynamic = 'force-dynamic';

const MAX_ALERTS = 100;

export async function POST(request) {
  const { user, error } = await requireUser(request);
  if (error) return error;

  try {
    const { alert } = await request.json();
    if (!alert || typeof alert !== 'object') {
      return NextResponse.json({ error: 'Alert details required' }, { status: 400 });
    }

    const symbol = String(alert.symbol || '').trim().toUpperCase().slice(0, 32);
    const targetPrice = Number(alert.targetPrice);
    const direction = ['above', 'below', 'equal'].includes(alert.direction) ? alert.direction : null;
    if (!symbol || !Number.isFinite(targetPrice) || targetPrice <= 0 || !direction) {
      return NextResponse.json({ error: 'Symbol, a positive target price and direction (above/below/equal) are required' }, { status: 400 });
    }

    let current = [];
    if (Array.isArray(user.alerts)) current = user.alerts;
    else if (typeof user.alerts === 'string') {
      try { current = JSON.parse(user.alerts); } catch { current = []; }
    }
    if (current.filter(a => a.active).length >= MAX_ALERTS) {
      return NextResponse.json({ error: `You can have at most ${MAX_ALERTS} active alerts` }, { status: 400 });
    }

    const clean = {
      id: Number(alert.id) || Date.now(),
      symbol,
      targetPrice,
      direction,
      active: true,
      createdAt: new Date().toISOString(),
    };
    current.push(clean);

    await prisma.user.update({ where: { id: user.id }, data: { alerts: current } });
    return NextResponse.json({ success: true, message: 'Alert saved', alerts: current });
  } catch (err) {
    console.error('[Save Alert Error]', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
