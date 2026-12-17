import { test } from 'node:test';
import assert from 'node:assert/strict';

import { clamp, weightedScore } from '../lib/engine/math.js';
import { calculateRSI, calculateEMA, calculateATR, trailingReturn, analyzeTechnicals } from '../lib/engine/technical.js';
import { costOfEquity, twoStageDCF, justifiedPB, isFinancialBusiness } from '../lib/engine/fundamental.js';
import { signalFor, combineLayers, buildTradePlan } from '../lib/engine/confluence.js';
import { classifyHeadline, companyAliases, measureGeoStress, analyzeNews } from '../lib/engine/news.js';
import { backtestTechnical } from '../lib/backtest.js';

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} !≈ ${b}`);

/** Deterministic synthetic daily bars with drift and noise. */
function makeBars(n, { start = 100, drift = 0.0004, seed = 7 } = {}) {
  let s = seed, p = start;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  const bars = [];
  const t0 = Date.UTC(2015, 0, 1);
  for (let i = 0; i < n; i++) {
    const r = drift + rnd() * 0.03;
    const o = p;
    p = p * (1 + r);
    bars.push({ date: new Date(t0 + i * 86400000).toISOString().slice(0, 10), open: o, high: Math.max(o, p) * 1.005, low: Math.min(o, p) * 0.995, close: p, volume: 1e6 });
  }
  return bars;
}

// ── math ─────────────────────────────────────────────────────────────────────
test('weightedScore renormalises over available parts and reports coverage', () => {
  const r = weightedScore([{ score: 1, weight: 1 }, { score: null, weight: 1 }, { score: 0, weight: 2 }]);
  close(r.score, 1 / 3);
  close(r.coverage, 3 / 4);
  assert.deepEqual(weightedScore([{ score: null, weight: 1 }]), { score: null, coverage: 0 });
  assert.equal(clamp(5), 1);
  assert.equal(clamp(-5), -1);
});

// ── technicals ───────────────────────────────────────────────────────────────
test('RSI is 100 for a rising series, 0 for a falling one, ~50 for alternating moves', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  const down = up.slice().reverse();
  const alt = Array.from({ length: 200 }, (_, i) => 100 + (i % 2));
  assert.equal(calculateRSI(up), 100);
  close(calculateRSI(down), 0);
  close(calculateRSI(alt), 50, 3);
  assert.equal(calculateRSI([1, 2, 3]), null);
});

test('EMA of a constant series is that constant; ATR of a fixed range is that range', () => {
  const ema = calculateEMA(Array(50).fill(10), 20);
  close(Array.isArray(ema) ? ema.at(-1) : ema, 10);
  const bars = Array.from({ length: 40 }, () => ({ high: 11, low: 9, close: 10 }));
  close(calculateATR(bars, 14), 2);
});

test('trailingReturn measures n-session return, optionally skipping recent sessions', () => {
  const s = [100, 110, 121, 133.1];
  close(trailingReturn(s, 3), 0.331);
  close(trailingReturn(s, 2, 1), 0.21);
});

test('analyzeTechnicals returns a bounded score and refuses short histories', () => {
  const t = analyzeTechnicals(makeBars(400), makeBars(400, { seed: 11 }));
  assert.ok(t.score >= -1 && t.score <= 1);
  assert.ok(t.coverage > 0.9);
  assert.ok(t.rsi14 >= 0 && t.rsi14 <= 100);
  const short = analyzeTechnicals(makeBars(30));
  assert.equal(short.score, null);
  assert.equal(short.coverage, 0);
});

// ── fundamentals ─────────────────────────────────────────────────────────────
test('cost of equity clamps beta and uses the market risk premium', () => {
  assert.ok(costOfEquity('USD', 5, 0.04) <= 0.04 + 1.6 * 0.05 + 1e-9);
  assert.ok(costOfEquity('USD', 0.1, 0.04) >= 0.04 + 0.8 * 0.05 - 1e-9);
  close(costOfEquity('USD', null, 0.04), 0.09);
});

test('two-stage DCF equals a Gordon model when growth equals terminal growth', () => {
  const v = twoStageDCF({ fcf: 100, shares: 1, growth: 0.03, discount: 0.09, terminal: 0.03 });
  close(v, (100 * 1.03) / (0.09 - 0.03), 1e-6);
  assert.equal(twoStageDCF({ fcf: -5, shares: 1, growth: 0.1, discount: 0.1, terminal: 0.03 }), null);
  assert.equal(twoStageDCF({ fcf: 5, shares: 1, growth: 0.1, discount: 0.03, terminal: 0.03 }), null);
});

test('justified P/B: ROE equal to COE is worth book value; banks are detected', () => {
  close(justifiedPB({ bookValuePerShare: 100, roe: 0.12, coe: 0.12, growth: 0.06 }), 100);
  assert.ok(justifiedPB({ bookValuePerShare: 100, roe: 0.2, coe: 0.12, growth: 0.06 }) > 100);
  assert.ok(isFinancialBusiness('Financial Services', 'Banks - Regional'));
  assert.ok(!isFinancialBusiness('Technology', 'Information Technology Services'));
});

// ── scoring ──────────────────────────────────────────────────────────────────
test('signal thresholds and the red-flag gate', () => {
  const good = { coverage: 0.9, fundamental: 0.5, technical: 0.3 };
  assert.equal(signalFor(80, good), 'HIGH CONVICTION BUY');
  assert.equal(signalFor(80, { ...good, redFlags: 1 }), 'ACCUMULATE');
  assert.equal(signalFor(80, { ...good, coverage: 0.5 }), 'ACCUMULATE');
  assert.equal(signalFor(50, good), 'HOLD');
  assert.equal(signalFor(35, good), 'REDUCE');
  assert.equal(signalFor(20, good), 'AVOID / SELL');
});

test('combineLayers shrinks toward neutral when data is missing', () => {
  const full = combineLayers({
    fundamental: { score: 0.5, coverage: 1 }, technical: { score: 0.5, coverage: 1 },
    macro: { score: 0.5, coverage: 1 }, news: { score: 0.5, coverage: 1 },
  });
  close(full.composite, 0.5);
  close(full.coverage, 1);
  const partial = combineLayers({
    fundamental: { score: 0.5, coverage: 0.5 }, technical: { score: 0.5, coverage: 1 },
    macro: { score: null, coverage: 0 }, news: { score: 0.5, coverage: 1 },
  });
  assert.ok(partial.composite < full.composite && partial.composite > 0);
  // A layer that was never computed is excluded from the base rather than counted as missing.
  const noNews = combineLayers({
    fundamental: { score: 0.5, coverage: 1 }, technical: { score: 0.5, coverage: 1 }, macro: { score: 0.5, coverage: 1 },
  });
  close(noNews.coverage, 1);
});

test('trade plan: stop 2.5 ATR below entry, position sized to 1% risk and capped at 10%', () => {
  const p = buildTradePlan({ cmp: 100, technical: { atr14: 2, volatility: 0.3, ema50: 99 }, currency: 'INR' });
  close(p.stopLoss, 95);
  assert.ok(p.positionSize <= 0.1 + 1e-9);
  close(p.positionSize, Math.min(0.01 / 0.05, 0.1));
  assert.equal(buildTradePlan({ cmp: 100, technical: {} }), null);
});

// ── news ─────────────────────────────────────────────────────────────────────
test('headline classifier picks up the material event', () => {
  assert.equal(classifyHeadline('Infosys cuts FY26 revenue guidance amid weak demand').type, 'guidance_down');
  assert.equal(classifyHeadline('HCL Tech raises full-year revenue guidance').type, 'guidance_up');
  assert.equal(classifyHeadline('TCS Q3 results: Net profit jumps 12% YoY, beats estimates').type, 'earnings_beat');
  assert.equal(classifyHeadline('SEBI bars promoters, orders forensic audit').impact < 0, true);
  assert.ok(companyAliases('AAPL', 'Apple Inc.').includes('apple'));
});

test('geo stress is share-based: background conflict news reads as normal', () => {
  const now = new Date().toUTCString();
  const filler = Array.from({ length: 95 }, (_, i) => ({ title: `Company ${i} opens new office`, pubDate: now }));
  const quiet = measureGeoStress([...filler, ...Array.from({ length: 5 }, (_, i) => ({ title: `Missile strike hits city ${i}`, pubDate: now }))]);
  const tense = measureGeoStress([...filler.slice(0, 70), ...Array.from({ length: 30 }, (_, i) => ({ title: `Missile strike hits city ${i}`, pubDate: now }))]);
  assert.ok(Math.abs(quiet.stress) < 0.3, `quiet ${quiet.stress}`);
  assert.ok(tense.stress > 0.9, `tense ${tense.stress}`);
  assert.equal(measureGeoStress([]).stress, null);
});

test('analyzeNews is neutral without news and bounded with it', () => {
  const none = analyzeNews({ symbol: 'TCS.NS', name: 'Tata Consultancy Services', companyNews: [] });
  assert.equal(none.score, 0);
  const now = new Date().toUTCString();
  const bad = analyzeNews({ symbol: 'TCS.NS', name: 'Tata Consultancy Services', companyNews: [
    { title: 'TCS cuts revenue guidance', pubDate: now }, { title: 'TCS Q2 profit misses estimates', pubDate: now },
  ] });
  assert.ok(bad.score < 0 && bad.score > -1);
});

// ── backtest ─────────────────────────────────────────────────────────────────
test('walk-forward backtest runs on synthetic data without look-ahead errors', () => {
  const r = backtestTechnical(makeBars(1500), makeBars(1500, { seed: 3 }));
  assert.ok(!r.error, r.error);
  assert.ok(Array.isArray(r.bands));
});

// ── track record ─────────────────────────────────────────────────────────────
test('forward returns use the signal price and count sessions after the signal day', async () => {
  const { forwardReturns } = await import('../lib/trackRecord.js');
  const bars = Array.from({ length: 80 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10),
    close: 100 + i,
  }));
  const r = forwardReturns(bars, '2026-01-01', 100);
  close(r[5], 0.05);
  close(r[20], 0.2);
  close(r[60], 0.6);
  const early = forwardReturns(bars, '2026-03-15', 100);
  assert.equal(early[60], undefined); // not enough sessions yet → stays pending
});
