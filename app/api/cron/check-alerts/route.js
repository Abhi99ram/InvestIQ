import { NextResponse } from 'next/server';
import YahooFinance from 'yahoo-finance2';
import { prisma } from '../../../../lib/prisma';
import { cronAuthorized } from '../../../../lib/auth';
import { sendMail } from '../../../../lib/mailer';
import { emailLayout, p, box, MAIL_HEADERS } from '../../../../lib/emailTemplates';
import { formatPrice, resolveCurrency } from '../../../../lib/market';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const EQUAL_TOLERANCE = 0.0025; // "equal" alerts fire within ±0.25% of the target

function conditionMet(alert, price) {
  if (alert.direction === 'above') return price >= alert.targetPrice;
  if (alert.direction === 'below') return price <= alert.targetPrice;
  if (alert.direction === 'equal') return Math.abs(price - alert.targetPrice) / alert.targetPrice <= EQUAL_TOLERANCE;
  return false;
}

async function sendAlertEmail(user, alert, price, currency) {
  const target = formatPrice(alert.targetPrice, currency);
  const now = formatPrice(price, currency);
  const isGain = alert.direction === 'above';
  return sendMail({
    fromName: 'InvestIQ Alerts',
    to: user.email,
    subject: `InvestIQ Alert: ${alert.symbol} is ${now}`,
    text: `Hello ${user.name || 'Investor'},\n\nYour price alert for ${alert.symbol} has been triggered.\nCondition: price ${alert.direction} ${target}\nCurrent price: ${now}\n\nManage alerts from your InvestIQ watchlist.`,
    html: emailLayout({
      title: 'InvestIQ Price Alert Triggered',
      accent: isGain ? '#16a34a' : '#dc2626',
      bodyHtml: p(`Hello ${user.name || 'Investor'},`) + p(`Your price alert for ${alert.symbol} has been triggered.`)
        + box([`Condition: price ${alert.direction} ${target}`, `Current market price: ${now}`])
        + p('Log in to InvestIQ to review the stock or manage your alerts.'),
      footer: 'You receive this because you set a price alert on InvestIQ. Delete the alert or close your account to stop these emails.',
    }),
    headers: MAIL_HEADERS,
  });
}

export async function GET(request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const stats = { usersWithAlerts: 0, symbols: 0, pricesFetched: 0, triggered: 0, emailsSent: 0, errors: 0 };
  try {
    const users = await prisma.user.findMany({ select: { id: true, name: true, email: true, alerts: true } });

    const symbols = new Set();
    const entries = [];
    for (const user of users) {
      let alerts = [];
      if (Array.isArray(user.alerts)) alerts = user.alerts;
      else if (typeof user.alerts === 'string') { try { alerts = JSON.parse(user.alerts); } catch { alerts = []; } }
      const active = alerts.filter(a => a.active && a.symbol && Number(a.targetPrice) > 0);
      if (active.length) {
        active.forEach(a => symbols.add(a.symbol));
        entries.push({ user, alerts, active });
      }
    }
    stats.usersWithAlerts = entries.length;
    stats.symbols = symbols.size;
    if (!symbols.size) return NextResponse.json({ success: true, message: 'No active alerts', stats });

    const prices = {};
    const list = Array.from(symbols);
    // Batch quotes in groups of 40 to stay within Yahoo limits.
    for (let i = 0; i < list.length; i += 40) {
      const batch = list.slice(i, i + 40);
      try {
        const res = await yahooFinance.quote(batch);
        for (const q of [].concat(res || [])) {
          if (q?.symbol && q.regularMarketPrice > 0) prices[q.symbol] = { price: q.regularMarketPrice, currency: q.currency };
        }
      } catch {
        stats.errors++;
      }
    }
    stats.pricesFetched = Object.keys(prices).length;

    for (const { user, alerts, active } of entries) {
      let changed = false;
      for (const alert of active) {
        const quote = prices[alert.symbol];
        if (!quote) continue;
        alert.targetPrice = Number(alert.targetPrice);
        if (!conditionMet(alert, quote.price)) continue;
        stats.triggered++;
        const sent = await sendAlertEmail(user, alert, quote.price, resolveCurrency(alert.symbol, quote.currency));
        if (sent) stats.emailsSent++;
        const idx = alerts.findIndex(a => a.id === alert.id);
        if (idx > -1) {
          alerts[idx] = { ...alerts[idx], active: false, triggered: true, triggeredTime: Date.now(), triggeredPrice: quote.price };
          changed = true;
        }
      }
      if (changed) await prisma.user.update({ where: { id: user.id }, data: { alerts } });
    }

    return NextResponse.json({ success: true, stats });
  } catch (err) {
    console.error('[Cron check-alerts]', err);
    return NextResponse.json({ error: 'Internal server error', stats }, { status: 500 });
  }
}
