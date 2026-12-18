import { NextResponse } from 'next/server';
import YahooFinanceClass from 'yahoo-finance2';
import { callAI } from '../../lib/ai-provider';
import { rateLimit, clientIp } from '../../../lib/rateLimit';
import { MARKET_ASSUMPTIONS } from '../../../lib/engine/fundamental';
import {
  monthlySeries, convertSeries, logReturns, estimateBeta, buildRiskModel, simulatePortfolio,
  tailRisk, shareBelow, stressTest, estimateIndianTax, seedFrom, STRESS_SCENARIOS,
} from '../../../lib/simulator';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const yahooFinance = new YahooFinanceClass({ suppressNotices: ['yahooSurvey'] });
const LENIENT = { validateResult: false };

const cache = new Map();
const CACHE_TTL = 30 * 60 * 1000;
async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.time < CACHE_TTL) return hit.data;
  const data = await fn();
  if (data) cache.set(key, { data, time: Date.now() });
  return data;
}

const HISTORY_START = (() => { const d = new Date(); d.setFullYear(d.getFullYear() - 20); return d.toISOString().slice(0, 10); })();

const monthlyChart = (symbol) => cached(`M_${symbol}`, async () => {
  const r = await yahooFinance.chart(symbol, { period1: HISTORY_START, interval: '1mo' }, LENIENT).catch(() => null);
  const s = monthlySeries(r?.quotes || []);
  return s.size ? s : null;
});
const quoteOf = (symbol) => cached(`Q_${symbol}`, () => yahooFinance.quote(symbol, {}, LENIENT).catch(() => null));

const isIndianSymbol = (s) => s.endsWith('.NS') || s.endsWith('.BO') || s === '^NSEI' || s === '^BSESN';
const kindOf = (s) => (s.includes('=F') ? 'commodity' : /-(USD|INR|EUR)$/.test(s) ? 'crypto' : 'equity');

function benchmarkFor(symbol) {
  if (isIndianSymbol(symbol)) return '^NSEI';
  if (symbol.endsWith('.L')) return '^FTSE';
  if (symbol.endsWith('.AX')) return '^AXJO';
  if (symbol.endsWith('.TO')) return '^GSPTSE';
  if (symbol.endsWith('.T')) return '^N225';
  if (symbol.endsWith('.HK')) return '^HSI';
  if (symbol.endsWith('.DE')) return '^GDAXI';
  if (symbol.endsWith('.PA')) return '^FCHI';
  return '^GSPC';
}

/** Monthly FX series and latest rate converting `from` → `to` (tries the inverse pair too). */
async function fxPair(from, to) {
  if (from === to) return { series: null, rate: 1 };
  const direct = `${from}${to}=X`;
  const [s, q] = await Promise.all([monthlyChart(direct), quoteOf(direct)]);
  if (s || q?.regularMarketPrice) return { series: s, rate: q?.regularMarketPrice || [...(s?.values() || [])].pop() || null };
  const inverse = `${to}${from}=X`;
  const [si, qi] = await Promise.all([monthlyChart(inverse), quoteOf(inverse)]);
  const series = si ? new Map([...si].map(([k, v]) => [k, 1 / v])) : null;
  const rate = qi?.regularMarketPrice ? 1 / qi.regularMarketPrice : series ? [...series.values()].pop() : null;
  return { series, rate };
}

function riskFreeFor(currency, liveUs10y) {
  if (currency === 'USD' && liveUs10y) return liveUs10y / 100;
  return (MARKET_ASSUMPTIONS[currency] || MARKET_ASSUMPTIONS.DEFAULT).riskFree;
}
const erpFor = (currency) => (MARKET_ASSUMPTIONS[currency] || MARKET_ASSUMPTIONS.DEFAULT).erp;

