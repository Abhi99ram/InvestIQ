// Composite engine: combines the fundamental, technical, macro (and, when available, news/event)
// layers into one deterministic score. The AI narrative explains the numbers but never changes them.
//
// Scoring
//   Each layer returns score ∈ [-1, 1] and coverage ∈ [0, 1] (share of its inputs that had data).
//   Effective weight = base weight × coverage, so missing data reduces influence instead of
//   adding points. The composite is then shrunk toward neutral when overall coverage is low.
//   Score 0–100 = 50 + 50 × composite. This is a ranking score, NOT a probability of profit;
//   the track record (/api/track-record) shows how each score band has actually performed.
import { analyzeFundamentals } from './fundamental';
import { analyzeTechnicals } from './technical';
import { analyzeMacro, fetchMacroEnvironment } from './macro';
import { validateAndSanitizeAnalysis } from './validator';
import { getValuationBaseline } from './valuationBaseline';
import { callAI } from '../../app/lib/ai-provider';
import { formatPrice } from '../market';
import { clamp, isNum } from './math';

export const MODEL_VERSION = '2.1';

// Price-trend weight was reduced after backtests showed weak predictive power among large caps.
export const LAYER_WEIGHTS = { fundamental: 0.45, technical: 0.25, macro: 0.15, news: 0.15 };

export const DISCLAIMER = 'Educational research tool, not investment advice. Scores rank how well current data lines up; they do not guarantee returns. Consult a SEBI-registered adviser before investing.';

export function signalFor(score100, { coverage, fundamental, technical, redFlags = 0 }) {
  if (score100 >= 72 && coverage >= 0.75 && fundamental > 0 && technical > 0 && redFlags === 0) return 'HIGH CONVICTION BUY';
  if (score100 >= 60) return 'ACCUMULATE';
  if (score100 > 42) return 'HOLD';
  if (score100 > 30) return 'REDUCE';
  return 'AVOID / SELL';
}

export function combineLayers(layers) {
  let num = 0, eff = 0, base = 0;
  const contributions = {};
  for (const [name, weight] of Object.entries(LAYER_WEIGHTS)) {
    const layer = layers[name];
    if (!layer) continue; // layer not computed at all (e.g. news unavailable) — excluded from the base
    base += weight;
    if (!isNum(layer.score) || !(layer.coverage > 0)) continue;
    const w = weight * layer.coverage;
    num += w * layer.score;
    eff += w;
    contributions[name] = { weight: w, score: layer.score };
  }
  const raw = eff ? num / eff : 0;
  const coverage = base ? eff / base : 0;
  const composite = clamp(raw * (0.4 + 0.6 * coverage));
  for (const c of Object.values(contributions)) c.share = eff ? c.weight / eff : 0;
  return { composite, raw, coverage, contributions };
}

