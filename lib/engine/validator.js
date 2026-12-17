// Final sanity checks before an analysis leaves the server. This NEVER changes a layer's
// verdict based on wording — it only removes impossible numbers and records what it fixed.
import { formatPrice, resolveCurrency } from '../market';
import { isNum } from './math';

export { resolveCurrency };

function finiteOrNull(obj, keys, errors, label) {
  for (const k of keys) {
    if (obj[k] != null && !isNum(obj[k])) {
      errors.push(`${label}.${k} was not a finite number`);
      obj[k] = null;
    }
  }
}

export function validateAndSanitizeAnalysis(raw) {
  const payload = JSON.parse(JSON.stringify(raw));
  const errors = [];
  const currency = payload.currency || resolveCurrency(payload.symbol);
  const cmp = payload.currentPrice;

  const f = payload.layers?.fundamental;
  const t = payload.layers?.technical;
  if (f) finiteOrNull(f, ['intrinsicValue', 'upside', 'premiumDiscount', 'marginOfSafety', 'debtToEquity', 'fcfYield', 'score'], errors, 'fundamental');
  if (t) finiteOrNull(t, ['ema200', 'ema50', 'rsi14', 'atr14', 'volatility', 'score'], errors, 'technical');

  // A fair-value range must be ordered bear ≤ base ≤ bull.
  const r = f?.fairValueRange;
  if (r && isNum(r.bear) && isNum(r.base) && isNum(r.bull) && !(r.bear <= r.base && r.base <= r.bull)) {
    errors.push('Fair value range was not ordered; sorted');
    [r.bear, r.base, r.bull] = [r.bear, r.base, r.bull].sort((a, b) => a - b);
  }
  // Absurd valuations (>10x or <1/10 of price) are almost always bad input data.
  if (f && isNum(f.intrinsicValue) && isNum(cmp) && (f.intrinsicValue > cmp * 10 || f.intrinsicValue < cmp / 10)) {
    errors.push('Valuation outside 0.1x–10x of price; treated as unreliable');
    f.valuationUnreliable = true;
  }

  const plan = payload.tradePlan;
  if (plan) {
    if (!(plan.stopLoss < plan.entry && plan.entry > 0)) {
      errors.push('Trade plan stop was not below entry; plan removed');
      payload.tradePlan = null;
      payload.targetEntry = payload.targetExit = payload.stopLoss = null;
    } else if (plan.stopLoss <= 0) {
      plan.stopLoss = plan.entry * 0.5;
      payload.stopLoss = plan.stopLoss;
      errors.push('Stop-loss floored at 50% of entry');
    }
  }

  payload.targetEntryFormatted = payload.targetEntry != null ? formatPrice(payload.targetEntry, currency) : null;
  payload.targetExitFormatted = payload.targetExit != null ? formatPrice(payload.targetExit, currency) : null;
  payload.stopLossFormatted = payload.stopLoss != null ? formatPrice(payload.stopLoss, currency) : null;

  payload.validation = { passed: errors.length === 0, errors, verifiedAt: new Date().toISOString() };
  return payload;
}