export async function POST(request) {
  const rl = rateLimit(`sim:${clientIp(request)}`, 20, 10 * 60 * 1000);
  if (!rl.ok) return NextResponse.json({ error: `Too many simulations. Try again in ${rl.retryAfter}s.` }, { status: 429 });
  let reqBody;
  try {
    reqBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { periodValue = 1, periodUnit = 'Years', inflationRate = 6, includeInflation = true, targetCurrency = 'USD' } = reqBody;
  const portfolio = (Array.isArray(reqBody.portfolio) ? reqBody.portfolio : [])
    .filter(p => typeof p?.symbol === 'string' && /^[A-Z0-9.^=&_-]{1,25}$/i.test(p.symbol) && Number(p.shares) > 0)
    .slice(0, 25)
    .map(p => ({ ...p, symbol: p.symbol.toUpperCase(), shares: Number(p.shares) }));
  if (portfolio.length === 0) return NextResponse.json({ error: 'Portfolio is empty' }, { status: 400 });

  let years = Number(periodValue) || 1;
  if (periodUnit === 'Months') years /= 12;
  if (periodUnit === 'Weeks') years /= 52;
  if (periodUnit === 'Days') years /= 365;
  years = Math.min(Math.max(years, 1 / 365), 30);
  const inflation = includeInflation ? (Number(inflationRate) || 0) / 100 : 0;

  try {
    const [vixQ, tnxQ] = await Promise.all([quoteOf('^VIX'), quoteOf('^TNX')]);
    const VIX = vixQ?.regularMarketPrice ?? null;
    const US10Y = tnxQ?.regularMarketPrice ?? null;
    const rfTarget = riskFreeFor(targetCurrency, US10Y);
    const notes = [];

    // 1. Load every holding: quote, monthly history, its index, and the FX path into the target currency.
    const loaded = await Promise.all(portfolio.map(async (p) => {
      const [q, hist] = await Promise.all([quoteOf(p.symbol), monthlyChart(p.symbol)]);
      const currency = q?.currency || p.currency || (isIndianSymbol(p.symbol) ? 'INR' : 'USD');
      const kind = kindOf(p.symbol);
      const benchSym = benchmarkFor(p.symbol);
      const [bench, fx] = await Promise.all([kind === 'equity' ? monthlyChart(benchSym) : null, fxPair(currency, targetCurrency)]);
      return { p, q: q || {}, hist, currency, kind, benchSym, bench, fx };
    }));

    const assets = [];
    for (const a of loaded) {
      const price = a.q.regularMarketPrice || Number(a.p.price);
      if (!(price > 0)) { notes.push(`${a.p.symbol}: no price available — excluded.`); continue; }
      if (!(a.fx.rate > 0)) { notes.push(`${a.p.symbol}: no ${a.currency}→${targetCurrency} exchange rate — excluded.`); continue; }
      if (a.currency !== targetCurrency && !a.fx.series) notes.push(`${a.p.symbol}: no FX history, so currency risk is understated.`);

      const localSeries = a.hist || new Map();
      const targetSeries = convertSeries(localSeries, a.fx.series, a.fx.rate);
      const localRets = logReturns(localSeries);
      const benchRets = a.bench ? logReturns(a.bench) : null;

      let beta = { raw: null, adjusted: a.kind === 'equity' ? 1 : 0, observations: 0 };
      if (a.kind === 'equity') {
        beta = benchRets ? estimateBeta(localRets, benchRets, { fallback: isNum(a.q.beta) ? a.q.beta : 1 }) : { raw: a.q.beta ?? 1, adjusted: 1, observations: 0 };
      }
      const rfLocal = riskFreeFor(a.currency, US10Y);
      const premium = a.kind === 'equity' ? beta.adjusted * erpFor(a.currency) : 0;
      let liquidityPenalty = 0;
      if (a.q.averageVolume && a.q.marketCap && a.q.averageVolume * price / a.q.marketCap < 0.001) liquidityPenalty = 0.02;
      const fxCarry = a.currency !== targetCurrency ? rfTarget - rfLocal : 0;
      const expectedReturnAnnual = rfLocal + premium - liquidityPenalty + fxCarry;

      const isIndian = isIndianSymbol(a.p.symbol);
      let sector = a.q.sector || (a.kind === 'commodity' ? 'Commodities' : a.kind === 'crypto' ? 'Crypto' : isIndian ? 'Indian Equity' : 'Global Equity');
      if (a.p.symbol.startsWith('^')) sector = 'Index';

      assets.push({
        symbol: a.p.symbol,
        name: a.p.name || a.q.shortName || a.q.longName || a.p.symbol,
        kind: a.kind,
        currency: a.currency,
        value: a.p.shares * price * a.fx.rate,
        priceInTarget: price * a.fx.rate,
        returns: logReturns(targetSeries),
        targetSeries,
        proxy: a.bench ? convertSeries(a.bench, a.fx.series, a.fx.rate) : null,
        beta: beta.adjusted,
        rawBeta: beta.raw,
        expectedReturnAnnual,
        fxCarry,
        liquidityPenalty,
        divYieldAnnual: a.q.trailingAnnualDividendYield || (a.q.dividendYield ? a.q.dividendYield / 100 : 0),
        pe: a.q.trailingPE || 'N/A',
        sector,
        geo: isIndian ? 'India' : a.kind === 'equity' ? 'US/Global' : 'Global',
        isIndianEquity: isIndian && a.kind === 'equity',
      });
    }
    if (!assets.length) return NextResponse.json({ error: 'Could not load market data for any holding.', notes }, { status: 502 });

    const startValue = assets.reduce((s, a) => s + a.value, 0);
    assets.forEach(a => { a.weight = a.value / startValue; });
    const weights = assets.map(a => a.weight);
    const kinds = assets.map(a => a.kind);

    // 2. Risk model in the target currency.
    const risk = buildRiskModel(assets.map(a => ({ returns: a.returns, kind: a.kind })));
    const volsMonthly = risk.vols.map(v => v.monthly);
    risk.vols.forEach((v, i) => { if (v.limited) notes.push(`${assets[i].symbol}: under a year of history — volatility assumed.`); });
    const n = assets.length;
    let portVarMonthly = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) portVarMonthly += weights[i] * weights[j] * volsMonthly[i] * volsMonthly[j] * risk.corr[i][j];
    const portVolAnnual = Math.sqrt(portVarMonthly * 12);
    const expectedAnnual = assets.map(a => a.expectedReturnAnnual);
    const portExpected = weights.reduce((s, w, i) => s + w * expectedAnnual[i], 0);

    // 3. Monte Carlo (fewer paths for very large/long problems to stay within the time limit).
    const steps = Math.max(1, Math.round(years * 12));
    const paths = Math.max(2000, Math.min(10000, Math.floor(3e8 / (steps * (n * n / 2 + n + 8)))));
    const seed = seedFrom(JSON.stringify([assets.map(a => [a.symbol, Math.round(a.weight * 1e4)]), years, targetCurrency]));
    const sim = simulatePortfolio({ weights, expectedAnnual, volsMonthly, corr: risk.corr, kinds, startValue, years, paths, seed });

    const q = (x) => sim.terminal[Math.min(sim.terminal.length - 1, Math.floor(x * sim.terminal.length))];
    const p5 = q(0.05), p10 = q(0.1), p50 = q(0.5), p90 = q(0.9);
    const { var95: VaR_95, cvar95: CVaR_95 } = tailRisk(sim.oneYear, startValue);
    const h = sim.oneYearHorizon;
    const varHorizonLabel = h >= 0.99 ? '1-year' : h >= 1 / 12 - 1e-9 ? `${Math.round(h * 12)}-month` : `${Math.round(h * 365)}-day`;

    const projectedCAGR = Math.pow(p50 / startValue, 1 / years) - 1;
    const realCAGR = (1 + projectedCAGR) / (1 + inflation) - 1;
    const sharpeRatio = portVolAnnual > 0 ? (portExpected - rfTarget) / portVolAnnual : 0;
    let down = 0;
    for (const v of sim.oneYear) { const r = Math.pow(v / startValue, 1 / h) - 1; if (r < rfTarget) down += (r - rfTarget) ** 2; }
    const downsideDev = Math.sqrt(down / sim.oneYear.length) || 0.001;
    const sortino = (portExpected - rfTarget) / downsideDev;
    const probLoss = shareBelow(sim.terminal, startValue);
    const probBelowInflation = shareBelow(sim.terminal, startValue * Math.pow(1 + inflation, years));

    const HHI = weights.reduce((s, w) => s + w * w, 0);
    const riskScore = Math.round(Math.min(100, Math.max(0,
      Math.min(portVolAnnual / 0.4, 1) * 50 + Math.min(CVaR_95 / startValue / 0.5, 1) * 30 + HHI * 20)));
    const riskLevel = riskScore > 70 ? 'Very High' : riskScore > 50 ? 'High' : riskScore > 30 ? 'Moderate' : 'Low';

    // 4. Historical stress tests on the actual holdings.
    const stressTests = stressTest(assets.map(a => ({ weight: a.weight, series: a.targetSeries, proxy: a.proxy, beta: a.beta })), STRESS_SCENARIOS)
      .map(s => (s.available ? { ...s, dropVal: s.dropPct * startValue } : s));

    // 5. Max-Sharpe weights (long-only random search on the same assumptions).
    let bestSharpe = -Infinity, bestWeights = weights;
    if (n > 1) {
      for (let it = 0; it < 4000; it++) {
        const raw = Array.from({ length: n }, () => -Math.log(Math.random() || 1e-12)); // uniform on the simplex
        const sum = raw.reduce((a, b) => a + b, 0);
        const w = raw.map(x => x / sum);
        let mu = 0, v = 0;
        for (let i = 0; i < n; i++) {
          mu += w[i] * expectedAnnual[i];
          for (let j = 0; j < n; j++) v += w[i] * w[j] * volsMonthly[i] * volsMonthly[j] * risk.corr[i][j];
        }
        const s = (mu - rfTarget) / Math.sqrt(Math.max(v * 12, 1e-8));
        if (s > bestSharpe) { bestSharpe = s; bestWeights = w; }
      }
    }
    const optimalWeights = assets.map((a, i) => ({ symbol: a.symbol, weight: bestWeights[i], priceInTarget: a.priceInTarget }));

    // 6. Tax (India only) and inflation.
    let estimatedTax = 0;
    let taxNote = null;
    const gain = p50 - startValue;
    if (targetCurrency === 'INR') {
      const wIndianEq = assets.reduce((s, a) => s + (a.isIndianEquity ? a.weight : 0), 0);
      estimatedTax = estimateIndianTax({ gainIndianEquity: gain * wIndianEq, gainOther: gain * (1 - wIndianEq), years });
      taxNote = 'Approximate Indian capital-gains tax on the median outcome (equity LTCG 12.5% above ₹1.25 lakh after 1 year, STCG 20%; other assets 12.5% after 2 years, else 30% slab assumed).';
    } else {
      taxNote = 'Tax is not estimated for non-INR portfolios.';
    }
    const netOfTaxValue = p50 - estimatedTax;
    const deflator = Math.pow(1 + inflation, years);
    const netOfTaxValueReal = netOfTaxValue / deflator;

    const distributionPoints = [];
    const stride = Math.max(1, Math.floor(sim.terminal.length / 50));
    for (let i = 0; i < sim.terminal.length; i += stride) distributionPoints.push(sim.terminal[i]);

    const metricsPayload = {
      assets: assets.map((a, i) => ({
        symbol: a.symbol, name: a.name, kind: a.kind, currency: a.currency, weight: a.weight, beta: a.beta, rawBeta: a.rawBeta,
        expectedReturnAnnual: a.expectedReturnAnnual, volAnnual: volsMonthly[i] * Math.sqrt(12), fxCarry: a.fxCarry,
        pe: a.pe, isLimitedData: risk.vols[i].limited, historyMonths: risk.vols[i].observations, liquidityPenalty: a.liquidityPenalty,
        sector: a.sector, geo: a.geo, divYieldAnnual: a.divYieldAnnual,
      })),
      startValue, years, paths,
      portVolAnnual, portExpectedReturn: portExpected,
      VaR_95, CVaR_95, varHorizonLabel, probLoss, probBelowInflation,
      riskScore, riskLevel, projectedCAGR, realCAGR,
      p5, p10, p50, p90, sharpeRatio, sortino, HHI, stressTests, distributionPoints,
      trajectoryPath: sim.trajectory, optimalWeights, hasDividends: false, hasAdvancedModeling: true,
      netOfTaxValue, netOfTaxValueReal, estimatedValueReal: netOfTaxValueReal, estimatedTax, taxNote,
      corMat: risk.corr,
      macro: { VIX, US10Y, riskFreeRateAnnual: rfTarget },
      assumptions: {
        riskFree: { INR: riskFreeFor('INR', US10Y), USD: riskFreeFor('USD', US10Y) },
        equityRiskPremium: { INR: erpFor('INR'), USD: erpFor('USD') },
        inflation,
        method: 'CAPM expected returns (beta shrunk toward 1; no premium for commodities/crypto) + interest-rate FX carry; 10-year monthly volatility and shrunk correlations in the target currency; Student-t (df 5) shocks with a 2%/month crash regime; annual rebalancing.',
      },
      notes,
    };

    const prompt = `
You are a senior portfolio analyst. You will receive pre-computed quantitative metrics for a client's portfolio. Interpret them, identify the most important risks and opportunities, and give specific, balanced suggestions. Do NOT recalculate or invent numbers; cite only values present in the payload. These are model estimates, not predictions or guarantees.

All monetary values are in ${targetCurrency}. VaR/CVaR are ${varHorizonLabel} figures; p5/p50/p90 are at the ${years.toFixed(2)}-year horizon. Stress tests replay real historical crises on these holdings (dropPct > 0 is a loss).

METRICS PAYLOAD:
${JSON.stringify({ ...metricsPayload, distributionPoints: undefined, trajectoryPath: undefined }, null, 2)}

Produce ONLY a valid JSON object with these exact keys:
{
  "narrativeSummary": "3-4 sentence plain-language summary of the portfolio's situation",
  "topRisk": "the single biggest risk in 1 sentence",
  "macroImpact": "How interest rates, currency and market volatility in the payload affect these specific holdings, citing the values",
  "suggestions": [
    { "action": "e.g. Trim the largest holding to under 25%", "reason": "cite a metric from the payload", "probableResult": "qualitative effect", "urgency": "High | Medium | Low" }
  ],
  "allocationVerdict": "Well-diversified | Concentrated | Overweight growth | Imbalanced"
}`;

    try {
      const aiResponse = await callAI([{ role: 'user', content: prompt }], { temperature: 0.1, response_format: { type: 'json_object' } });
      const cleanJson = (aiResponse.content || '').match(/\{[\s\S]*\}/)?.[0];
      const parsed = cleanJson ? JSON.parse(cleanJson) : null;
      if (!parsed?.narrativeSummary) throw new Error('AI returned no summary');
      return NextResponse.json({ metrics: metricsPayload, ai: parsed });
    } catch (err) {
      console.warn('[Simulator] AI narrative unavailable:', err.message);
      return generateFallback(metricsPayload);
    }
  } catch (error) {
    console.error('[Simulator Error]', error);
    return NextResponse.json({ error: 'Simulation failed. Please try again.' }, { status: 500 });
  }
}

