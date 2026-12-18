// Portfolio risk simulator: pure maths, no I/O (the API route fetches data and calls these).
//
// Model, in plain terms
//   • Every price series is converted into the investor's currency month by month, so currency
//     swings are part of the risk, not an afterthought.
//   • Expected return (CAPM): local risk-free + shrunk beta × equity risk premium. Commodities and
//     crypto get no risk premium (cash-like expected return, full volatility). Foreign assets add the
//     interest-rate gap between the two currencies (what forward FX rates price in).
//   • Risk: up to 10 years of monthly returns → volatility + correlations, shrunk toward a constant
//     correlation and repaired to be a valid covariance matrix.
//   • Simulation: 10,000 monthly paths with fat tails (multivariate Student-t, df 5, shared shock so
//     assets crash together) and a 2%-per-month crash regime (higher vol, correlations → 0.8,
//     negative drift). Normal-month drift is raised so the long-run expected return is unchanged:
//     crashes add downside skew without silently lowering the return assumption.
//   • Annual rebalancing back to the starting weights.
//   • Stress tests replay what the actual holdings (or beta × their index) did in real crises.

export const MONTHS_PER_YEAR = 12;
const CRASH_PROB = 0.02;
const CRASH_VOL_MULT = 1.5;
const CRASH_DRIFT_SIGMAS = 1.5;
const CRASH_CORR = 0.8;
const T_DF = 5;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Yahoo stamps monthly bars at local midnight on the 1st, which is the previous day in UTC for Asian
// markets (India: 18:30 UTC on the last day of the prior month). Shifting by 14 hours puts every
// exchange from UTC−5 to UTC+13 into the right month.
export const monthKey = (d) => new Date(new Date(d).getTime() + 14 * 3600 * 1000).toISOString().slice(0, 7);

// ── Series helpers ───────────────────────────────────────────────────────────

/** Map of 'YYYY-MM' → last close in that month (prefers dividend-adjusted close). */
export function monthlySeries(quotes = []) {
  const out = new Map();
  for (const q of quotes) {
    const px = isNum(q?.adjclose) && q.adjclose > 0 ? q.adjclose : q?.close;
    if (!q?.date || !isNum(px) || px <= 0) continue;
    out.set(monthKey(q.date), px);
  }
  return out;
}

/** Multiply a local-currency series by an FX series (local→target); falls back to a constant rate. */
export function convertSeries(series, fxSeries, fallbackRate = 1) {
  if (!fxSeries) {
    if (fallbackRate === 1) return series;
    return new Map([...series].map(([k, v]) => [k, v * fallbackRate]));
  }
  const out = new Map();
  for (const [k, v] of series) {
    const fx = fxSeries.get(k);
    if (isNum(fx) && fx > 0) out.set(k, v * fx);
  }
  return out;
}

/** Monthly log returns keyed by the month in which they end. */
export function logReturns(series) {
  const keys = [...series.keys()].sort();
  const out = new Map();
  for (let i = 1; i < keys.length; i++) {
    const a = series.get(keys[i - 1]);
    const b = series.get(keys[i]);
    if (a > 0 && b > 0) out.set(keys[i], Math.log(b / a));
  }
  return out;
}

const lastN = (map, n) => {
  const keys = [...map.keys()].sort().slice(-n);
  return new Map(keys.map(k => [k, map.get(k)]));
};

function stats(values) {
  const n = values.length;
  if (n < 2) return { mean: null, sd: null };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const v = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  return { mean, sd: Math.sqrt(v) };
}

function pairStats(a, b) {
  const xs = [], ys = [];
  for (const [k, x] of a) {
    const y = b.get(k);
    if (isNum(y)) { xs.push(x); ys.push(y); }
  }
  const n = xs.length;
  if (n < 3) return { n, cov: null, corr: null };
  const mx = xs.reduce((s, x) => s + x, 0) / n;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  return { n, cov: sxy / (n - 1), varY: syy / (n - 1), corr: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null };
}

