'use client';
import { useEffect, useState } from 'react';
import { formatPrice } from '../../lib/market';

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const pct = (x, d = 1) => (isNum(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%` : '—');
const color = (x) => (!isNum(x) ? 'var(--text-muted)' : x > 0 ? 'var(--gain)' : x < 0 ? 'var(--loss)' : 'var(--text-primary)');

function StatCells({ s }) {
  if (!s || !s.n) return <><td>—</td><td>—</td><td>—</td><td style={{ color: 'var(--text-muted)' }}>0</td></>;
  return (
    <>
      <td style={{ color: color(s.avgReturn) }}>{pct(s.avgReturn)}</td>
      <td style={{ color: color(s.avgExcess) }}>{pct(s.avgExcess)}</td>
      <td>{isNum(s.hitRate) ? `${Math.round(s.hitRate * 100)}%` : '—'}</td>
      <td style={{ color: 'var(--text-muted)' }}>{s.n}</td>
    </>
  );
}

export default function TrackRecord({ onSelectStock }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [horizon, setHorizon] = useState('h20');
  const [all, setAll] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    fetch(`/api/track-record${all ? '?all=1' : ''}`)
      .then(async (r) => {
        const d = await r.json();
        if (cancelled) return;
        if (!r.ok) setError(d.error || 'Track record unavailable');
        else setData(d);
      })
      .catch(() => !cancelled && setError('Track record unavailable'));
    return () => { cancelled = true; };
  }, [all]);

  const hLabel = horizon === 'h20' ? '20 trading days (~1 month)' : '60 trading days (~3 months)';
  const enough = (data?.totals?.[horizon === 'h20' ? 'evaluated20' : 'evaluated60'] || 0) >= 100;

  return (
    <div>
      <div className="section-header">
        <h1 className="section-title">🏆 Track Record</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className={`tab ${horizon === 'h20' ? 'active' : ''}`} onClick={() => setHorizon('h20')}>1 month</button>
          <button className={`tab ${horizon === 'h60' ? 'active' : ''}`} onClick={() => setHorizon('h60')}>3 months</button>
          <button className={`tab ${all ? 'active' : ''}`} onClick={() => setAll(a => !a)}>{all ? 'All model versions' : `Current model only`}</button>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20, lineHeight: 1.7, color: 'var(--text-secondary)' }}>
        Every analysis is recorded once per stock per day — the <strong>first</strong> signal of the day, so results can&apos;t be cherry-picked —
        and a fixed list of 26 Indian and US large caps is scored every day regardless of what users look at. After 5, 20 and 60 trading days we record
        what the stock did and what its benchmark (Nifty 50 or S&amp;P 500) did. <strong>Hit rate</strong> = share of signals that beat the benchmark.
        {data && !enough && (
          <div style={{ marginTop: 10, color: '#f59e0b' }}>
            ⚠️ Only {data.totals[horizon === 'h20' ? 'evaluated20' : 'evaluated60']} signals have a {hLabel} outcome so far. Treat these numbers as early and noisy until there are at least 100.
          </div>
        )}
      </div>

      {error && <div className="card" style={{ color: 'var(--loss)' }}>⚠️ {error}</div>}
      {!data && !error && <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}><div className="spinner" /></div>}

      {data && (
        <>
          <div className="grid-3" style={{ marginBottom: 20 }}>
            {[
              ['Signals recorded', data.totals.signals],
              ['With 1-month outcome', data.totals.evaluated20],
              ['With 3-month outcome', data.totals.evaluated60],
            ].map(([label, value]) => (
              <div key={label} className="card" style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>{label}</div>
                <div style={{ fontSize: '1.8rem', fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
              </div>
            ))}
          </div>

          {data.latestScan?.rows?.length > 0 && (
            <div className="card" style={{ marginBottom: 20, overflowX: 'auto' }}>
              <div className="card-header"><h2 className="card-title">Latest daily scan — ranked by model score</h2></div>
              <p style={{ color: 'var(--text-muted)', marginTop: 0 }}>
                {String(data.latestScan.day)} · model v{data.latestScan.modelVersion}. Layer scores run from −100 (negative) to +100 (positive).
                The scan skips the news layer. Click a symbol for the full analysis.
              </p>
              <table className="data-table">
                <thead><tr><th>#</th><th>Symbol</th><th>Score</th><th>Signal</th><th>Fundamentals</th><th>Price trend</th><th>Macro</th><th>Price</th></tr></thead>
                <tbody>
                  {data.latestScan.rows.map((r, i) => (
                    <tr key={r.symbol}>
                      <td style={{ color: 'var(--text-muted)' }}>{i + 1}</td>
                      <td><strong style={{ cursor: 'pointer', color: 'var(--accent-cyan)' }} onClick={() => onSelectStock?.(r.symbol)}>{r.symbol}</strong></td>
                      <td style={{ fontWeight: 700 }}>{r.score}</td>
                      <td>{r.signal}</td>
                      {[r.fundamental, r.technical, r.macro].map((v, j) => (
                        <td key={j} style={{ color: color(v), fontVariantNumeric: 'tabular-nums' }}>{isNum(v) ? Math.round(v * 100) : '—'}</td>
                      ))}
                      <td>{formatPrice(r.price, r.currency || 'USD')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="card" style={{ marginBottom: 20, overflowX: 'auto' }}>
            <div className="card-header"><h2 className="card-title">By signal — next {hLabel}</h2></div>
            <table className="data-table">
              <thead><tr><th>Signal</th><th>Avg return</th><th>Avg vs benchmark</th><th>Hit rate</th><th>Evaluated</th></tr></thead>
              <tbody>
                {data.bySignal.map(r => (
                  <tr key={r.signal}><td><strong>{r.signal}</strong> <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>({r.total} total)</span></td><StatCells s={r[horizon]} /></tr>
                ))}
                <tr style={{ borderTop: '2px solid var(--border-color)' }}><td><strong>All signals</strong></td><StatCells s={data.all[horizon]} /></tr>
              </tbody>
            </table>
          </div>

          <div className="card" style={{ marginBottom: 20, overflowX: 'auto' }}>
            <div className="card-header"><h2 className="card-title">By model score — next {hLabel}</h2></div>
            <p style={{ color: 'var(--text-muted)', marginTop: 0 }}>If the model is useful, higher score bands should show higher average excess returns.</p>
            <table className="data-table">
              <thead><tr><th>Score band</th><th>Avg return</th><th>Avg vs benchmark</th><th>Hit rate</th><th>Evaluated</th></tr></thead>
              <tbody>
                {data.byScore.map(r => (
                  <tr key={r.band}><td><strong>{r.band}</strong></td><StatCells s={r[horizon]} /></tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card" style={{ overflowX: 'auto' }}>
            <div className="card-header"><h2 className="card-title">Recent signals</h2></div>
            {data.recent.length === 0 ? (
              <div className="empty-state"><div className="empty-icon">🕒</div><p>No signals recorded yet. They appear after the daily scan or when stocks are analysed.</p></div>
            ) : (
              <table className="data-table">
                <thead><tr><th>Date</th><th>Symbol</th><th>Signal</th><th>Score</th><th>Price then</th><th>1M</th><th>1M vs index</th><th>3M</th></tr></thead>
                <tbody>
                  {data.recent.map((r, i) => (
                    <tr key={`${r.symbol}-${r.day}-${i}`}>
                      <td style={{ color: 'var(--text-muted)' }}>{String(r.day).slice(0, 10)}</td>
                      <td><strong style={{ cursor: 'pointer', color: 'var(--accent-cyan)' }} onClick={() => onSelectStock?.(r.symbol)}>{r.symbol}</strong></td>
                      <td>{r.signal}</td>
                      <td>{r.score}</td>
                      <td>{formatPrice(r.price, r.currency || 'USD')}</td>
                      <td style={{ color: color(r.ret_20) }}>{isNum(r.ret_20) ? pct(r.ret_20) : 'pending'}</td>
                      <td style={{ color: color(isNum(r.ret_20) && isNum(r.bench_20) ? r.ret_20 - r.bench_20 : null) }}>{isNum(r.ret_20) && isNum(r.bench_20) ? pct(r.ret_20 - r.bench_20) : '—'}</td>
                      <td style={{ color: color(r.ret_60) }}>{isNum(r.ret_60) ? pct(r.ret_60) : 'pending'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
