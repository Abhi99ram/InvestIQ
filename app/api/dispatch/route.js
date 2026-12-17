import { NextResponse } from 'next/server';
import { generateTriLayerAnalysis } from '../../../lib/engine/confluence';
import { loadAnalysisInputs } from '../../../lib/engine/data';
import { dispatchNotifications } from '../../../lib/engine/dispatch';
import { rateLimit, clientIp } from '../../../lib/rateLimit';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MAX_SYMBOLS = 15;

// Watchlist scanner: runs the same engine as the Analysis page (without the AI narrative)
// and reports symbols that currently rate HIGH CONVICTION BUY.
export async function POST(request) {
  const rl = rateLimit(`dispatch:${clientIp(request)}`, 12, 10 * 60 * 1000);
  if (!rl.ok) return NextResponse.json({ success: true, alerts: [], throttled: true });

  try {
    const { symbols } = await request.json();
    if (!Array.isArray(symbols)) return NextResponse.json({ error: 'symbols array required' }, { status: 400 });

    const list = [...new Set(symbols.map(s => String(s).trim().toUpperCase()).filter(Boolean))].slice(0, MAX_SYMBOLS);
    const alerts = [];
    for (const symbol of list) {
      try {
        const inputs = await loadAnalysisInputs(symbol);
        const analysis = await generateTriLayerAnalysis(symbol, inputs, { narrative: false });
        const result = await dispatchNotifications(analysis);
        if (result.dispatched) alerts.push({ symbol, confidence: analysis.confidenceScore, signal: analysis.signal, ...result });
      } catch (err) {
        console.error(`[Dispatch] ${symbol}:`, err.message);
      }
    }
    return NextResponse.json({ success: true, alerts, scanned: list.length });
  } catch (err) {
    return NextResponse.json({ error: 'Scan failed' }, { status: 500 });
  }
}
