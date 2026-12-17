import { NextResponse, after } from 'next/server';
import { generateTriLayerAnalysis } from '../../../lib/engine/confluence';
import { loadAnalysisInputs } from '../../../lib/engine/data';
import { rateLimit, clientIp } from '../../../lib/rateLimit';
import { logSignal } from '../../../lib/trackRecord';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SYMBOL_RE = /^[A-Z0-9^.=\-&]{1,24}$/;

async function fetchHeadlines(origin, symbol) {
  try {
    const res = await fetch(`${origin}/api/news?symbol=${encodeURIComponent(symbol)}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.news || []).slice(0, 12);
  } catch {
    return [];
  }
}

export async function GET(request) {
  const { searchParams, origin } = new URL(request.url);
  const symbol = (searchParams.get('symbol') || '').trim().toUpperCase();
  if (!symbol || !SYMBOL_RE.test(symbol)) return NextResponse.json({ error: 'A valid symbol is required' }, { status: 400 });

  const rl = rateLimit(`analyze:${clientIp(request)}`, 40, 10 * 60 * 1000);
  if (!rl.ok) return NextResponse.json({ error: `Too many analyses. Try again in ${rl.retryAfter}s.` }, { status: 429 });

  try {
    const [inputs, news] = await Promise.all([loadAnalysisInputs(symbol), fetchHeadlines(origin, symbol)]);
    if (!inputs.bars.length && inputs.fundamentals.currentPrice == null) {
      return NextResponse.json({ error: `No market data found for ${symbol}` }, { status: 404 });
    }
    const analysis = await generateTriLayerAnalysis(symbol, inputs, { narrative: true, news });
    // Record the signal for the public track record without delaying the response.
    after(() => logSignal(analysis, { source: 'user' }));
    return NextResponse.json(analysis);
  } catch (err) {
    console.error('[Analyze]', symbol, err.message);
    return NextResponse.json({ error: 'Analysis failed. Please try again.' }, { status: 500 });
  }
}
