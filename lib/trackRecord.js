// Signal track record: every analysis is logged once per symbol per day (the FIRST signal of
// the day is kept, so results can't be cherry-picked), then a daily job fills in what the
// stock and its benchmark actually did 5, 20 and 60 trading sessions later.
//
// The table is created on first use with plain SQL (CREATE TABLE IF NOT EXISTS), so it needs
// no migration and never touches existing tables.
import crypto from 'crypto';
import { prisma } from './prisma';
import { loadDailyBars } from './engine/data';
import { isNum } from './engine/math';

export const HORIZONS = [5, 20, 60];

let ready = null;
export function ensureSignalTable() {
  if (!ready) {
    ready = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS signal_log (
          id TEXT PRIMARY KEY,
          symbol TEXT NOT NULL,
          day DATE NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          source TEXT NOT NULL DEFAULT 'user',
          price DOUBLE PRECISION NOT NULL,
          currency TEXT,
          score INTEGER NOT NULL,
          signal TEXT NOT NULL,
          coverage DOUBLE PRECISION,
          s_fundamental DOUBLE PRECISION,
          s_technical DOUBLE PRECISION,
          s_macro DOUBLE PRECISION,
          s_news DOUBLE PRECISION,
          benchmark TEXT,
          bench_price DOUBLE PRECISION,
          model_version TEXT NOT NULL,
          ret_5 DOUBLE PRECISION, ret_20 DOUBLE PRECISION, ret_60 DOUBLE PRECISION,
          bench_5 DOUBLE PRECISION, bench_20 DOUBLE PRECISION, bench_60 DOUBLE PRECISION,
          evaluated_at TIMESTAMPTZ,
          UNIQUE (symbol, day, model_version)
        )`);
      await prisma.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS signal_log_created_idx ON signal_log (created_at)');
    })().catch((err) => {
      ready = null; // retry on the next call
      throw err;
    });
  }
  return ready;
}

const num = (x) => (isNum(x) ? x : null);

/** Store the first signal of the day for this symbol + model version. Never throws. */
export async function logSignal(analysis, { source = 'user' } = {}) {
  try {
    if (!analysis?.symbol || !isNum(analysis.currentPrice) || !isNum(analysis.confidenceScore)) return false;
    await ensureSignalTable();
    const day = new Date().toISOString().slice(0, 10);
    const L = analysis.layers || {};
    await prisma.$executeRaw`
      INSERT INTO signal_log (id, symbol, day, source, price, currency, score, signal, coverage,
        s_fundamental, s_technical, s_macro, s_news, benchmark, bench_price, model_version)
      VALUES (${crypto.randomUUID()}, ${analysis.symbol}, ${day}::date, ${source}, ${analysis.currentPrice},
        ${analysis.currency || null}, ${analysis.confidenceScore}, ${analysis.signal}, ${num(analysis.coverage)},
        ${num(L.fundamental?.score)}, ${num(L.technical?.score)}, ${num(L.macro?.score)}, ${num(L.news?.score)},
        ${analysis.benchmark || null}, ${num(analysis.benchmarkPrice)}, ${analysis.modelVersion || 'unknown'})
      ON CONFLICT (symbol, day, model_version) DO NOTHING`;
    return true;
  } catch (err) {
    console.warn('[TrackRecord] log failed:', err.message);
    return false;
  }
}

/** Index of the last bar on or before `day` (YYYY-MM-DD). */
function barIndexOnOrBefore(bars, day) {
  let idx = -1;
  for (let i = 0; i < bars.length; i++) {
    if (bars[i].date.slice(0, 10) <= day) idx = i; else break;
  }
  return idx;
}

export function forwardReturns(bars, day, basePrice) {
  const out = {};
  const i0 = barIndexOnOrBefore(bars, day);
  if (i0 < 0) return out;
  const base = isNum(basePrice) && basePrice > 0 ? basePrice : bars[i0].close;
  for (const h of HORIZONS) {
    const bar = bars[i0 + h];
    if (bar && bar.close > 0) out[h] = bar.close / base - 1;
  }
  return out;
}

/** Fill in forward returns for signals old enough to have them. Returns a summary. */
export async function evaluatePendingSignals({ limit = 2000 } = {}) {
  await ensureSignalTable();
  const rows = await prisma.$queryRaw`
    SELECT id, symbol, day, price, benchmark, bench_price, ret_5, ret_20, ret_60
    FROM signal_log
    WHERE ret_60 IS NULL AND created_at < now() - interval '6 days'
    ORDER BY created_at ASC
    LIMIT ${limit}`;
  if (!rows.length) return { checked: 0, updated: 0 };

  const symbols = [...new Set(rows.flatMap(r => [r.symbol, r.benchmark].filter(Boolean)))];
  const barsBySymbol = {};
  const oldest = rows.reduce((m, r) => (r.day < m ? r.day : m), rows[0].day);
  const years = Math.min(5, Math.max(1, (Date.now() - new Date(oldest).getTime()) / (365 * 864e5) + 0.2));
  for (let i = 0; i < symbols.length; i += 6) {
    await Promise.all(symbols.slice(i, i + 6).map(async (s) => {
      barsBySymbol[s] = await loadDailyBars(s, years).catch(() => []);
    }));
  }

  let updated = 0;
  for (const r of rows) {
    const day = new Date(r.day).toISOString().slice(0, 10);
    const own = forwardReturns(barsBySymbol[r.symbol] || [], day, r.price);
    const bench = r.benchmark ? forwardReturns(barsBySymbol[r.benchmark] || [], day, r.bench_price) : {};
    const next = {
      ret_5: own[5] ?? r.ret_5, ret_20: own[20] ?? r.ret_20, ret_60: own[60] ?? r.ret_60,
      bench_5: bench[5] ?? null, bench_20: bench[20] ?? null, bench_60: bench[60] ?? null,
    };
    if (next.ret_5 == null && next.ret_20 == null && next.ret_60 == null) continue;
    await prisma.$executeRaw`
      UPDATE signal_log SET
        ret_5 = ${num(next.ret_5)}, ret_20 = ${num(next.ret_20)}, ret_60 = ${num(next.ret_60)},
        bench_5 = COALESCE(${num(next.bench_5)}, bench_5), bench_20 = COALESCE(${num(next.bench_20)}, bench_20),
        bench_60 = COALESCE(${num(next.bench_60)}, bench_60),
        evaluated_at = CASE WHEN ${num(next.ret_60)}::double precision IS NOT NULL THEN now() ELSE evaluated_at END
      WHERE id = ${r.id}`;
    updated++;
  }
  return { checked: rows.length, updated };
}

const SIGNAL_ORDER = ['HIGH CONVICTION BUY', 'ACCUMULATE', 'HOLD', 'REDUCE', 'AVOID / SELL'];

function stats(rows, h) {
  const v = rows.filter(r => isNum(r[`ret_${h}`]));
  if (!v.length) return { n: 0 };
  const rets = v.map(r => r[`ret_${h}`]);
  const ex = v.filter(r => isNum(r[`bench_${h}`])).map(r => r[`ret_${h}`] - r[`bench_${h}`]);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return {
    n: v.length,
    avgReturn: avg(rets),
    avgExcess: avg(ex),
    hitRate: ex.length ? ex.filter(x => x > 0).length / ex.length : null, // beat the benchmark
    winRate: rets.filter(x => x > 0).length / rets.length, // positive absolute return
  };
}

/** Aggregated performance by signal label and score band. */
export async function getTrackRecord({ modelVersion } = {}) {
  await ensureSignalTable();
  const rows = modelVersion
    ? await prisma.$queryRaw`SELECT * FROM signal_log WHERE model_version = ${modelVersion} ORDER BY created_at DESC LIMIT 10000`
    : await prisma.$queryRaw`SELECT * FROM signal_log ORDER BY created_at DESC LIMIT 10000`;

  const bySignal = SIGNAL_ORDER.map(signal => {
    const g = rows.filter(r => r.signal === signal);
    return { signal, total: g.length, h5: stats(g, 5), h20: stats(g, 20), h60: stats(g, 60) };
  });
  const bands = [[80, 101, '80–100'], [70, 80, '70–79'], [60, 70, '60–69'], [50, 60, '50–59'], [40, 50, '40–49'], [0, 40, '0–39']];
  const byScore = bands.map(([lo, hi, label]) => {
    const g = rows.filter(r => r.score >= lo && r.score < hi);
    return { band: label, total: g.length, h20: stats(g, 20), h60: stats(g, 60) };
  });

  // Latest daily scan of the fixed universe, ranked by score (a simple screener).
  const dayKey = (d) => (d instanceof Date ? d.toISOString() : String(d)).slice(0, 10);
  const universe = rows.filter(r => r.source === 'universe');
  const scanDay = universe.length ? dayKey(universe[0].day) : null;
  const scanVersion = universe[0]?.model_version;
  const latestScan = universe
    .filter(r => dayKey(r.day) === scanDay && r.model_version === scanVersion)
    .sort((a, b) => b.score - a.score)
    .map(r => ({
      symbol: r.symbol, signal: r.signal, score: r.score, price: r.price, currency: r.currency, coverage: r.coverage,
      fundamental: r.s_fundamental, technical: r.s_technical, macro: r.s_macro,
    }));

  return {
    latestScan: { day: scanDay, modelVersion: scanVersion || null, rows: latestScan },
    totals: {
      signals: rows.length,
      evaluated20: rows.filter(r => isNum(r.ret_20)).length,
      evaluated60: rows.filter(r => isNum(r.ret_60)).length,
      symbols: new Set(rows.map(r => r.symbol)).size,
      since: rows.length ? rows[rows.length - 1].created_at : null,
    },
    all: { h5: stats(rows, 5), h20: stats(rows, 20), h60: stats(rows, 60) },
    bySignal,
    byScore,
    recent: rows.slice(0, 40).map(r => ({
      symbol: r.symbol, day: r.day, signal: r.signal, score: r.score, price: r.price, currency: r.currency,
      ret_20: r.ret_20, ret_60: r.ret_60, bench_20: r.bench_20, bench_60: r.bench_60, source: r.source,
    })),
  };
}
