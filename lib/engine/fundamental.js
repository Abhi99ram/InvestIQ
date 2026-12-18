// Fundamental layer: valuation range, business quality and growth.
//
// Valuation
//   • Non-financials: two-stage DCF on free cash flow to equity, discounted at the cost of equity
//     (years 1–5 at the growth estimate, years 6–10 fading to terminal growth).
//   • Banks / insurers / lenders: justified price-to-book = BVPS × (ROE − g) / (COE − g).
//     FCF is not meaningful for lenders.
//   Each produces a bear / base / bull range, not a single "fair value".
//
// Assumptions are market-specific and returned with the result so users can see them.
import { formatPrice, resolveCurrency } from '../market';
import { clamp, isNum, weightedScore, pct } from './math';

// Long-run assumptions by listing currency (risk-free ≈ 10y govt yield, equity risk premium).
export const MARKET_ASSUMPTIONS = {
  // longRunGrowth = nominal growth that company growth rates revert toward.
  INR: { riskFree: 0.068, erp: 0.065, terminal: 0.05, maxGrowth: 0.2, longRunGrowth: 0.1 },
  USD: { riskFree: 0.043, erp: 0.05, terminal: 0.025, maxGrowth: 0.15, longRunGrowth: 0.05 },
  DEFAULT: { riskFree: 0.04, erp: 0.055, terminal: 0.025, maxGrowth: 0.15, longRunGrowth: 0.05 },
};

export function isFinancialBusiness(sector = '', industry = '') {
  const s = `${sector} ${industry}`.toLowerCase();
  return /bank|insurance|financial services|capital markets|credit services|asset management|mortgage|nbfc|lending/.test(s);
}

export function costOfEquity(currency, beta, riskFreeOverride) {
  const a = MARKET_ASSUMPTIONS[currency] || MARKET_ASSUMPTIONS.DEFAULT;
  const rf = isNum(riskFreeOverride) ? riskFreeOverride : a.riskFree;
  const b = isNum(beta) ? clamp(beta, 0.8, 1.6) : 1;
  return rf + b * a.erp;
}

/** Present value per share of a two-stage FCFE projection. */
export function twoStageDCF({ fcf, shares, growth, discount, terminal }) {
  if (!(fcf > 0) || !(shares > 0) || !(discount > terminal)) return null;
  let pv = 0;
  let cash = fcf;
  for (let year = 1; year <= 10; year++) {
    const g = year <= 5 ? growth : growth + ((terminal - growth) * (year - 5)) / 5;
    cash *= 1 + g;
    pv += cash / (1 + discount) ** year;
  }
  const terminalValue = (cash * (1 + terminal)) / (discount - terminal);
  pv += terminalValue / (1 + discount) ** 10;
  return pv / shares;
}

export function justifiedPB({ bookValuePerShare, roe, coe, growth }) {
  if (!(bookValuePerShare > 0) || !isNum(roe) || !(coe > growth)) return null;
  const r = clamp(roe, 0, 0.3);
  if (r <= growth) return bookValuePerShare * 0.5; // returns below growth destroy value
  return bookValuePerShare * ((r - growth) / (coe - growth));
}

function growthEstimate(fd, a) {
  const parts = [fd.revenueGrowth, fd.earningsGrowth].filter(isNum);
  if (!parts.length) return { value: a.longRunGrowth, source: 'long-run market growth (no company data)' };
  // Revenue growth is less noisy than quarterly earnings growth: weight it 2:1 when both exist.
  const recent = parts.length === 2 ? (2 * fd.revenueGrowth + fd.earningsGrowth) / 3 : parts[0];
  // Recent growth persists only partly: shrink halfway toward long-run nominal growth.
  const g = 0.5 * recent + 0.5 * a.longRunGrowth;
  return { value: clamp(g, 0, a.maxGrowth), source: 'recent growth shrunk 50% toward long-run market growth' };
}

