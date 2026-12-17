// Technical layer: trend, momentum, relative strength and risk (volatility/ATR).
// Every indicator here uses the standard definition (Wilder RSI/ATR, EMA seeded with SMA)
// so numbers match the charts in lib/indicators.js.
import { clamp, isNum, stdev, weightedScore, pct } from './math';

export function calculateEMA(data, period) {
  if (!data || data.length < period) return null;
  const k = 2 / (period + 1);
  let ema = data.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < data.length; i++) ema = (data[i] - ema) * k + ema;
  return ema;
}

export function calculateSMA(data, period) {
  if (!data || data.length < period) return null;
  return data.slice(-period).reduce((a, b) => a + b, 0) / period;
}

/** Wilder's RSI. */
export function calculateRSI(data, period = 14) {
  if (!data || data.length <= period) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = data[i] - data[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  let ag = gains / period, al = losses / period;
  for (let i = period + 1; i < data.length; i++) {
    const d = data[i] - data[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (al === 0) return 100;
  return 100 - 100 / (1 + ag / al);
}

export function calculateMACD(data, fast = 12, slow = 26, signal = 9) {
  if (!data || data.length < slow + signal) return null;
  const emaSeries = (arr, p) => {
    const k = 2 / (p + 1);
    const out = new Array(arr.length).fill(null);
    let e = arr.slice(0, p).reduce((a, b) => a + b, 0) / p;
    out[p - 1] = e;
    for (let i = p; i < arr.length; i++) { e = (arr[i] - e) * k + e; out[i] = e; }
    return out;
  };
  const fe = emaSeries(data, fast);
  const se = emaSeries(data, slow);
  const line = data.map((_, i) => (fe[i] != null && se[i] != null ? fe[i] - se[i] : null)).filter(v => v != null);
  const sig = emaSeries(line, signal);
  const m = line[line.length - 1];
  const s = sig[sig.length - 1];
  return { macd: m, signal: s, histogram: m - s, isBullish: m > s };
}

/** Wilder's Average True Range. bars: [{ high, low, close }] */
export function calculateATR(bars, period = 14) {
  if (!bars || bars.length <= period) return null;
  const tr = [];
  for (let i = 1; i < bars.length; i++) {
    const { high, low } = bars[i];
    const prevClose = bars[i - 1].close;
    if (!isNum(high) || !isNum(low) || !isNum(prevClose)) continue;
    tr.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
  }
  if (tr.length < period) return null;
  let atr = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < tr.length; i++) atr = (atr * (period - 1) + tr[i]) / period;
  return atr;
}

/** Annualised volatility of daily log returns over the last `lookback` sessions. */
export function annualizedVol(closes, lookback = 63) {
  if (!closes || closes.length < lookback + 1) return null;
  const slice = closes.slice(-(lookback + 1));
  const rets = [];
  for (let i = 1; i < slice.length; i++) if (slice[i - 1] > 0 && slice[i] > 0) rets.push(Math.log(slice[i] / slice[i - 1]));
  const sd = stdev(rets);
  return sd == null ? null : sd * Math.sqrt(252);
}

/** Return over `n` sessions ending `skip` sessions ago. */
export function trailingReturn(closes, n, skip = 0) {
  const end = closes.length - 1 - skip;
  const start = end - n;
  if (start < 0 || !(closes[start] > 0)) return null;
  return closes[end] / closes[start] - 1;
}

function maxDrawdown(closes) {
  let peak = -Infinity, mdd = 0;
  for (const c of closes) {
    if (c > peak) peak = c;
    if (peak > 0) mdd = Math.min(mdd, c / peak - 1);
  }
  return mdd;
}

/**
 * bars / benchmarkBars: [{ date, open, high, low, close, volume }] oldest → newest.
 */
export function analyzeTechnicals(bars, benchmarkBars = []) {
  const clean = (bars || []).filter(b => isNum(b.close) && b.close > 0);
  if (clean.length < 60) {
    return {
      error: 'Insufficient data',
      score: null,
      coverage: 0,
      isBullish: false,
      verdict: 'Insufficient data',
      trigger: '⚠️ Fewer than 60 sessions of price history — technical analysis unavailable.',
      bullishCount: 0,
    };
  }

  const closes = clean.map(b => b.close);
  const volumes = clean.map(b => b.volume).filter(isNum);
  const cur = closes[closes.length - 1];

  const ema200 = calculateEMA(closes, 200);
  const ema50 = calculateEMA(closes, 50);
  const rsi14 = calculateRSI(closes, 14);
  const macd = calculateMACD(closes);
  const atr14 = calculateATR(clean, 14);
  const volatility = annualizedVol(closes, 63);

  const ret1m = trailingReturn(closes, 21);
  const ret3m = trailingReturn(closes, 63);
  const ret6m = trailingReturn(closes, 126);
  const ret12m = trailingReturn(closes, 252);
  // 12-1 momentum: last year's return excluding the most recent month (avoids short-term reversal).
  const momentum12_1 = trailingReturn(closes, 231, 21);

  const yearCloses = closes.slice(-252);
  const high52 = Math.max(...yearCloses);
  const low52 = Math.min(...yearCloses);
  const fromHigh = cur / high52 - 1;
  const drawdown1y = maxDrawdown(yearCloses);

  // Relative strength vs the market index over 6 months (3 months if history is short).
  const benchCloses = (benchmarkBars || []).map(b => b.close).filter(c => isNum(c) && c > 0);
  const benchRet6m = trailingReturn(benchCloses, 126);
  const benchRet3m = trailingReturn(benchCloses, 63);
  const relStrength = isNum(ret6m) && isNum(benchRet6m)
    ? ret6m - benchRet6m
    : (isNum(ret3m) && isNum(benchRet3m) ? ret3m - benchRet3m : null);

  const rv5 = volumes.length >= 5 ? volumes.slice(-5).reduce((a, b) => a + b, 0) / 5 : null;
  const rv20 = volumes.length >= 20 ? volumes.slice(-20).reduce((a, b) => a + b, 0) / 20 : null;
  const volumeConfirmed = Boolean(rv5 && rv20 && rv5 > rv20 * 1.1 && isNum(ret1m) && ret1m > 0);

  // ── Component scores in [-1, 1] ─────────────────────────────────────────────
  const trendScore = ema200 != null && ema50 != null
    ? (cur > ema200 ? 0.5 : -0.5) + (ema50 > ema200 ? 0.5 : -0.5)
    : (ema50 != null ? (cur > ema50 ? 0.5 : -0.5) : null);
  const momentumScore = isNum(momentum12_1) ? clamp(momentum12_1 / 0.3)
    : (isNum(ret6m) ? clamp(ret6m / 0.2) : null);
  const rsScore = isNum(relStrength) ? clamp(relStrength / 0.15) : null;
  const macdScore = macd ? clamp(macd.histogram / (cur * 0.01)) * 0.6 + (macd.macd > 0 ? 0.4 : -0.4) : null; // shown, not scored
  // Short-term reversal: last month's losers tend to rebound (documented globally; positive in our India backtest).
  const reversalScore = isNum(ret1m) ? clamp(-ret1m / 0.1) : null;

  // Weights reflect our walk-forward test on 50 Indian/US large caps (2017–2026, see docs/MODEL.md):
  // MACD showed no predictive value and is excluded; momentum and relative strength carry most weight.
  let { score, coverage } = weightedScore([
    { score: trendScore, weight: 0.2 },
    { score: momentumScore, weight: 0.3 },
    { score: rsScore, weight: 0.25 },
    { score: reversalScore, weight: 0.25 },
  ]);

  // RSI overlay: stretched readings temper the score; they are not signals on their own.
  let signal = null;
  if (isNum(rsi14) && score != null) {
    if (rsi14 > 75) { score -= 0.15; signal = 'Overbought'; }
    else if (rsi14 > 70) { score -= 0.05; signal = 'Overbought'; }
    else if (rsi14 < 30) { signal = 'Oversold'; if (trendScore > 0) score += 0.1; }
    score = clamp(score);
  }

  const verdict = score == null ? 'Insufficient data'
    : signal === 'Overbought' && score > 0 ? 'Bullish — Pullback Risk'
    : score > 0.35 ? 'Bullish'
    : score > 0.1 ? 'Mildly Bullish'
    : score > -0.1 ? 'Neutral'
    : score > -0.35 ? 'Mildly Bearish'
    : 'Bearish';

  const bullishCount = [trendScore, momentumScore, rsScore, reversalScore, macdScore]
    .filter(s => isNum(s) && s > 0).length;

  const parts = [];
  if (ema200 != null) parts.push(`price ${pct(cur / ema200 - 1)} vs 200-day EMA`);
  if (ema50 != null && ema200 != null) parts.push(ema50 > ema200 ? '50 EMA above 200 EMA (uptrend)' : '50 EMA below 200 EMA (downtrend)');
  if (isNum(momentum12_1)) parts.push(`12-1M momentum ${pct(momentum12_1)}`);
  if (isNum(relStrength)) parts.push(`${relStrength >= 0 ? 'outperforming' : 'underperforming'} the index by ${pct(Math.abs(relStrength)).replace('+', '')} (6M)`);
  if (isNum(rsi14)) parts.push(`RSI ${rsi14.toFixed(0)}${signal ? ` (${signal.toLowerCase()})` : ''}`);
  const icon = verdict.startsWith('Bullish') || verdict === 'Mildly Bullish' ? '📈' : verdict === 'Neutral' ? '⚖️' : '📉';
  const trigger = `${icon} ${verdict} — ${parts.join('; ')}.`;

  return {
    currentPrice: cur,
    ema200,
    ema50,
    rsi14,
    macd,
    atr14,
    volatility,
    returns: { ret1m, ret3m, ret6m, ret12m, momentum12_1 },
    relStrength,
    high52,
    low52,
    fromHigh,
    drawdown1y,
    volumeConfirmed,
    bullishCount,
    components: { trend: trendScore, momentum: momentumScore, relativeStrength: rsScore, reversal: reversalScore, macd: macdScore },
    trend: trendScore == null ? 'Neutral' : trendScore > 0 ? 'Bullish' : trendScore < 0 ? 'Bearish' : 'Neutral',
    signal,
    verdict,
    score,
    coverage,
    isBullish: score != null && score > 0.1,
    trigger,
    sessions: clean.length,
    lastBarDate: clean[clean.length - 1].date || null,
  };
}
