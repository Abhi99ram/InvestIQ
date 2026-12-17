// Market valuation baseline: the median model "upside" across a basket of large caps.
// Absolute DCFs on public data are biased (markets persistently price quality large caps
// above conservative DCFs), so the valuation SCORE compares a stock with this baseline:
// "cheaper or dearer than the typical large cap", which is far more stable than the raw DCF.
import { loadFundamentals } from './data';
import { analyzeFundamentals } from './fundamental';
import { isNum } from './math';

const BASKETS = {
  INR: ['RELIANCE.NS', 'TCS.NS', 'INFY.NS', 'HDFCBANK.NS', 'ICICIBANK.NS', 'ITC.NS', 'HINDUNILVR.NS', 'LT.NS', 'SUNPHARMA.NS', 'MARUTI.NS', 'BHARTIARTL.NS', 'NTPC.NS', 'AXISBANK.NS', 'TITAN.NS', 'ULTRACEMCO.NS'],
  USD: ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'JNJ', 'XOM', 'JPM', 'KO', 'PG', 'WMT', 'UNH', 'HD', 'CVX', 'PEP', 'MRK'],
};

const TTL_MS = 12 * 60 * 60 * 1000;
const cache = new Map(); // currency → { at, value }
const inflight = new Map();

function median(values) {
  const v = values.filter(isNum).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

async function compute(currency, usRiskFree) {
  const symbols = BASKETS[currency];
  const results = await Promise.all(symbols.map(async (s) => {
    try {
      const fd = await loadFundamentals(s);
      const f = analyzeFundamentals(fd, { usRiskFree });
      return f.valuationReliable ? Math.log(1 + f.upside) : null;
    } catch {
      return null;
    }
  }));
  const logs = results.filter(isNum);
  if (logs.length < Math.ceil(symbols.length / 2)) return null; // too little data to trust
  return { medianLogUpside: median(logs), n: logs.length, asOf: new Date().toISOString() };
}

/** { medianLogUpside, n, asOf } for INR/USD listings, or null when unavailable. */
export async function getValuationBaseline(currency, { usRiskFree } = {}) {
  if (!BASKETS[currency]) return null;
  const hit = cache.get(currency);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  if (inflight.has(currency)) return inflight.get(currency);
  const p = compute(currency, usRiskFree)
    .then((value) => {
      if (value) cache.set(currency, { at: Date.now(), value });
      return value ?? hit?.value ?? null;
    })
    .catch(() => hit?.value ?? null)
    .finally(() => inflight.delete(currency));
  inflight.set(currency, p);
  return p;
}