/** Volatility-based trade plan over a ~3-month horizon. */
export function buildTradePlan({ cmp, technical, currency, riskPerTrade = 0.01, maxPosition = 0.1 }) {
  const atr = technical?.atr14;
  if (!isNum(cmp) || !isNum(atr) || atr <= 0) return null;
  const horizonDays = 63;
  const sigma = isNum(technical.volatility) ? technical.volatility * Math.sqrt(horizonDays / 252) : null;

  // If price is stretched well above the 50-day EMA, suggest waiting for a pullback.
  let entry = cmp;
  let entryNote = 'Near current price';
  if (isNum(technical.ema50) && cmp - technical.ema50 > 1.5 * atr) {
    entry = technical.ema50 + 0.5 * atr;
    entryNote = 'Price is stretched; consider waiting for a pullback toward the 50-day EMA';
  }
  const stopLoss = entry - 2.5 * atr;
  const target = sigma ? cmp * (1 + sigma) : entry + 4 * atr;
  const risk = entry - stopLoss;
  const riskReward = risk > 0 ? (target - entry) / risk : null;
  const stopDistance = risk / entry;
  const positionSize = stopDistance > 0 ? Math.min(riskPerTrade / stopDistance, maxPosition) : null;

  return {
    horizon: '3 months',
    entry,
    entryNote,
    stopLoss,
    target,
    riskReward,
    stopDistance,
    expectedRange: sigma ? { low: cmp * (1 - sigma), high: cmp * (1 + sigma), sigma } : null,
    positionSize,
    positionNote: positionSize != null
      ? `Risking ${(riskPerTrade * 100).toFixed(0)}% of capital with this stop implies at most ${(positionSize * 100).toFixed(1)}% of the portfolio in this stock${positionSize >= maxPosition ? ' (capped)' : ''}.`
      : null,
    warning: riskReward != null && riskReward < 1.5 ? 'Reward does not clearly justify the risk at this price.' : null,
    formatted: {
      entry: formatPrice(entry, currency),
      stopLoss: formatPrice(stopLoss, currency),
      target: formatPrice(target, currency),
    },
  };
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

async function writeNarrative({ symbol, fundamentals, layers, combined, score100, signal, plan, news }) {
  const f = layers.fundamental, t = layers.technical, m = layers.macro, n = layers.news;
  const facts = {
    company: fundamentals.name, sector: fundamentals.sector, industry: fundamentals.industry,
    price: fundamentals.currentPrice, currency: fundamentals.currency,
    score: score100, signal, dataCoverage: Math.round(combined.coverage * 100) + '%',
    fundamental: { verdict: f.verdict, method: f.method, fairValueRange: f.fairValueRange, roe: f.roe, debtToEquity: f.debtToEquity, revenueGrowth: f.revenueGrowth, pe: f.pe },
    technical: { verdict: t.verdict, rsi: t.rsi14, momentum12_1: t.returns?.momentum12_1, relStrengthVsIndex6m: t.relStrength, volatility: t.volatility },
    macro: { verdict: m.verdict, drivers: m.drivers?.slice(0, 3).map(d => ({ factor: d.label, reading: d.reading, effect: d.impact > 0 ? 'supportive' : 'adverse' })) },
    news: n ? { verdict: n.verdict, topEvents: n.events?.slice(0, 4).map(e => ({ type: e.type, title: e.title, impact: e.impact })) } : null,
    plan: plan ? { stopLoss: plan.stopLoss, target: plan.target, riskReward: plan.riskReward } : null,
  };
  const headlines = (news || []).slice(0, 8).map(a => `- ${a.title} (${a.source || 'news'})`).join('\n');

  const prompt = `You are an equity research analyst. Explain this deterministic model output for ${symbol} to a retail investor.
Rules: use ONLY the numbers in FACTS (do not invent prices, targets or statistics); do not change the score or signal; be balanced and mention the main risk; no guarantees; plain English; each field 1-2 sentences.

FACTS:
${JSON.stringify(facts)}

RECENT HEADLINES (context only):
${headlines || '- none available'}

Return JSON: {"summary": "...", "fundamental": "...", "technical": "...", "macro": "...", "risks": ["...", "..."]}`;

  const res = await withTimeout(callAI([{ role: 'user', content: prompt }], { temperature: 0.2, max_tokens: 700, response_format: { type: 'json_object' } }), 15000);
  const text = res.content.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const parsed = JSON.parse(text);
  return {
    summary: String(parsed.summary || '').slice(0, 600),
    fundamental: String(parsed.fundamental || '').slice(0, 400),
    technical: String(parsed.technical || '').slice(0, 400),
    macro: String(parsed.macro || '').slice(0, 400),
    risks: Array.isArray(parsed.risks) ? parsed.risks.slice(0, 4).map(r => String(r).slice(0, 200)) : [],
    provider: res.provider,
  };
}

/**
 * inputs:  from loadAnalysisInputs() → { fundamentals, bars, benchmark, benchmarkBars }
 * options: { narrative, news: [{title, source}], newsLayer: from analyzeNews() | null, geoNewsStress: number | null }
 */
export async function generateTriLayerAnalysis(symbol, inputs, options = {}) {
  const { fundamentals, bars, benchmark, benchmarkBars } = inputs;
  const macroEnv = await fetchMacroEnvironment().catch(() => null);
  const usRiskFree = macroEnv?.us10yr?.price ? macroEnv.us10yr.price / 100 : undefined;

  const technical = analyzeTechnicals(bars, benchmarkBars);
  const baseline = await getValuationBaseline(fundamentals.currency, { usRiskFree }).catch(() => null);
  const fundamental = analyzeFundamentals(fundamentals, { usRiskFree, baseline });
  const macro = analyzeMacro(macroEnv, fundamentals, { geoNewsStress: options.geoNewsStress ?? options.newsLayer?.geoStress });
  const layers = { fundamental, technical, macro };
  if (options.newsLayer) layers.news = options.newsLayer;

  const combined = combineLayers(layers);
  const score100 = Math.round(50 + 50 * combined.composite);
  const signal = signalFor(score100, { coverage: combined.coverage, fundamental: fundamental.score ?? 0, technical: technical.score ?? 0, redFlags: fundamental.redFlags?.length || 0 });
  const cmp = fundamentals.currentPrice ?? technical.currentPrice ?? null;
  const plan = buildTradePlan({ cmp, technical, currency: fundamentals.currency });

  const notes = [...(fundamentals.notes || [])];
  if (isNum(fundamental.score) && isNum(technical.score) && Math.sign(fundamental.score) !== Math.sign(technical.score)
    && Math.abs(fundamental.score) > 0.3 && Math.abs(technical.score) > 0.3) {
    notes.push('Fundamentals and price trend disagree strongly — treat the signal with extra caution.');
  }
  if (fundamental.redFlags?.length && score100 >= 72) notes.push(`Top rating withheld because of red flags: ${fundamental.redFlags.join('; ')}.`);
  if (combined.coverage < 0.6) notes.push(`Only ${Math.round(combined.coverage * 100)}% of the model's inputs were available, so the score is pulled toward HOLD.`);
  if (macro.missing?.length) notes.push(`Macro data unavailable for: ${macro.missing.join(', ')}.`);

  let narrative = null;
  if (options.narrative !== false) {
    narrative = await writeNarrative({ symbol, fundamentals, layers, combined, score100, signal, plan, news: options.news }).catch(err => {
      console.warn('[Narrative] skipped:', err.message);
      return null;
    });
  }

  const raw = {
    symbol,
    name: fundamentals.name,
    sector: fundamentals.sector,
    industry: fundamentals.industry,
    currency: fundamentals.currency,
    currentPrice: cmp,
    confidenceScore: score100,
    compositeScore: combined.composite,
    coverage: combined.coverage,
    contributions: combined.contributions,
    weights: LAYER_WEIGHTS,
    signal,
    isHighConviction: signal === 'HIGH CONVICTION BUY',
    layers,
    tradePlan: plan,
    targetEntry: plan?.entry ?? null,
    targetExit: plan?.target ?? null,
    stopLoss: plan?.stopLoss ?? null,
    analyst: fundamentals.analystTarget ? { target: fundamentals.analystTarget, count: fundamentals.analystCount, view: fundamentals.recommendationKey } : null,
    benchmark,
    benchmarkPrice: benchmarkBars?.length ? benchmarkBars[benchmarkBars.length - 1].close : null,
    notes,
    narrative,
    dataQuality: {
      quoteTime: fundamentals.quoteTime,
      marketState: fundamentals.marketState,
      lastBarDate: technical.lastBarDate || null,
      sessions: technical.sessions || 0,
      macroSnapshotAt: macro.snapshotAt,
      sources: ['Yahoo Finance (prices, fundamentals)', 'Yahoo Finance (macro: yields, FX, oil, gold, VIX)', ...(layers.news ? ['News RSS (ET, Mint, CNBC, WSJ, Google News)'] : [])],
    },
    modelVersion: MODEL_VERSION,
    disclaimer: DISCLAIMER,
    generatedAt: new Date().toISOString(),
  };

  return validateAndSanitizeAnalysis(raw);
}