export function analyzeFundamentals(fd = {}, options = {}) {
  const currency = fd.currency || resolveCurrency(fd.symbol);
  const a = MARKET_ASSUMPTIONS[currency] || MARKET_ASSUMPTIONS.DEFAULT;
  const cmp = fd.currentPrice;
  const financial = isFinancialBusiness(fd.sector, fd.industry);
  const coe = costOfEquity(currency, fd.beta, currency === 'USD' ? options.usRiskFree : undefined);
  const terminal = a.terminal;
  const g = growthEstimate(fd, a);
  const baseline = isNum(options.baseline?.medianLogUpside) ? options.baseline.medianLogUpside : null;

  const marketCap = fd.marketCap || (cmp && fd.sharesOutstanding ? cmp * fd.sharesOutstanding : null);
  const fcfYield = isNum(fd.freeCashflow) && marketCap ? (fd.freeCashflow / marketCap) * 100 : null;
  const debtToEquity = isNum(fd.debtToEquity) ? fd.debtToEquity : null;

  // ── Valuation range ─────────────────────────────────────────────────────────
  let method = null;
  let range = null;
  let valuationNote = '';
  if (financial) {
    method = 'Justified P/B';
    const sustainable = terminal + 0.02;
    const calc = (roeShift, coeShift) => justifiedPB({
      bookValuePerShare: fd.bookValuePerShare,
      roe: isNum(fd.roe) ? fd.roe + roeShift : null,
      coe: coe + coeShift,
      growth: sustainable,
    });
    range = { bear: calc(-0.02, 0.01), base: calc(0, 0), bull: calc(0.02, -0.01) };
    if (range.base == null) valuationNote = 'Book value or ROE unavailable — valuation skipped.';
  } else {
    // Two cash measures: reported free cash flow, and "earnings-based" FCFE = net income × (1 − g/ROE)
    // (what the business could pay out while funding its growth). Heavy-capex companies have
    // depressed FCF, so the two are averaged when both exist.
    const earningsCash = (gr) => {
      if (!(fd.netIncome > 0) || !isNum(fd.roe) || fd.roe <= 0) return null;
      const payout = clamp(1 - Math.max(gr, 0) / fd.roe, 0.2, 1);
      return fd.netIncome * payout;
    };
    const fcfOk = fd.freeCashflow > 0;
    const earnOk = earningsCash(g.value) != null;
    method = fcfOk && earnOk ? 'DCF (FCF + earnings blend)' : earnOk ? 'DCF (earnings-based)' : 'DCF (free cash flow to equity)';
    if (!fcfOk && !earnOk) {
      valuationNote = isNum(fd.freeCashflow) || isNum(fd.netIncome)
        ? 'Cash flow and earnings are negative — a DCF valuation is not meaningful.'
        : 'Cash flow and earnings data unavailable — valuation skipped.';
    } else {
      const calc = (gShift, dShift) => {
        const growth = clamp(g.value + gShift, -0.08, a.maxGrowth + 0.03);
        const one = (cash) => twoStageDCF({ fcf: cash, shares: fd.sharesOutstanding, growth, discount: coe + dShift, terminal });
        const vals = [fcfOk ? one(fd.freeCashflow) : null, earnOk ? one(earningsCash(growth)) : null].filter(isNum);
        return vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null;
      };
      range = { bear: calc(-0.04, 0.01), base: calc(0, 0), bull: calc(0.03, -0.01) };
    }
  }
  const intrinsicValue = range?.base ?? null;
  const upside = intrinsicValue && cmp ? intrinsicValue / cmp - 1 : null;
  const premiumDiscount = intrinsicValue && cmp ? ((cmp - intrinsicValue) / intrinsicValue) * 100 : null;
  const marginOfSafety = intrinsicValue && cmp ? Math.max(0, ((intrinsicValue - cmp) / intrinsicValue) * 100) : 0;
  // Price inside the bear–bull band counts as roughly fair; the score saturates at ±40%.
  // A model value beyond 0.1x–10x of price almost always means bad input data: show it, don't score it.
  const valuationReliable = isNum(upside) && upside < 9 && upside > -0.9;
  // Relative to the market baseline when available: ln-upside minus the median large-cap ln-upside.
  const relativeValue = valuationReliable && baseline != null ? Math.log(1 + upside) - baseline : null;
  const valuationScore = !valuationReliable ? null : relativeValue != null ? clamp(relativeValue / 0.7) : clamp(upside / 0.4);
  if (isNum(upside) && !valuationReliable) valuationNote = 'Model value is implausibly far from price (likely data issue) — excluded from the score.';

  // ── Quality ─────────────────────────────────────────────────────────────────
  const q = [];
  if (isNum(fd.roe)) q.push(clamp((fd.roe - 0.12) / 0.1));
  if (isNum(fd.operatingMargins) && !financial) q.push(clamp((fd.operatingMargins - 0.12) / 0.15));
  if (isNum(debtToEquity) && !financial) q.push(clamp((1 - debtToEquity) / 1));
  if (isNum(fd.currentRatio) && !financial) q.push(clamp((fd.currentRatio - 1.2) / 1));
  if (isNum(fd.freeCashflow) && !financial) q.push(fd.freeCashflow > 0 ? 0.5 : -0.5);
  const qualityScore = q.length ? q.reduce((s, x) => s + x, 0) / q.length : null;

  // ── Growth ──────────────────────────────────────────────────────────────────
  const gParts = [];
  if (isNum(fd.revenueGrowth)) gParts.push(clamp(fd.revenueGrowth / 0.15));
  if (isNum(fd.earningsGrowth)) gParts.push(clamp(fd.earningsGrowth / 0.2));
  const growthScore = gParts.length ? gParts.reduce((s, x) => s + x, 0) / gParts.length : null;

  // ── Red flags (block the top rating regardless of score) ────────────────────
  const redFlags = [];
  if (!financial && isNum(debtToEquity) && debtToEquity > 3) redFlags.push(`Very high leverage (D/E ${debtToEquity.toFixed(1)}x)`);
  if (isNum(fd.roe) && fd.roe < 0) redFlags.push(`Negative return on equity (${(fd.roe * 100).toFixed(0)}%)`);
  if (isNum(fd.netIncome) && fd.netIncome < 0) redFlags.push('Loss-making over the last 12 months');
  if (!financial && isNum(fd.currentRatio) && fd.currentRatio < 0.7) redFlags.push(`Weak liquidity (current ratio ${fd.currentRatio.toFixed(2)})`);

  const { score, coverage } = weightedScore([
    { score: valuationScore, weight: 0.45 },
    { score: qualityScore, weight: 0.35 },
    { score: growthScore, weight: 0.2 },
  ]);

  let verdict = 'Insufficient data';
  if (valuationReliable && relativeValue != null) {
    verdict = relativeValue > 0.25 ? 'Cheaper than market' : relativeValue < -0.25 ? 'Pricier than market' : 'In line with market';
  } else if (valuationReliable) {
    if (range.bear && cmp < range.bear) verdict = 'Undervalued';
    else if (range.bull && cmp > range.bull) verdict = 'Overvalued';
    else verdict = upside >= 0 ? 'Fair Value (upside)' : 'Fair Value (stretched)';
  } else if (score != null) {
    verdict = score > 0.2 ? 'Strong Business' : score < -0.2 ? 'Weak Business' : 'Neutral';
  }

  // ── Explanation ─────────────────────────────────────────────────────────────
  const fmt = (v) => formatPrice(v, currency);
  const parts = [];
  if (intrinsicValue && valuationReliable) {
    const good = /Undervalued|Cheaper/.test(verdict), bad = /Overvalued|Pricier/.test(verdict);
    const icon = good ? '✅' : bad ? '⚠️' : '⚖️';
    parts.push(`${icon} ${verdict}: price ${fmt(cmp)} vs ${method} range ${fmt(range.bear)} – ${fmt(range.bull)} (base ${fmt(intrinsicValue)}, ${pct(upside)}).`);
    if (relativeValue != null) parts.push(`Relative to the typical large cap on the same model, it is ${pct(Math.exp(relativeValue) - 1, 0).replace('+', '')} ${relativeValue >= 0 ? 'cheaper' : 'more expensive'}.`);
  } else {
    parts.push(`⚖️ ${valuationNote}`);
  }
  if (isNum(fd.roe)) parts.push(`ROE ${(fd.roe * 100).toFixed(1)}%.`);
  if (isNum(debtToEquity) && !financial) {
    parts.push(debtToEquity > 2 ? `High leverage (D/E ${debtToEquity.toFixed(2)}x).` : debtToEquity < 0.3 ? `Low leverage (D/E ${debtToEquity.toFixed(2)}x).` : `D/E ${debtToEquity.toFixed(2)}x.`);
  }
  if (isNum(fd.revenueGrowth)) parts.push(`Revenue growth ${pct(fd.revenueGrowth)} YoY.`);
  if (redFlags.length) parts.push(`🚩 ${redFlags.join('; ')}.`);

  return {
    method,
    intrinsicValue,
    fairValueRange: range,
    upside,
    currentPrice: cmp,
    marginOfSafety,
    premiumDiscount,
    debtToEquity,
    fcfYield,
    revenueGrowth: fd.revenueGrowth ?? null,
    earningsGrowth: fd.earningsGrowth ?? null,
    roe: fd.roe ?? null,
    pe: fd.pe ?? null,
    forwardPE: fd.forwardPE ?? null,
    pb: fd.pb ?? null,
    dividendYield: fd.dividendYield ?? null,
    currency,
    isFinancial: financial,
    isUndervalued: valuationReliable && (relativeValue != null ? relativeValue > 0 : upside > 0),
    relativeValue,
    baseline: options.baseline || null,
    valuationReliable,
    assumptions: {
      costOfEquity: coe,
      terminalGrowth: terminal,
      growth: financial ? terminal + 0.02 : g.value,
      growthSource: financial ? 'sustainable growth' : g.source,
      beta: isNum(fd.beta) ? fd.beta : null,
    },
    components: { valuation: valuationScore, quality: qualityScore, growth: growthScore },
    redFlags,
    score,
    coverage,
    verdict,
    isBullish: score != null && score > 0.1,
    trigger: parts.join(' '),
  };
}
