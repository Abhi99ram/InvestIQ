import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/auth';
import { loadAnalysisInputs } from '../../../../lib/engine/data';
import { generateTriLayerAnalysis } from '../../../../lib/engine/confluence';
import { logSignal, evaluatePendingSignals } from '../../../../lib/trackRecord';
import { rateLimit } from '../../../../lib/rateLimit';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// A fixed, diversified universe is scored every day so the track record is not biased toward
// whatever stocks users happened to look up.
const UNIVERSE = [
  'RELIANCE.NS', 'TCS.NS', 'INFY.NS', 'HDFCBANK.NS', 'ICICIBANK.NS', 'SBIN.NS', 'ITC.NS', 'HINDUNILVR.NS',
  'LT.NS', 'SUNPHARMA.NS', 'MARUTI.NS', 'TATASTEEL.NS', 'BHARTIARTL.NS', 'NTPC.NS', 'ASIANPAINT.NS', 'BAJFINANCE.NS',
  'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'JPM', 'XOM', 'JNJ', 'KO', 'WMT',
];

async function mapLimit(items, limit, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += limit) {
    out.push(...(await Promise.all(items.slice(i, i + limit).map(fn))));
  }
  return out;
}

// Daily: (1) score the universe and log the signals, (2) fill in forward returns for older signals.
export async function GET(request) {
  if (!cronAuthorized(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  // Backstop when CRON_SECRET is not configured: the job is heavy, so cap how often it can run.
  if (!rateLimit('cron-evaluate', 4, 60 * 60 * 1000).ok) return NextResponse.json({ error: 'Already ran recently' }, { status: 429 });
  const started = Date.now();

  const scoreOne = async (symbol) => {
    try {
      const inputs = await loadAnalysisInputs(symbol);
      const analysis = await generateTriLayerAnalysis(symbol, inputs, { narrative: false });
      return (await logSignal(analysis, { source: 'universe' })) ? null : symbol;
    } catch {
      return symbol;
    }
  };
  // Yahoo throttles bursts from one server, so run a few at a time and retry failures once.
  let failed = (await mapLimit(UNIVERSE, 4, scoreOne)).filter(Boolean);
  if (failed.length) {
    await new Promise(r => setTimeout(r, 1500));
    failed = (await mapLimit(failed, 2, scoreOne)).filter(Boolean);
  }

  let evaluation = null;
  try {
    evaluation = await evaluatePendingSignals();
  } catch (err) {
    evaluation = { error: err.message };
  }

  return NextResponse.json({
    success: true,
    logged: UNIVERSE.length - failed.length,
    universe: UNIVERSE.length,
    failed,
    evaluation,
    ms: Date.now() - started,
  });
}