/** Beta of `asset` against `bench` (monthly log returns), Blume-shrunk toward 1 and clamped. */
export function estimateBeta(asset, bench, { lookback = 60, minObs = 24, fallback = 1 } = {}) {
  const p = pairStats(lastN(asset, lookback), bench);
  const raw = p.n >= minObs && p.varY > 0 ? p.cov / p.varY : fallback;
  return { raw, adjusted: clamp(0.67 * raw + 0.33, 0.3, 2), observations: p.n };
}

// ── Linear algebra (small symmetric matrices) ───────────────────────────────

/** Jacobi eigen-decomposition of a symmetric matrix. */
export function symmetricEigen(A) {
  const n = A.length;
  const a = A.map(r => r.slice());
  const V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] ** 2;
    if (off < 1e-18) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-15) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((r, i) => r[i]), vectors: V };
}

/** Nearest valid correlation matrix: clip negative eigenvalues, then rescale the diagonal to 1. */
export function repairCorrelation(C) {
  const n = C.length;
  const { values, vectors } = symmetricEigen(C);
  const lam = values.map(v => Math.max(v, 1e-6));
  const R = Array.from({ length: n }, () => Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      let s = 0;
      for (let k = 0; k < n; k++) s += vectors[i][k] * lam[k] * vectors[j][k];
      R[i][j] = s;
    }
  }
  const d = R.map((r, i) => Math.sqrt(r[i]));
  return R.map((r, i) => r.map((v, j) => (i === j ? 1 : v / (d[i] * d[j]))));
}

export function cholesky(M) {
  const n = M.length;
  const L = Array.from({ length: n }, () => Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = M[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      L[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-12)) : s / L[j][j];
    }
  }
  return L;
}

// ── Risk inputs ──────────────────────────────────────────────────────────────

/**
 * assets: [{ returns: Map(month → log return in target currency), kind: 'equity'|'commodity'|'crypto' }]
 * Returns monthly vols, a valid correlation matrix and metadata.
 */
export function buildRiskModel(assets, { lookback = 120, minObs = 12, minPairObs = 24, shrink = 0.25 } = {}) {
  const n = assets.length;
  const recent = assets.map(a => lastN(a.returns, lookback));
  const defaultVol = { equity: 0.3, commodity: 0.2, crypto: 0.8 };

  const vols = recent.map((r, i) => {
    const s = stats([...r.values()]);
    const limited = r.size < minObs || !isNum(s.sd);
    return { monthly: limited ? defaultVol[assets[i].kind] / Math.sqrt(12) : s.sd, observations: r.size, limited };
  });

  const defaultCorr = (i, j) => {
    const a = assets[i].kind, b = assets[j].kind;
    if (a === 'equity' && b === 'equity') return 0.4;
    if (a === b) return 0.5;
    return 0.1;
  };

  let sample = Array.from({ length: n }, () => Array(n).fill(0));
  const offDiag = [];
  for (let i = 0; i < n; i++) {
    sample[i][i] = 1;
    for (let j = i + 1; j < n; j++) {
      const p = pairStats(recent[i], recent[j]);
      const c = p.n >= minPairObs && isNum(p.corr) ? p.corr : defaultCorr(i, j);
      sample[i][j] = sample[j][i] = c;
      offDiag.push(c);
    }
  }
  // Shrink toward the average correlation: sample correlations from ~10 years of monthly data are noisy.
  const avg = offDiag.length ? offDiag.reduce((a, b) => a + b, 0) / offDiag.length : 0;
  const shrunk = sample.map((r, i) => r.map((v, j) => (i === j ? 1 : (1 - shrink) * v + shrink * avg)));
  const corr = n > 1 ? repairCorrelation(shrunk) : [[1]];
  return { vols, corr };
}

/** Crisis correlation: risky assets move together (0.8); keeps the calm-period sign for hedges. */
export function crisisCorrelation(corr, kinds) {
  const n = corr.length;
  const C = corr.map((r, i) => r.map((v, j) => {
    if (i === j) return 1;
    const risky = kinds[i] !== 'commodity' && kinds[j] !== 'commodity';
    return risky ? Math.max(v, CRASH_CORR) : v;
  }));
  return n > 1 ? repairCorrelation(C) : [[1]];
}

// ── Monte Carlo ──────────────────────────────────────────────────────────────

