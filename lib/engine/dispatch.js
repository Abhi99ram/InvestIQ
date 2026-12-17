// Formats a high-conviction signal for in-app / push notification. (No SMS/email here:
// email alerts go through lib/mailer.js for the logged-in user only.)
import { formatPrice } from '../market';

export async function dispatchNotifications(analysis) {
  if (!analysis || !analysis.isHighConviction) {
    return { dispatched: false, reason: 'Signal is not HIGH CONVICTION BUY' };
  }
  const { symbol, confidenceScore, signal, currency, tradePlan } = analysis;
  const parts = [`[${signal}] ${symbol}`, `Score ${confidenceScore}/100`];
  if (tradePlan) {
    parts.push(`Entry ${formatPrice(tradePlan.entry, currency)}`, `Stop ${formatPrice(tradePlan.stopLoss, currency)}`, `Target ${formatPrice(tradePlan.target, currency)}`);
  }
  return {
    dispatched: true,
    message: parts.join(' | '),
    timestamp: new Date().toISOString(),
  };
}
