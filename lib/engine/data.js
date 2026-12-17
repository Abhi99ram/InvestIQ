// Loads everything the analysis engine needs for one symbol, in one place, so every
// caller (analyze page, watchlist scanner, track-record job) sees identical inputs.
import YahooFinance from 'yahoo-finance2';
import { resolveCurrency } from '../market';
import { isNum } from './math';

const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
// Yahoo changes its response shapes often; accept partial data instead of throwing on schema drift.
const LENIENT = { validateResult: false };

const DAY = 24 * 60 * 60 * 1000;
const benchCache = new Map(); // symbol → { at, bars }
const BENCH_TTL = 30 * 60 * 1000;

export function benchmarkFor(currency) {
  return currency === 'INR' ? '^NSEI' : '^GSPC';
}

function toBars(quotes = []) {
  return quotes
    .filter(q => isNum(q.close) && q.close > 0)
    .map(q => ({
      date: new Date(q.date).toISOString(),
      open: q.open ?? q.close,
      high: q.high ?? q.close,
      low: q.low ?? q.close,
      close: q.close,
      volume: q.volume ?? null,
    }));
}

export async function loadDailyBars(symbol, years = 2) {
  const res = await yahooFinance.chart(symbol, { period1: new Date(Date.now() - years * 365 * DAY), interval: '1d' }, LENIENT);
  return toBars(res?.quotes || []);
}

export async function loadBenchmarkBars(symbol, years = 2) {
  const hit = benchCache.get(`${symbol}:${years}`);
  if (hit && Date.now() - hit.at < BENCH_TTL) return hit.bars;
  const bars = await loadDailyBars(symbol, years).catch(() => []);
  if (bars.length) benchCache.set(`${symbol}:${years}`, { at: Date.now(), bars });
  return bars;
}

async function fxRate(from, to) {
  if (!from || !to || from === to) return 1;
  try {
    const q = await yahooFinance.quote(`${from}${to}=X`, {}, LENIENT);
    return q?.regularMarketPrice > 0 ? q.regularMarketPrice : null;
  } catch {
    return null;
  }
}

/** Fundamentals normalised to the listing currency. Missing values stay null (never guessed). */
export async function loadFundamentals(symbol) {
  const [summary, quote] = await Promise.all([
    yahooFinance.quoteSummary(symbol, {
      modules: ['financialData', 'defaultKeyStatistics', 'summaryProfile', 'price', 'summaryDetail'],
    }, LENIENT).catch(() => ({})),
    yahooFinance.quote(symbol, {}, LENIENT).catch(() => null),
  ]);

  const fd = summary.financialData || {};
  const ks = summary.defaultKeyStatistics || {};
  const prof = summary.summaryProfile || {};
  const pr = summary.price || {};
  const sd = summary.summaryDetail || {};

  const currency = resolveCurrency(symbol, quote?.currency || pr.currency);
  const currentPrice = quote?.regularMarketPrice ?? fd.currentPrice ?? null;
  const shares = ks.sharesOutstanding ?? pr.sharesOutstanding ?? null;

  // Some listings (ADRs, foreign filers) report financials in another currency.
  const finCur = fd.financialCurrency || currency;
  const fx = await fxRate(finCur, currency);
  const conv = (v) => (isNum(v) && isNum(fx) ? v * fx : null);
  const notes = [];
  if (finCur !== currency) notes.push(fx ? `Financials converted from ${finCur} to ${currency} at ${fx.toFixed(4)}.` : `Financials are in ${finCur}; conversion rate unavailable, so cash-flow valuation is skipped.`);

  // Yahoo's debtToEquity is a percentage (e.g. 45.2 → 0.452) computed from book equity.
  const debtToEquity = isNum(fd.debtToEquity) ? fd.debtToEquity / 100 : null;

  return {
    symbol,
    name: pr.longName || pr.shortName || quote?.longName || quote?.shortName || symbol,
    exchange: quote?.fullExchangeName || pr.exchangeName || null,
    currency,
    financialCurrency: finCur,
    currentPrice,
    previousClose: quote?.regularMarketPreviousClose ?? null,
    quoteTime: quote?.regularMarketTime ? new Date(quote.regularMarketTime).toISOString() : null,
    marketState: quote?.marketState || null,
    marketCap: pr.marketCap ?? quote?.marketCap ?? (currentPrice && shares ? currentPrice * shares : null),
    sharesOutstanding: shares,
    freeCashflow: conv(fd.freeCashflow),
    operatingCashflow: conv(fd.operatingCashflow),
    netIncome: conv(ks.netIncomeToCommon),
    totalDebt: conv(fd.totalDebt),
    totalCash: conv(fd.totalCash),
    bookValuePerShare: conv(ks.bookValue),
    debtToEquity,
    currentRatio: fd.currentRatio ?? null,
    roe: fd.returnOnEquity ?? null,
    roa: fd.returnOnAssets ?? null,
    revenueGrowth: fd.revenueGrowth ?? null,
    earningsGrowth: fd.earningsGrowth ?? null,
    grossMargins: fd.grossMargins ?? null,
    operatingMargins: fd.operatingMargins ?? null,
    profitMargins: fd.profitMargins ?? null,
    ebitdaMargins: fd.ebitdaMargins ?? null,
    pe: sd.trailingPE ?? quote?.trailingPE ?? null,
    forwardPE: sd.forwardPE ?? quote?.forwardPE ?? null,
    pb: ks.priceToBook ?? null,
    dividendYield: sd.dividendYield ?? null,
    // Yahoo betas for non-US listings are often measured against the wrong index; only trust US ones.
    beta: currency === 'USD' ? (sd.beta ?? ks.beta ?? null) : null,
    sector: prof.sector || quote?.sector || '',
    industry: prof.industry || quote?.industry || '',
    longBusinessSummary: (prof.longBusinessSummary || '').slice(0, 600),
    analystTarget: fd.targetMeanPrice ?? null, // quoted in the listing currency
    analystCount: fd.numberOfAnalystOpinions ?? null,
    recommendationKey: fd.recommendationKey || null,
    notes,
  };
}

/** Everything the engine needs, fetched in parallel. */
export async function loadAnalysisInputs(symbol, { years = 2 } = {}) {
  const fundamentals = await loadFundamentals(symbol);
  const benchmark = benchmarkFor(fundamentals.currency);
  const [bars, benchmarkBars] = await Promise.all([
    loadDailyBars(symbol, years).catch(() => []),
    symbol === benchmark ? Promise.resolve([]) : loadBenchmarkBars(benchmark, years),
  ]);
  if (fundamentals.currentPrice == null && bars.length) fundamentals.currentPrice = bars[bars.length - 1].close;
  // When the live quote is from a later day than the last daily bar, add it as today's bar
  // so trend/RSI/ATR reflect the current price.
  const last = bars[bars.length - 1];
  if (last && fundamentals.quoteTime && fundamentals.currentPrice > 0
    && fundamentals.quoteTime.slice(0, 10) > last.date.slice(0, 10)) {
    const p = fundamentals.currentPrice;
    bars.push({ date: fundamentals.quoteTime, open: last.close, high: Math.max(p, last.close), low: Math.min(p, last.close), close: p, volume: null, live: true });
  }
  return { fundamentals, bars, benchmark, benchmarkBars };
}