/** Small, fast seeded RNG (mulberry32) so a given portfolio gives repeatable results. */
export function makeRng(seed = 42) {
  let s = seed >>> 0;
  const uniform = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  const normal = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0, v = 0;
    while (u === 0) u = uniform();
    while (v === 0) v = uniform();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
  return { uniform, normal };
}

export function seedFrom(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * sorted.length)))];

/**
 * Simulate portfolio value paths.
 * expectedAnnual[i]: expected (mean) annual return of asset i in the target currency.
 * Returns sorted terminal values, per-year snapshot quantiles and the 1-year (or horizon) distribution.
 */
export function simulatePortfolio({ weights, expectedAnnual, volsMonthly, corr, kinds, startValue, years, paths = 10000, seed = 42 }) {
  const n = weights.length;
  const steps = Math.max(1, Math.round(years * MONTHS_PER_YEAR));
  const dt = (years * MONTHS_PER_YEAR) / steps; // < 1 only for horizons under a month
  const L = cholesky(corr);
  const Lc = cholesky(crisisCorrelation(corr, kinds));
  const tScale = Math.sqrt((T_DF - 2) / T_DF); // unit-variance Student-t

  // Per-asset drifts for calm and crash months, chosen so E[monthly gross return] = (1 + R)^(1/12).
  const calmDrift = [], crashDrift = [], sd = [], crashSd = [];
  for (let i = 0; i < n; i++) {
    const s = volsMonthly[i] * Math.sqrt(dt);
    const sc = s * CRASH_VOL_MULT;
    const lnG = Math.log(1 + expectedAnnual[i]) * dt / MONTHS_PER_YEAR;
    const shift = kinds[i] === 'commodity' ? 0 : CRASH_DRIFT_SIGMAS * s;
    const dc = lnG - shift - sc * sc / 2;
    const crashGross = Math.exp(dc + sc * sc / 2);
    const calmGross = Math.max((Math.exp(lnG) - CRASH_PROB * crashGross) / (1 - CRASH_PROB), 1e-6);
    calmDrift.push(Math.log(calmGross) - s * s / 2);
    crashDrift.push(dc);
    sd.push(s);
    crashSd.push(sc);
  }

  const snapshotSteps = [];
  for (let y = 1; y < Math.ceil(years); y++) snapshotSteps.push(y * MONTHS_PER_YEAR);
  snapshotSteps.push(steps);
  const oneYearStep = Math.min(MONTHS_PER_YEAR, steps);
  const snaps = snapshotSteps.map(() => new Float64Array(paths));
  const oneYear = new Float64Array(paths);
  const terminal = new Float64Array(paths);

  const rng = makeRng(seed);
  const z = new Float64Array(n);
  const vals = new Float64Array(n);
  for (let p = 0; p < paths; p++) {
    for (let i = 0; i < n; i++) vals[i] = startValue * weights[i];
    let snapIdx = 0;
    for (let t = 1; t <= steps; t++) {
      const crash = rng.uniform() < CRASH_PROB;
      const M = crash ? Lc : L;
      // Shared chi-square mixing → multivariate t: big shocks hit all holdings in the same month.
      let chi = 0;
      for (let k = 0; k < T_DF; k++) { const g = rng.normal(); chi += g * g; }
      const mix = tScale * Math.sqrt(T_DF / chi);
      for (let i = 0; i < n; i++) z[i] = rng.normal();
      for (let i = 0; i < n; i++) {
        let e = 0;
        for (let j = 0; j <= i; j++) e += M[i][j] * z[j];
        e = clamp(e * mix, -8, 8);
        const r = crash ? crashDrift[i] + crashSd[i] * e : calmDrift[i] + sd[i] * e;
        vals[i] *= Math.exp(r);
      }
      let total = 0;
      for (let i = 0; i < n; i++) total += vals[i];
      if (t === oneYearStep) oneYear[p] = total;
      if (t === snapshotSteps[snapIdx]) { snaps[snapIdx][p] = total; snapIdx++; }
      if (t % MONTHS_PER_YEAR === 0) for (let i = 0; i < n; i++) vals[i] = total * weights[i]; // annual rebalance
    }
    let total = 0;
    for (let i = 0; i < n; i++) total += vals[i];
    terminal[p] = total;
  }

  terminal.sort();
  oneYear.sort();
  const trajectory = [{ year: 0, p5: startValue, p50: startValue, p90: startValue }];
  snapshotSteps.forEach((st, k) => {
    const s = snaps[k].sort();
    trajectory.push({ year: (st * dt) / MONTHS_PER_YEAR, p5: quantile(s, 0.05), p50: quantile(s, 0.5), p90: quantile(s, 0.9) });
  });
  return { terminal, oneYear, oneYearHorizon: (oneYearStep * dt) / MONTHS_PER_YEAR, trajectory };
}

