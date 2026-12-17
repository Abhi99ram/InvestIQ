// Small numeric helpers shared by the analysis engine.

export const clamp = (x, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, x));

export const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

/** Average of the finite values; null when there are none. */
export function mean(values) {
  const v = values.filter(isNum);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

export function stdev(values) {
  const v = values.filter(isNum);
  if (v.length < 2) return null;
  const m = mean(v);
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
}

/**
 * Weighted average over the parts that are available.
 * parts: [{ score: number|null, weight: number }]
 * Returns { score, coverage } where coverage = share of total weight that had data.
 */
export function weightedScore(parts) {
  const total = parts.reduce((s, p) => s + p.weight, 0);
  const avail = parts.filter(p => isNum(p.score));
  const wsum = avail.reduce((s, p) => s + p.weight, 0);
  if (!wsum) return { score: null, coverage: 0 };
  return {
    score: avail.reduce((s, p) => s + p.score * p.weight, 0) / wsum,
    coverage: total ? wsum / total : 0,
  };
}

export const pct = (x, digits = 1) => (isNum(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(digits)}%` : 'N/A');
