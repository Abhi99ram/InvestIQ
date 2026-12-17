// Macro layer: live market factors measured relative to their own 200-day averages
// (so thresholds adapt as levels drift), mapped onto the company's sector sensitivities.
// No hardcoded fallback values: when a feed fails the factor is reported as unavailable.
import YahooFinance from 'yahoo-finance2';
import { clamp, isNum } from './math';
import { exposureFor, FACTORS, FACTOR_LABELS } from './exposures';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

const TICKERS = {
  us10yr: '^TNX',
  dxy: 'DX-Y.NYB',
  nifty: '^NSEI',
  sp500: '^GSPC',
  gold: 'GC=F',
  brent: 'BZ=F',
  wti: 'CL=F',
  usdinr: 'INR=X',
  indiaVix: '^INDIAVIX',
  vix: '^VIX',
};

const CACHE_MS = 10 * 60 * 1000;
let cache = { at: 0, data: null };

function pick(q) {
  if (!q || !(q.regularMarketPrice > 0)) return null;
  return {
    price: q.regularMarketPrice,
    changePct: q.regularMarketChangePercent ?? null,
    avg50: q.fiftyDayAverage ?? null,
    avg200: q.twoHundredDayAverage ?? null,
    time: q.regularMarketTime ? new Date(q.regularMarketTime).toISOString() : null,
  };
}

/** Live macro snapshot. Each entry is { price, changePct, avg50, avg200, time } or null. */
export async function fetchMacroEnvironment() {
  if (cache.data && Date.now() - cache.at < CACHE_MS) return cache.data;
  const symbols = Object.values(TICKERS);
  let quotes = [];
  try {
    quotes = [].concat(await yahooFinance.quote(symbols, {}, { validateResult: false }));
  } catch {
    // Batch failed — try individually so one bad symbol doesn't blank the whole layer.
    quotes = (await Promise.all(symbols.map(s => yahooFinance.quote(s, {}, { validateResult: false }).catch(() => null)))).filter(Boolean);
  }
  const bySymbol = Object.fromEntries(quotes.filter(Boolean).map(q => [q.symbol, q]));
  const env = { updatedAt: new Date().toISOString(), missing: [] };
  for (const [key, sym] of Object.entries(TICKERS)) {
    env[key] = pick(bySymbol[sym]);
    if (!env[key]) env.missing.push(key);
  }
  const ok = Object.keys(TICKERS).length - env.missing.length;
  if (ok > 0) cache = { at: Date.now(), data: env };
  return env;
}

const vsAvg = (x) => (x && x.avg200 > 0 ? x.price / x.avg200 - 1 : null);
const vsText = (r) => (isNum(r) ? `${r >= 0 ? '+' : ''}${(r * 100).toFixed(1)}% vs 200-day avg` : 'trend n/a');

