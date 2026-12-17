'use client';
import { formatPrice } from '../../lib/market';

const GAIN = 'var(--gain)';
const LOSS = 'var(--loss)';
const MUTED = 'var(--text-muted)';
const TEXT = 'var(--text-primary)';
const AMBER = '#f59e0b';

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const pct = (x, d = 1) => (isNum(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%` : 'N/A');
const scoreColor = (s) => (!isNum(s) ? MUTED : s > 0.1 ? GAIN : s < -0.1 ? LOSS : AMBER);
const score100 = (s) => (isNum(s) ? Math.round(50 + 50 * s) : null);

function timeAgo(iso) {
  if (!iso) return 'unknown';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function Card({ title, icon, badge, badgeColor = MUTED, accent = 'var(--border-color)', children }) {
  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderLeft: `6px solid ${accent}`, borderRadius: 16, padding: '22px 26px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
        {icon && <span style={{ fontSize: '1.3rem' }} aria-hidden="true">{icon}</span>}
        <span style={{ fontWeight: 800, fontSize: '1.2rem', color: '#f4f6ff' }}>{title}</span>
        {badge && (
          <span style={{ padding: '4px 12px', borderRadius: 20, fontSize: '0.82rem', fontWeight: 700, background: `color-mix(in srgb, ${badgeColor} 14%, transparent)`, color: badgeColor, border: `1px solid color-mix(in srgb, ${badgeColor} 30%, transparent)` }}>
            {badge}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

function Metrics({ items }) {
  return (
    <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginBottom: 14 }}>
      {items.filter(Boolean).map(m => (
        <div key={m.label} title={m.hint || undefined}>
          <div style={{ fontSize: '0.8rem', color: MUTED, marginBottom: 2 }}>{m.label}</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 700, color: m.color || TEXT, fontVariantNumeric: 'tabular-nums' }}>{m.value}</div>
        </div>
      ))}
    </div>
  );
}

function Insight({ children }) {
  if (!children) return null;
  return <div style={{ fontSize: '0.98rem', color: '#8a93b2', lineHeight: 1.6, borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 12 }}>{children}</div>;
}

function AiLine({ text }) {
  if (!text) return null;
  return <div style={{ fontSize: '0.95rem', color: '#b8c0dc', lineHeight: 1.6, marginTop: 10 }}><strong style={{ color: 'var(--accent-cyan)' }}>AI explanation:</strong> {text}</div>;
}

function ScoreBar({ label, score, share }) {
  const v = score100(score);
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.88rem', marginBottom: 4 }}>
        <span style={{ color: TEXT }}>{label}</span>
        <span style={{ color: scoreColor(score), fontVariantNumeric: 'tabular-nums' }}>
          {v == null ? 'no data' : `${v}/100`}{isNum(share) ? <span style={{ color: MUTED }}> · {Math.round(share * 100)}% of score</span> : null}
        </span>
      </div>
      <div style={{ height: 8, borderRadius: 4, background: 'rgba(255,255,255,0.06)', overflow: 'hidden' }} role="meter" aria-label={`${label} score`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v ?? 0}>
        <div style={{ width: `${v ?? 0}%`, height: '100%', background: scoreColor(score) }} />
      </div>
    </div>
  );
}

export default function AnalysisReport({ analysis, symbol }) {
  if (!analysis?.layers) return null;
  const cur = analysis.currency || 'USD';
  const money = (v) => (isNum(v) ? formatPrice(v, cur, { symbol }) : 'N/A');
  const { fundamental: f, technical: t, macro: m, news: n } = analysis.layers;
  const plan = analysis.tradePlan;
  const ai = analysis.narrative;
  const dq = analysis.dataQuality || {};
  const range = f?.fairValueRange;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, marginBottom: 20 }}>
      {ai?.summary && (
        <Card title="Summary" icon="🧭" accent="var(--accent-cyan)">
          <div style={{ fontSize: '1rem', color: TEXT, lineHeight: 1.65 }}>{ai.summary}</div>
          {ai.risks?.length > 0 && (
            <ul style={{ margin: '12px 0 0', paddingLeft: 20, color: '#b8c0dc', lineHeight: 1.6 }}>
              {ai.risks.map((r, i) => <li key={i}><strong style={{ color: AMBER }}>Risk:</strong> {r}</li>)}
            </ul>
          )}
        </Card>
      )}

      <Card title="Fundamentals" icon="1️⃣" badge={f.verdict} badgeColor={scoreColor(f.score)} accent={scoreColor(f.score)}>
        <Metrics items={[
          range && f.valuationReliable !== false && { label: `Fair value range (${f.method === 'Justified P/B' ? 'P/B' : 'DCF'})`, value: `${money(range.bear)} – ${money(range.bull)}`, hint: `Base case ${money(range.base)}. Cost of equity ${pct(f.assumptions?.costOfEquity)}, terminal growth ${pct(f.assumptions?.terminalGrowth)}, growth ${pct(f.assumptions?.growth)}.` },
          isNum(f.relativeValue) && { label: 'vs typical large cap', value: `${pct(Math.exp(f.relativeValue) - 1, 0).replace('+', '')} ${f.relativeValue >= 0 ? 'cheaper' : 'dearer'}`, color: scoreColor(f.components?.valuation), hint: 'Compares this stock\u2019s model upside with the median of a basket of large caps on the same model. Absolute DCFs tend to sit below market prices, so the relative figure is what drives the score.' },
          range && f.valuationReliable !== false && { label: 'Upside to base (absolute)', value: pct(f.upside), color: MUTED },
          { label: 'ROE', value: isNum(f.roe) ? `${(f.roe * 100).toFixed(1)}%` : 'N/A', color: isNum(f.roe) ? (f.roe > 0.15 ? GAIN : f.roe < 0.08 ? LOSS : TEXT) : MUTED },
          !f.isFinancial && { label: 'Debt / Equity', value: isNum(f.debtToEquity) ? `${f.debtToEquity.toFixed(2)}x` : 'N/A', color: isNum(f.debtToEquity) ? (f.debtToEquity < 1 ? GAIN : f.debtToEquity > 2 ? LOSS : TEXT) : MUTED },
          { label: 'Revenue growth', value: pct(f.revenueGrowth), color: scoreColor(f.components?.growth) },
          { label: 'P/E', value: isNum(f.pe) ? f.pe.toFixed(1) : 'N/A' },
          !f.isFinancial && { label: 'FCF yield', value: isNum(f.fcfYield) ? `${f.fcfYield.toFixed(2)}%` : 'N/A' },
        ]} />
        <Insight>{f.trigger}</Insight>
        <AiLine text={ai?.fundamental} />
      </Card>

      <Card title="Price Trend & Momentum" icon="2️⃣" badge={t.verdict} badgeColor={scoreColor(t.score)} accent={scoreColor(t.score)}>
        <Metrics items={[
          { label: 'RSI (14)', value: isNum(t.rsi14) ? t.rsi14.toFixed(1) : 'N/A', color: isNum(t.rsi14) ? (t.rsi14 > 70 ? AMBER : t.rsi14 < 30 ? AMBER : TEXT) : MUTED },
          { label: '200-day EMA', value: money(t.ema200), color: isNum(t.ema200) ? (t.currentPrice > t.ema200 ? GAIN : LOSS) : MUTED },
          { label: '50-day EMA', value: money(t.ema50), color: isNum(t.ema50) && isNum(t.ema200) ? (t.ema50 > t.ema200 ? GAIN : LOSS) : MUTED },
          { label: '12-1M momentum', value: pct(t.returns?.momentum12_1), color: scoreColor(t.components?.momentum), hint: 'Return over the past 12 months excluding the latest month' },
          { label: `vs ${analysis.benchmark === '^NSEI' ? 'Nifty 50' : 'S&P 500'} (6M)`, value: pct(t.relStrength), color: scoreColor(t.components?.relativeStrength) },
          { label: 'Volatility (ann.)', value: isNum(t.volatility) ? `${(t.volatility * 100).toFixed(0)}%` : 'N/A' },
          { label: 'From 52W high', value: pct(t.fromHigh) },
        ]} />
        <Insight>{t.trigger}</Insight>
        <AiLine text={ai?.technical} />
      </Card>

      <Card title="Macro & Geopolitics" icon="3️⃣" badge={m.verdict} badgeColor={scoreColor(m.score)} accent={scoreColor(m.score)}>
        {m.drivers?.length > 0 && (
          <ul style={{ margin: '0 0 12px', paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 6 }}>
            {m.drivers.slice(0, 5).map(d => (
              <li key={d.factor} style={{ fontSize: '0.92rem', color: TEXT }}>
                <span style={{ color: d.impact > 0 ? GAIN : LOSS, fontWeight: 700 }}>{d.impact > 0 ? '▲' : '▼'} {d.label}</span>
                <span style={{ color: MUTED }}> — {d.reading}</span>
              </li>
            ))}
          </ul>
        )}
        <Insight>{m.catalyst}</Insight>
        <AiLine text={ai?.macro} />
      </Card>

      {n && (
        <Card title="News & Events" icon="📰" badge={n.verdict} badgeColor={scoreColor(n.score)} accent={scoreColor(n.score)}>
          {n.events?.length > 0 ? (
            <ul style={{ margin: '0 0 12px', paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
              {n.events.slice(0, 6).map((e, i) => (
                <li key={i} style={{ fontSize: '0.92rem', lineHeight: 1.5 }}>
                  <span style={{ color: e.impact > 0 ? GAIN : e.impact < 0 ? LOSS : MUTED, fontWeight: 700 }}>{e.impact > 0 ? '▲' : e.impact < 0 ? '▼' : '•'} {e.typeLabel || e.type}</span>
                  <span style={{ color: TEXT }}> — {e.link ? <a href={e.link} target="_blank" rel="noopener noreferrer" style={{ color: TEXT }}>{e.title}</a> : e.title}</span>
                  {e.source && <span style={{ color: MUTED }}> ({e.source}{e.ageHours != null ? `, ${e.ageHours < 24 ? `${Math.round(e.ageHours)}h` : `${Math.round(e.ageHours / 24)}d`} ago` : ''})</span>}
                </li>
              ))}
            </ul>
          ) : null}
          <Insight>{n.summary}</Insight>
          {n.geoEvents?.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: '0.8rem', color: MUTED, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 6 }}>
                World events in the news{isNum(n.geoStress) ? ` · stress ${Math.round(n.geoStress * 100)}/100` : ''}
              </div>
              <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 6 }}>
                {n.geoEvents.slice(0, 4).map((e, i) => (
                  <li key={i} style={{ fontSize: '0.88rem', lineHeight: 1.5, color: MUTED }}>
                    <span style={{ fontWeight: 700 }}>{e.typeLabel || e.type}</span> — {e.link ? <a href={e.link} target="_blank" rel="noopener noreferrer" style={{ color: MUTED }}>{e.title}</a> : e.title}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      {plan && (
        <Card title="Trade Plan (if buying)" icon="🎯" accent="var(--accent-cyan)" badge={`${plan.horizon} horizon`}>
          <Metrics items={[
            { label: 'Entry zone', value: money(plan.entry), color: 'var(--accent-cyan)' },
            { label: 'Stop-loss', value: money(plan.stopLoss), color: LOSS, hint: '2.5 × ATR(14) below entry' },
            { label: 'Target (1σ, 3M)', value: money(plan.target), color: GAIN, hint: 'Upper end of a typical 3-month move given this stock\u2019s volatility' },
            { label: 'Reward / risk', value: isNum(plan.riskReward) ? `${plan.riskReward.toFixed(2)} : 1` : 'N/A', color: isNum(plan.riskReward) ? (plan.riskReward >= 2 ? GAIN : plan.riskReward < 1.5 ? LOSS : AMBER) : MUTED },
            { label: 'Max position', value: isNum(plan.positionSize) ? `${(plan.positionSize * 100).toFixed(1)}%` : 'N/A', hint: plan.positionNote },
            plan.expectedRange && { label: 'Typical 3M range', value: `${money(plan.expectedRange.low)} – ${money(plan.expectedRange.high)}` },
            analysis.analyst?.target && { label: `Analyst target (${analysis.analyst.count || '?'} analysts)`, value: money(analysis.analyst.target) },
          ]} />
          <Insight>
            {plan.entryNote}. {plan.positionNote}
            {plan.warning && <span style={{ color: AMBER }}> ⚠️ {plan.warning}</span>}
          </Insight>
        </Card>
      )}

      <Card title="Why this score" icon="🔍" badge={`${analysis.confidenceScore}/100 · ${Math.round((analysis.coverage || 0) * 100)}% data coverage`}>
        <ScoreBar label="Fundamentals" score={f.score} share={analysis.contributions?.fundamental?.share} />
        <ScoreBar label="Price trend & momentum" score={t.score} share={analysis.contributions?.technical?.share} />
        <ScoreBar label="Macro & geopolitics" score={m.score} share={analysis.contributions?.macro?.share} />
        {n && <ScoreBar label="News & events" score={n.score} share={analysis.contributions?.news?.share} />}
        {analysis.notes?.length > 0 && (
          <ul style={{ margin: '12px 0', paddingLeft: 20, color: AMBER, fontSize: '0.9rem', lineHeight: 1.6 }}>
            {analysis.notes.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        )}
        <div style={{ fontSize: '0.82rem', color: MUTED, lineHeight: 1.7, borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 10 }}>
          Price as of {timeAgo(dq.quoteTime)}{dq.marketState ? ` (market ${String(dq.marketState).toLowerCase()})` : ''} · {dq.sessions || 0} daily bars · macro snapshot {timeAgo(dq.macroSnapshotAt)} · model v{analysis.modelVersion}
          <br />Sources: {(dq.sources || []).join(' · ')}
          <br /><strong style={{ color: TEXT }}>The score ranks how well current data lines up — it is not a probability of profit.</strong> See the Track Record page for how past signals actually performed.
          <br />{analysis.disclaimer}
        </div>
      </Card>
    </div>
  );
}
