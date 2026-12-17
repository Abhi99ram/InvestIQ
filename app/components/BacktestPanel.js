'use client';
import { useState } from 'react';

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const pct = (x, d = 1) => (isNum(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%` : '—');
const color = (x) => (!isNum(x) ? 'var(--text-muted)' : x > 0 ? 'var(--gain)' : x < 0 ? 'var(--loss)' : 'var(--text-primary)');

export default function BacktestPanel({ symbol }) {
  const [state, setState] = useState({ loading: false, data: null, error: '' });

  async function run() {
    setState({ loading: true, data: null, error: '' });
    try {
      const res = await fetch(`/api/backtest?symbol=${encodeURIComponent(symbol)}&years=10`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Backtest failed');
      setState({ loading: false, data, error: '' });
    } catch (e) {
      setState({ loading: false, data: null, error: e.message });
    }
  }

  const d = state.data;
  const beat = d && isNum(d.strategy.cagr) && isNum(d.buyAndHold.cagr) ? d.strategy.cagr > d.buyAndHold.cagr : null;

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <h3 className="card-title">🧪 Backtest the price-trend signal (10 years)</h3>
        <button className="btn btn-secondary btn-sm" onClick={run} disabled={state.loading}>{state.loading ? 'Running…' : d ? 'Re-run' : 'Run backtest'}</button>
      </div>
      {!d && !state.error && !state.loading && (
        <p style={{ color: 'var(--text-muted)', margin: 0 }}>
          Replays this stock month by month using only the data available at the time, then checks what happened next. Shows whether the trend/momentum signal has actually helped for {symbol}.
        </p>
      )}
      {state.error && <p style={{ color: 'var(--loss)', margin: 0 }}>⚠️ {state.error}</p>}
      {d && (
        <div>
          <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap', marginBottom: 14 }}>
            {[
              ['Signal strategy CAGR', pct(d.strategy.cagr), color(d.strategy.cagr)],
              ['Buy & hold CAGR', pct(d.buyAndHold.cagr), color(d.buyAndHold.cagr)],
              ['Strategy max drawdown', pct(d.strategy.maxDrawdown), 'var(--loss)'],
              ['Buy & hold max drawdown', pct(d.buyAndHold.maxDrawdown), 'var(--loss)'],
              ['Time invested', isNum(d.strategy.timeInMarket) ? `${Math.round(d.strategy.timeInMarket * 100)}%` : '—', 'var(--text-primary)'],
              ['Score ↔ 3M return (rank corr.)', isNum(d.scoreReturnCorrelation) ? d.scoreReturnCorrelation.toFixed(2) : '—', color(d.scoreReturnCorrelation)],
            ].map(([label, value, c]) => (
              <div key={label}>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{label}</div>
                <div style={{ fontSize: '1.15rem', fontWeight: 700, color: c, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
              </div>
            ))}
          </div>
          <p style={{ margin: '0 0 12px', color: beat ? 'var(--gain)' : '#f59e0b' }}>
            {beat
              ? `For ${d.symbol}, following the signal beat buy-and-hold over ${d.from?.slice(0, 4)}–${d.to?.slice(0, 4)}.`
              : `For ${d.symbol}, following the signal did NOT beat buy-and-hold over ${d.from?.slice(0, 4)}–${d.to?.slice(0, 4)} — its main benefit, if any, was ${isNum(d.strategy.maxDrawdown) && d.strategy.maxDrawdown > d.buyAndHold.maxDrawdown ? 'smaller drawdowns' : 'none here'}.`}
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead><tr><th>Score band (at the time)</th><th>Months</th><th>Avg next 1M</th><th>Avg next 3M</th><th>3M vs index</th></tr></thead>
              <tbody>
                {d.bands.map(b => (
                  <tr key={b.band}>
                    <td>{b.band}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{b.n}</td>
                    <td style={{ color: color(b.next1m.avg) }}>{pct(b.next1m.avg)}</td>
                    <td style={{ color: color(b.next3m.avg) }}>{pct(b.next3m.avg)}</td>
                    <td style={{ color: color(b.excess3m.avg) }}>{pct(b.excess3m.avg)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul style={{ margin: '12px 0 0', paddingLeft: 20, color: 'var(--text-muted)', fontSize: '0.85rem', lineHeight: 1.6 }}>
            {d.caveats.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
