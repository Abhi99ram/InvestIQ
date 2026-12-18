import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  repairCorrelation, symmetricEigen, cholesky, buildRiskModel, simulatePortfolio, tailRisk,
  stressTest, estimateIndianTax, estimateBeta, logReturns, convertSeries, makeRng,
} from '../lib/simulator.js';

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} !≈ ${b} (±${tol})`);

function series(n, { drift = 0.008, vol = 0.05, seed = 1, start = 100, from = 2010 } = {}) {
  const rng = makeRng(seed);
  const m = new Map();
  let p = start;
  for (let i = 0; i < n; i++) {
    const y = from + Math.floor(i / 12), mo = (i % 12) + 1;
    m.set(`${y}-${String(mo).padStart(2, '0')}`, p);
    p *= Math.exp(drift + vol * rng.normal());
  }
  return m;
}

test('repairCorrelation turns an invalid matrix into a valid one', () => {
  const bad = [[1, 0.9, -0.9], [0.9, 1, 0.9], [-0.9, 0.9, 1]];
  assert.ok(Math.min(...symmetricEigen(bad).values) < 0);
  const fixed = repairCorrelation(bad);
  assert.ok(Math.min(...symmetricEigen(fixed).values) > -1e-9);
  fixed.forEach((r, i) => near(r[i], 1, 1e-9));
  const L = cholesky(fixed);
  assert.ok(L.every(r => r.every(Number.isFinite)));
});

test('beta of an asset against itself is ~1; FX conversion multiplies by the rate', () => {
  const s = logReturns(series(120));
  near(estimateBeta(s, s).raw, 1, 1e-9);
  const c = convertSeries(new Map([['2020-01', 10]]), new Map([['2020-01', 80]]));
  assert.equal(c.get('2020-01'), 800);
});

test('Monte Carlo mean matches the expected return assumption despite the crash regime', () => {
  const sim = simulatePortfolio({
    weights: [1], expectedAnnual: [0.1], volsMonthly: [0.2 / Math.sqrt(12)], corr: [[1]], kinds: ['equity'],
    startValue: 100, years: 1, paths: 20000, seed: 7,
  });
  const mean = sim.terminal.reduce((a, b) => a + b, 0) / sim.terminal.length;
  near(mean, 110, 1.5);
  // Median below mean (volatility drag), losses possible but never below zero.
  assert.ok(sim.terminal[10000] < mean);
  assert.ok(sim.terminal[0] > 0);
  const { var95, cvar95 } = tailRisk(sim.oneYear, 100);
  assert.ok(var95 > 15 && var95 < 40, `VaR ${var95}`);
  assert.ok(cvar95 > var95);
});

test('same inputs and seed give the same result', () => {
  const args = { weights: [0.5, 0.5], expectedAnnual: [0.1, 0.05], volsMonthly: [0.06, 0.04], corr: [[1, 0.3], [0.3, 1]], kinds: ['equity', 'commodity'], startValue: 1000, years: 3, paths: 2000, seed: 99 };
  assert.equal(simulatePortfolio(args).terminal[1000], simulatePortfolio(args).terminal[1000]);
});

test('risk model uses history for vol and falls back when history is short', () => {
  const a = { returns: logReturns(series(121, { vol: 0.06, seed: 2 })), kind: 'equity' };
  const b = { returns: logReturns(series(6, { seed: 3 })), kind: 'commodity' };
  const r = buildRiskModel([a, b]);
  near(r.vols[0].monthly, 0.06, 0.012);
  assert.equal(r.vols[1].limited, true);
  near(r.corr[0][1], r.corr[1][0], 1e-12);
});

test('stress test uses real prices when available, else beta × index', () => {
  const own = new Map([['2007-12', 100], ['2009-02', 40], ['2020-01', 100], ['2020-03', 70], ['2021-12', 100], ['2022-09', 80]]);
  const idx = new Map([['2007-12', 100], ['2009-02', 50], ['2020-01', 100], ['2020-03', 70], ['2021-12', 100], ['2022-09', 90]]);
  const young = new Map([['2020-01', 100], ['2020-03', 50], ['2021-12', 100], ['2022-09', 60]]);
  const res = stressTest([
    { weight: 0.5, series: own, proxy: idx, beta: 1 },
    { weight: 0.5, series: young, proxy: idx, beta: 1.2 },
  ]);
  const gfc = res[0];
  near(gfc.portfolioReturn, 0.5 * -0.6 + 0.5 * (1.2 * -0.5), 1e-9);
  assert.equal(gfc.basis, 'actual prices + index proxy');
  near(res[1].portfolioReturn, 0.5 * -0.3 + 0.5 * -0.5, 1e-9);
});

test('Indian tax: LTCG exemption, STCG, and other assets', () => {
  near(estimateIndianTax({ gainIndianEquity: 225000, gainOther: 0, years: 2 }), 12500, 1e-6);
  near(estimateIndianTax({ gainIndianEquity: 100000, gainOther: 0, years: 0.5 }), 20000, 1e-6);
  near(estimateIndianTax({ gainIndianEquity: 0, gainOther: 100000, years: 3 }), 12500, 1e-6);
  assert.equal(estimateIndianTax({ gainIndianEquity: -5, gainOther: -5, years: 3 }), 0);
});

test('monthly bars stamped at Indian midnight land in the right month', async () => {
  const { monthKey } = await import('../lib/simulator.js');
  assert.equal(monthKey('2020-02-29T18:30:00.000Z'), '2020-03'); // NSE bar for March
  assert.equal(monthKey('2020-03-01T05:00:00.000Z'), '2020-03'); // NYSE bar for March
  assert.equal(monthKey('2020-03-01T00:00:00.000Z'), '2020-03'); // FX bar
});