/** Loss (positive) at the 5th percentile and the average of the worst 5%. */
export function tailRisk(sortedValues, startValue) {
  const k = Math.max(1, Math.floor(0.05 * sortedValues.length));
  let tail = 0;
  for (let i = 0; i < k; i++) tail += sortedValues[i];
  return {
    var95: Math.max(startValue - quantile(sortedValues, 0.05), 0),
    cvar95: Math.max(startValue - tail / k, 0),
  };
}

export function shareBelow(sortedValues, threshold) {
  let lo = 0, hi = sortedValues.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sortedValues[mid] < threshold) lo = mid + 1; else hi = mid; }
  return lo / sortedValues.length;
}

// ── Historical stress tests ──────────────────────────────────────────────────

export const STRESS_SCENARIOS = [
  { name: '2008 Global Financial Crisis', from: '2007-12', to: '2009-02' },
  { name: '2020 Covid crash', from: '2020-01', to: '2020-03' },
  { name: '2022 rate shock', from: '2021-12', to: '2022-09' },
];

/**
 * holdings: [{ weight, series: Map (target-currency prices), proxy: Map|null, beta }]
 * Uses each holding's own history when it covers the window, else beta × its index.
 */
export function stressTest(holdings, scenarios = STRESS_SCENARIOS) {
  return scenarios.map(sc => {
    let ret = 0, covered = 0, actual = 0;
    for (const h of holdings) {
      const own = windowReturn(h.series, sc.from, sc.to);
      if (isNum(own)) { ret += h.weight * own; covered += h.weight; actual += h.weight; continue; }
      const px = h.proxy ? windowReturn(h.proxy, sc.from, sc.to) : null;
      if (isNum(px)) { ret += h.weight * clamp(h.beta * px, -0.95, 3); covered += h.weight; }
    }
    if (covered < 0.5) return { name: sc.name, available: false };
    const r = ret / covered; // scale up to the whole portfolio
    return {
      name: sc.name,
      available: true,
      portfolioReturn: r,
      dropPct: -r,
      basis: actual >= covered - 1e-9 ? 'actual prices' : actual > 0 ? 'actual prices + index proxy' : 'index proxy × beta',
      coverage: covered,
    };
  });
}

function priceAt(series, key) {
  if (!series) return null;
  const v = series.get(key);
  if (v > 0) return v;
  // Some series (e.g. futures) skip months: fall back to the previous month.
  const [y, m] = key.split("-").map(Number);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const pv = series.get(prev);
  return pv > 0 ? pv : null;
}

function windowReturn(series, from, to) {
  const a = priceAt(series, from), b = priceAt(series, to);
  return a > 0 && b > 0 ? b / a - 1 : null;
}

// ── Indian capital-gains tax (approximate) ───────────────────────────────────

/**
 * gains split by holding type. Rules (FY2025-26): listed Indian equity — LTCG 12.5% above ₹1.25 lakh
 * after 12 months, STCG 20% before; other assets (foreign shares, gold) — 12.5% after 24 months,
 * otherwise slab rate (assumed 30%).
 */
export function estimateIndianTax({ gainIndianEquity, gainOther, years }) {
  let tax = 0;
  if (gainIndianEquity > 0) tax += years >= 1 ? Math.max(gainIndianEquity - 125000, 0) * 0.125 : gainIndianEquity * 0.2;
  if (gainOther > 0) tax += gainOther * (years >= 2 ? 0.125 : 0.3);
  return tax;
}