/** Factor readings in [-1, 1] (null when unavailable). */
export function computeFactors(env, { indian, geoNewsStress = null } = {}) {
  const f = {};
  const read = {};

  const inr = vsAvg(env.usdinr);
  f.rupeeWeakening = indian && isNum(inr) ? clamp(inr / 0.03) : (indian ? null : 0);
  read.rupeeWeakening = env.usdinr ? `USD/INR ₹${env.usdinr.price.toFixed(2)} (${vsText(inr)})` : null;

  const oilQ = indian ? (env.brent || env.wti) : (env.wti || env.brent);
  const oil = vsAvg(oilQ);
  f.oilShock = isNum(oil) ? clamp(oil / 0.2) : null;
  read.oilShock = oilQ ? `${indian ? 'Brent' : 'WTI'} $${oilQ.price.toFixed(1)} (${vsText(oil)})` : null;

  if (env.us10yr && env.us10yr.avg200 > 0) {
    const bp = (env.us10yr.price - env.us10yr.avg200) * 100; // ^TNX is quoted in percent
    f.ratesRising = clamp(bp / 50);
    read.ratesRising = `US 10Y ${env.us10yr.price.toFixed(2)}% (${bp >= 0 ? '+' : ''}${bp.toFixed(0)}bp vs 200-day avg)`;
  } else f.ratesRising = null;

  const dxy = vsAvg(env.dxy);
  f.dollarStrong = isNum(dxy) ? clamp(dxy / 0.04) : null;
  read.dollarStrong = env.dxy ? `Dollar index ${env.dxy.price.toFixed(1)} (${vsText(dxy)})` : null;

  const vixQ = indian ? (env.indiaVix || env.vix) : env.vix;
  if (vixQ) {
    const neutral = indian && env.indiaVix ? 14 : 17;
    f.riskOff = clamp((vixQ.price - neutral) / 10);
    read.riskOff = `${indian && env.indiaVix ? 'India VIX' : 'VIX'} ${vixQ.price.toFixed(1)}`;
  } else f.riskOff = null;

  const idxQ = indian ? env.nifty : env.sp500;
  const idx = vsAvg(idxQ);
  f.marketTrend = isNum(idx) ? clamp(idx / 0.08) : null;
  read.marketTrend = idxQ ? `${indian ? 'Nifty 50' : 'S&P 500'} ${vsText(idx)}` : null;

  // Geopolitical stress: gold running above trend (safe-haven bid), blended with news stress when known.
  const gold = vsAvg(env.gold);
  const goldStress = isNum(gold) ? clamp((gold - 0.05) / 0.15) : null;
  const parts = [goldStress, geoNewsStress].filter(isNum);
  f.geoStress = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
  read.geoStress = [env.gold ? `Gold $${env.gold.price.toFixed(0)} (${vsText(gold)})` : null,
    isNum(geoNewsStress) ? `news stress ${(geoNewsStress * 100).toFixed(0)}/100` : null].filter(Boolean).join(', ') || null;

  return { factors: f, readings: read };
}

/**
 * env: from fetchMacroEnvironment(); company: { sector, industry, currency }.
 * Returns score in [-1, 1], the strongest drivers, and plain-language explanation.
 */
export function analyzeMacro(env, company = {}, options = {}) {
  const indian = company.currency === 'INR';
  const { sectorKey, row } = exposureFor(company.sector, company.industry);
  const { factors, readings } = computeFactors(env || {}, { indian, geoNewsStress: options.geoNewsStress });

  let num = 0, den = 0, possible = 0;
  const drivers = [];
  for (const key of FACTORS) {
    const s = row[key] || 0;
    if (!s) continue;
    possible += Math.abs(s);
    const v = factors[key];
    if (!isNum(v)) continue;
    num += s * v;
    den += Math.abs(s);
    const impact = s * v;
    if (Math.abs(impact) >= 0.05) drivers.push({ factor: key, label: FACTOR_LABELS[key], reading: readings[key], sensitivity: s, level: v, impact });
  }
  const score = den ? clamp(num / den) : null;
  const coverage = possible ? den / possible : 0;
  drivers.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));

  const verdict = score == null ? 'Unavailable' : score > 0.15 ? 'Tailwind' : score < -0.15 ? 'Headwind' : 'Neutral';
  const icon = verdict === 'Tailwind' ? '✅' : verdict === 'Headwind' ? '⚠️' : '⚖️';
  const top = drivers.slice(0, 3).map(d => `${d.reading} → ${d.impact > 0 ? 'supportive' : 'adverse'} for ${sectorKey === 'General' ? 'this stock' : sectorKey.replace('ConsumerDef', 'consumer staples').replace('ConsumerCyc', 'consumer discretionary').toLowerCase()}`);
  const catalyst = score == null
    ? '⚖️ Live macro data unavailable right now — macro layer excluded from the score.'
    : `${icon} Macro ${verdict.toLowerCase()} (${(score * 100).toFixed(0)}/100). ${top.length ? top.join('; ') + '.' : 'No macro factor is far from its normal range.'}`;

  return {
    sectorKey,
    score,
    coverage,
    verdict,
    isBullish: score != null && score > 0.05,
    catalyst,
    drivers,
    factors,
    readings,
    snapshotAt: env?.updatedAt || null,
    missing: env?.missing || [],
  };
}