function isNum(x) {
  return typeof x === 'number' && Number.isFinite(x);
}

function generateFallback(m) {
  const suggestions = [];
  const top = [...m.assets].sort((a, b) => b.weight - a.weight)[0];
  if (top && top.weight > 0.35) suggestions.push({ action: `Reduce ${top.symbol} below ~25% of the portfolio`, reason: `It is ${(top.weight * 100).toFixed(0)}% of the portfolio (HHI ${m.HHI.toFixed(2)}).`, probableResult: 'Lower single-stock risk.', urgency: 'High' });
  const worst = m.stressTests.filter(s => s.available).sort((a, b) => b.dropPct - a.dropPct)[0];
  if (worst && worst.dropPct > 0.35) suggestions.push({ action: 'Add lower-correlation assets (e.g. bonds or gold)', reason: `In the ${worst.name} replay the portfolio falls ${(worst.dropPct * 100).toFixed(0)}%.`, probableResult: 'Smaller drawdowns in crises.', urgency: 'Medium' });
  if (m.riskScore > 70) suggestions.push({ action: 'Lower overall volatility', reason: `Risk score ${m.riskScore}/100, volatility ${(m.portVolAnnual * 100).toFixed(0)}% a year.`, probableResult: 'Narrower range of outcomes.', urgency: 'High' });
  if (!suggestions.length) suggestions.push({ action: 'Hold the current allocation and rebalance yearly', reason: `Risk score ${m.riskScore}/100 is within normal bounds.`, probableResult: 'Keeps the risk level stable.', urgency: 'Low' });

  return NextResponse.json({
    metrics: m,
    ai: {
      narrativeSummary: `Median projected growth is ${(m.projectedCAGR * 100).toFixed(1)}% a year with ${(m.portVolAnnual * 100).toFixed(0)}% annual volatility. There is a ${(m.probLoss * 100).toFixed(0)}% modelled chance of ending below the amount invested. (AI commentary unavailable — rule-based summary.)`,
      topRisk: top && top.weight > 0.35 ? `Concentration: ${top.symbol} is ${(top.weight * 100).toFixed(0)}% of the portfolio.` : 'Broad market declines, which affect most holdings together.',
      macroImpact: `Risk-free rate used: ${(m.macro.riskFreeRateAnnual * 100).toFixed(1)}%${isNum(m.macro.VIX) ? `; VIX ${m.macro.VIX.toFixed(1)}` : ''}.`,
      suggestions,
      allocationVerdict: m.HHI > 0.35 ? 'Concentrated' : 'Well-diversified',
    },
  });
}
