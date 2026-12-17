// Walk-forward backtest of the price-trend (technical) layer.
//
// At each month-end we run analyzeTechnicals() on ONLY the bars available up to that day
// (no look-ahead), record the score, then measure what happened over the next 1 and 3 months.
// We also simulate a simple rule — hold the stock while the score is positive, otherwise cash —
// against buy-and-hold, net of a 0.1% cost per switch.
//
// Limits (shown to users): fundamentals and news can't be replayed point-in-time with free data,
// so only the technical layer is tested; one stock's history is a small sample.
import { analyzeTechnicals } from './engine/technical';
import { isNum } from './engine/math';

const STEP = 21; // ~1 month of sessions
const WARMUP = 252; // need a year of history before the first signal
const COST = 0.001; // per switch in/out

const BANDS = [
  { label: 'Bullish (> 0.35)', lo: 0.35, hi: Infinity },
  { label: 'Mildly bullish (0.1 – 0.35)', lo: 0.1, hi: 0.35 },
  { label: 'Neutral (−0.1 – 0.1)', lo: -0.1, hi: 0.1 },
  { label: 'Mildly bearish (−0.35 – −0.1)', lo: -0.35, hi: -0.1 },
  { label: 'Bearish (< −0.35)', lo: -Infinity, hi: -0.35 },
];

function summarize(values) {
  const v = values.filter(isNum);
  if (!v.length) return { n: 0 };
  const avg = v.reduce((a, b) => a + b, 0) / v.length;
  return { n: v.length, avg, positive: v.filter(x => x > 0).length / v.length };
}

function maxDrawdown(equity) {
  let peak = -Infinity, mdd = 0;
  for (const e of equity) { peak = Math.max(peak, e); mdd = Math.min(mdd, e / peak - 1); }
  return mdd;
}

export function backtestTechnical(bars, benchmarkBars = []) {
  const clean = bars.filter(b => isNum(b.close) && b.close > 0);
  if (clean.length < WARMUP + STEP * 6) {
    return { error: `Need at least ${WARMUP + STEP * 6} trading days of history; found ${clean.length}.` };
  }
  const bench = benchmarkBars.filter(b => isNum(b.close) && b.close > 0);

  const points = [];
  let bi = -1;
  for (let i = WARMUP; i < clean.length; i += STEP) {
    const day = clean[i].date.slice(0, 10);
    while (bi + 1 < bench.length && bench[bi + 1].date.slice(0, 10) <= day) bi++;
    const t = analyzeTechnicals(clean.slice(0, i + 1), bi >= 0 ? bench.slice(0, bi + 1) : []);
    if (!isNum(t.score)) continue;
    const fwd = (h) => (clean[i + h] ? clean[i + h].close / clean[i].close - 1 : null);
    const benchFwd = (h) => {
      if (bi < 0) return null;
      const target = clean[i + h]?.date.slice(0, 10);
      if (!target) return null;
      let j = bi;
      while (j + 1 < bench.length && bench[j + 1].date.slice(0, 10) <= target) j++;
      return j > bi ? bench[j].close / bench[bi].close - 1 : null;
    };
    points.push({ date: day, score: t.score, r1: fwd(STEP), r3: fwd(STEP * 3), b1: benchFwd(STEP), b3: benchFwd(STEP * 3) });
  }

  const bands = BANDS.map(b => {
    const g = points.filter(p => p.score > b.lo && p.score <= b.hi);
    return {
      band: b.label,
      ...{ n: g.length },
      next1m: summarize(g.map(p => p.r1)),
      next3m: summarize(g.map(p => p.r3)),
      excess3m: summarize(g.filter(p => isNum(p.b3) && isNum(p.r3)).map(p => p.r3 - p.b3)),
    };
  });

  // Strategy: in the stock for the next month when score > 0.1, else cash.
  let strat = 1, hold = 1, inMarket = false, switches = 0, months = 0, invested = 0;
  const stratCurve = [1], holdCurve = [1];
  for (const p of points) {
    if (!isNum(p.r1)) continue;
    const want = p.score > 0.1;
    if (want !== inMarket) { switches++; strat *= 1 - COST; inMarket = want; }
    if (inMarket) { strat *= 1 + p.r1; invested++; }
    hold *= 1 + p.r1;
    months++;
    stratCurve.push(strat);
    holdCurve.push(hold);
  }
  const years = months / 12;
  const cagr = (v) => (years > 0 ? v ** (1 / years) - 1 : null);

  // Does a higher score line up with better 3-month returns? (rank correlation)
  const paired = points.filter(p => isNum(p.r3));
  const rank = (arr) => {
    const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const r = new Array(arr.length);
    idx.forEach(([, i], k) => { r[i] = k; });
    return r;
  };
  let spearman = null;
  if (paired.length > 10) {
    const rs = rank(paired.map(p => p.score)), rr = rank(paired.map(p => p.r3));
    const n = paired.length;
    const d2 = rs.reduce((s, v, i) => s + (v - rr[i]) ** 2, 0);
    spearman = 1 - (6 * d2) / (n * (n * n - 1));
  }

  return {
    from: points[0]?.date,
    to: points[points.length - 1]?.date,
    observations: points.length,
    bands,
    scoreReturnCorrelation: spearman,
    strategy: {
      rule: 'Hold while the price-trend score is above 0.1, otherwise cash (0.1% cost per switch)',
      totalReturn: strat - 1,
      cagr: cagr(strat),
      maxDrawdown: maxDrawdown(stratCurve),
      timeInMarket: months ? invested / months : null,
      switches,
    },
    buyAndHold: { totalReturn: hold - 1, cagr: cagr(hold), maxDrawdown: maxDrawdown(holdCurve) },
    caveats: [
      'Tests only the price-trend layer; fundamentals and news cannot be replayed point-in-time with free data.',
      'A single stock is a small sample — treat results as a sanity check, not proof.',
      'Past behaviour does not guarantee future results.',
    ],
  };
}
