import { NextResponse } from 'next/server';
import { loadDailyBars, loadBenchmarkBars, benchmarkFor } from '../../../lib/engine/data';
import { resolveCurrency } from '../../../lib/market';
import { backtestTechnical } from '../../../lib/backtest';
import { rateLimit, clientIp } from '../../../lib/rateLimit';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SYMBOL_RE = /^[A-Z0-9^.=\-&]{1,24}$/;
const cache = new Map();
const TTL = 6 * 60 * 60 * 1000;

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const symbol = (searchParams.get('symbol') || '').trim().toUpperCase();
  const years = Math.min(15, Math.max(3, Number(searchParams.get('years')) || 10));
  if (!SYMBOL_RE.test(symbol)) return NextResponse.json({ error: 'A valid symbol is required' }, { status: 400 });

  const key = `${symbol}:${years}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return NextResponse.json(hit.data);

  const rl = rateLimit(`backtest:${clientIp(request)}`, 15, 10 * 60 * 1000);
  if (!rl.ok) return NextResponse.json({ error: `Too many backtests. Try again in ${rl.retryAfter}s.` }, { status: 429 });

  try {
    const benchmark = benchmarkFor(resolveCurrency(symbol));
    const [bars, bench] = await Promise.all([
      loadDailyBars(symbol, years),
      symbol === benchmark ? Promise.resolve([]) : loadBenchmarkBars(benchmark, years),
    ]);
    const result = backtestTechnical(bars, bench);
    if (result.error) return NextResponse.json(result, { status: 422 });
    const data = { symbol, benchmark, years, ...result };
    cache.set(key, { at: Date.now(), data });
    return NextResponse.json(data);
  } catch (err) {
    console.error('[Backtest]', symbol, err.message);
    return NextResponse.json({ error: 'Backtest failed. Please try again.' }, { status: 500 });
  }
}
