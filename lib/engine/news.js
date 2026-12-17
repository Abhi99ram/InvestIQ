// News & events layer.
//
// Headlines are classified with transparent rules (not an LLM) so the same news always gives the
// same score and the layer can be audited and backtested. Each event has an impact in [-1, 1] and a
// recency weight that halves roughly every 2.5 days. A separate pass over world headlines measures
// geopolitical stress (war, sanctions, tariffs, oil supply), which feeds the macro layer.
import { clamp, isNum } from './math';

// Ordered by severity: the first matching rule wins.
const COMPANY_RULES = [
  { type: 'fraud', label: 'Governance / fraud risk', impact: -0.9, re: /\b(fraud|scam|accounting irregularit|forensic audit|auditor resign|money laundering|siphon|insolven|bankrupt|default(s|ed)? on|misappropriat)/i },
  { type: 'regulatory', label: 'Regulatory / legal action', impact: -0.6, re: /\b(sebi|sec|cci|rbi|fda|doj|ftc|enforcement directorate|income[- ]tax|gst|cbi|nclt|competition commission)\b.{0,40}\b(probe|notice|penalt|fine|ban|raid|investigat|order|show[- ]cause|search)|\b(fined|penalised|penalized|lawsuit|sued|class action|warning letter|import alert|recall(s|ed)?)\b/i },
  { type: 'earnings_miss', label: 'Weak results', impact: -0.6, re: /\b(miss(es|ed)? (estimates|expectations|forecasts)|(profit|earnings|revenue|sales|margin)s? (fall|falls|fell|drop|drops|dropped|slump|slumps|decline|declines|declined|plunge|plunges|tumble|shrink)|net loss|loss widens|weak (quarter|results|q[1-4]))/i },
  { type: 'guidance_down', label: 'Guidance cut / warning', impact: -0.6, re: /\b(cuts?|lowers?|slashes|trims?|reduces?) (its |full[- ]year |fy\d* )?(revenue |earnings |profit |sales |growth )?(guidance|outlook|forecast)|profit warning|warns (of|on)/i },
  { type: 'rating_down', label: 'Analyst downgrade', impact: -0.4, re: /\b(downgrade[sd]?|cuts? (price )?target|target (price )?cut|underperform|underweight|sell rating|reduce rating)/i },
  { type: 'disruption', label: 'Operational disruption', impact: -0.4, re: /\b(strike|lockout|shutdown|outage|fire (at|breaks)|explosion|accident|cyber ?attack|data breach|plant closure)/i },
  { type: 'management_exit', label: 'Management exit', impact: -0.3, re: /\b(ceo|md|cfo|chairman|chief executive|managing director)\b.{0,25}\b(resigns?|quits?|steps? down|exits?|sacked|ousted)/i },
  { type: 'dilution', label: 'Stake sale / dilution', impact: -0.3, re: /\b(promoters? (sells?|offload|pledge)|stake sale|offer for sale|\bofs\b|block deal|qip|share sale|dilution|pledged shares)/i },
  { type: 'earnings_beat', label: 'Strong results', impact: 0.6, re: /\b(beats? (estimates|expectations|forecasts)|(profit|earnings|revenue|sales|margin)s? (jump|jumps|jumped|surge|surges|surged|rise|rises|rose|soar|soars|climb|climbs|grow|grows|grew)|record (profit|revenue|earnings|sales|quarter)|strong (quarter|results|q[1-4]))/i },
  { type: 'guidance_up', label: 'Guidance raised', impact: 0.6, re: /\b(raises?|lifts?|ups|boosts?|hikes?) (its |full[- ]year |fy\d* )?(revenue |earnings |profit |sales |growth )?(guidance|outlook|forecast)/i },
  { type: 'rating_up', label: 'Analyst upgrade', impact: 0.4, re: /\b(upgrade[sd]? (to|by|on)|raises? (price )?target|target (price )?(raised|hiked)|outperform rating|overweight|buy rating|initiates? .{0,20}buy)/i },
  { type: 'order_win', label: 'Order / contract win', impact: 0.4, re: /\b(wins?|bags?|secures?|lands?|awarded|receives?) .{0,30}\b(order|contract|deal|tender|mandate)s?\b/i },
  { type: 'capital_return', label: 'Buyback / dividend', impact: 0.3, re: /\b(buy-?back|special dividend|bonus issue|interim dividend|dividend hike|raises? dividend)/i },
  { type: 'insider_buy', label: 'Promoter / insider buying', impact: 0.3, re: /\b(promoters? (buys?|raises?|increases?) stake|insider (buying|buys)|creeping acquisition)/i },
  { type: 'expansion', label: 'Expansion / launch', impact: 0.2, re: /\b(expansion|new plant|capacity addition|capex plan|launch(es|ed)?|enters? .{0,20}market|acquires?|acquisition of)/i },
];

const POS_WORDS = /\b(surge|surges|rall(y|ies)|gains?|jumps?|soars?|record high|strong|upbeat|bullish|outperform|beats?|upgrade|optimis)/i;
const NEG_WORDS = /\b(plunge|plunges|slump|slumps|falls?|drops?|tumbles?|weak|bearish|concern|worr(y|ies)|crash|sell-?off|downgrade|pessimis|slowdown)/i;

const GEO_RULES = [
  { type: 'deescalation', label: 'De-escalation / deal', weight: -0.8, re: /\b(ceasefire|peace (deal|talks|agreement)|truce|trade deal|tariff (pause|truce|relief)|sanctions (lifted|eased))\b/i },
  { type: 'tariffs', label: 'Tariffs / trade war', weight: 0.7, re: /\b(tariffs?|trade war|retaliatory duties|import duties)\b/i },
  { type: 'conflict', label: 'War / military conflict', weight: 1, re: /\b((?<!trade |price |talent |bidding |tariff )war|military strike|airstrike|air strike|missile|invasion|troops|shelling|drone attack|border clash|terror attack|hostilities)\b/i },
  { type: 'sanctions', label: 'Sanctions / trade restrictions', weight: 0.8, re: /\b(sanction(s|ed)?|embargo|export (ban|curbs|controls)|blacklist)/i },
  { type: 'oil_supply', label: 'Oil supply risk', weight: 0.8, re: /\b(opec\+? .{0,20}(cut|output)|oil supply (disruption|risk|shock)|strait of hormuz|red sea|pipeline attack|refinery attack)/i },
];

const HALF_LIFE_HOURS = 60;
const MAX_AGE_HOURS = 21 * 24;

function ageHours(iso) {
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 3600000) : null;
}

const recencyWeight = (h) => (h == null ? 0.3 : Math.pow(0.5, h / HALF_LIFE_HOURS));

const normTitle = (t) => String(t || '').toLowerCase().replace(/\s+-\s+[^-]+$/, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

export function classifyHeadline(title) {
  for (const r of COMPANY_RULES) if (r.re.test(title)) return { type: r.type, typeLabel: r.label, impact: r.impact };
  const pos = POS_WORDS.test(title), neg = NEG_WORDS.test(title);
  if (pos && !neg) return { type: 'positive_tone', typeLabel: 'Positive coverage', impact: 0.15 };
  if (neg && !pos) return { type: 'negative_tone', typeLabel: 'Negative coverage', impact: -0.15 };
  return { type: 'neutral', typeLabel: 'Mention', impact: 0 };
}

const GENERIC = new Set(['the', 'and', 'of', 'india', 'indian', 'limited', 'ltd', 'inc', 'corp', 'corporation', 'company', 'co', 'plc', 'group', 'holdings', 'industries', 'bank', 'tata', 'adani', 'reliance', 'bajaj', 'mahindra', 'state', 'national', 'american', 'united', 'first', 'general']);

/** Words that identify the company in a headline (ticker root, distinctive name words). */
export function companyAliases(symbol, name = '') {
  const aliases = new Set();
  const root = String(symbol).split('.')[0].replace(/[^A-Za-z0-9&]/g, '');
  if (root.length >= 2) aliases.add(root.toLowerCase());
  const clean = String(name).replace(/\b(limited|ltd\.?|inc\.?|corporation|corp\.?|plc|co\.?|company|n\.?v\.?|s\.?a\.?)\b/gi, '').replace(/[.,]/g, ' ').trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) aliases.add(words.slice(0, 2).join(' ').toLowerCase());
  if (clean.length >= 4) aliases.add(clean.toLowerCase());
  const distinctive = words.find(w => w.length >= 4 && !GENERIC.has(w.toLowerCase()));
  if (distinctive) aliases.add(distinctive.toLowerCase());
  return [...aliases];
}

function mentions(title, aliases) {
  const t = ` ${String(title).toLowerCase().replace(/[^a-z0-9& ]/g, ' ')} `;
  return aliases.some(a => t.includes(` ${a} `) || t.includes(` ${a}'`) || t.includes(` ${a}s `));
}

// Share of general World/Business top headlines that are geopolitical (weighted), above which
// stress is "elevated". Measured at ~5–6% on a typical day (Dec 2026); recalibrate over time.
const GEO_BASELINE_SHARE = 0.06;
const GEO_FULL_SCALE = 0.08;

/** Geopolitical stress in [-1, 1] from general top headlines (0 = normal background level). */
export function measureGeoStress(headlines = []) {
  const seen = new Set();
  let total = 0;
  let all = 0;
  const events = [];
  for (const h of headlines) {
    const key = normTitle(h.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const age = ageHours(h.publishedAt);
    if (age != null && age > 7 * 24) continue;
    const w = recencyWeight(age);
    all += w;
    const rule = GEO_RULES.find(r => r.re.test(h.title));
    if (!rule) continue;
    total += rule.weight * w;
    events.push({ type: rule.type, typeLabel: rule.label, title: h.title, link: h.link, source: h.source, ageHours: age, weight: rule.weight * w });
  }
  events.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  if (all < 3) return { stress: null, share: null, events: [] }; // too few headlines to judge
  const share = total / all;
  return { stress: clamp((share - GEO_BASELINE_SHARE) / GEO_FULL_SCALE), share, events: events.slice(0, 8) };
}

/**
 * companyNews: [{ title, link, source, publishedAt }] for the symbol.
 * geo: result of measureGeoStress() or null.
 */
export function analyzeNews({ symbol, name, companyNews = [], geo = null }) {
  const aliases = companyAliases(symbol, name);
  const seen = new Set();
  const events = [];
  let num = 0, den = 0;

  for (const a of companyNews) {
    const key = normTitle(a.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const age = ageHours(a.publishedAt);
    if (age != null && age > MAX_AGE_HOURS) continue;
    if (!mentions(a.title, aliases)) continue; // only news that is actually about this company
    const c = classifyHeadline(a.title);
    const w = recencyWeight(age);
    num += c.impact * w;
    den += w;
    events.push({ ...c, title: a.title, link: a.link, source: a.source, ageHours: age, weight: w });
  }

  // Shrink toward neutral when there are only a few fresh articles (+1 in the denominator).
  const score = den > 0 ? clamp(num / (den + 1)) : 0;
  const coverage = den > 0 ? Math.min(1, 0.5 + den / 4) : 0.5;
  events.sort((a, b) => Math.abs(b.impact * b.weight) - Math.abs(a.impact * a.weight) || (a.ageHours ?? 999) - (b.ageHours ?? 999));

  const material = events.filter(e => e.impact !== 0 && !e.type.endsWith('_tone'));
  const verdict = score > 0.15 ? 'Positive news flow' : score < -0.15 ? 'Negative news flow' : events.length ? 'Mixed / neutral' : 'Quiet';
  const parts = [];
  if (!events.length) parts.push('No company-specific headlines in the last three weeks — news is neutral for the score.');
  else {
    parts.push(`${events.length} relevant headline${events.length === 1 ? '' : 's'} in the last three weeks${material.length ? `, ${material.length} with a clear event` : ''}.`);
    if (material[0]) parts.push(`Most important: ${material[0].typeLabel.toLowerCase()} — "${material[0].title}".`);
  }
  if (geo && isNum(geo.stress)) {
    parts.push(geo.stress > 0.3
      ? `World news shows elevated geopolitical stress (${geo.events.slice(0, 2).map(e => e.typeLabel.toLowerCase()).join(', ')}).`
      : geo.stress < -0.2 ? 'World news points to easing geopolitical tension.' : 'Geopolitical news flow is around its normal level.');
  }

  return {
    score,
    coverage,
    verdict,
    isBullish: score > 0.1,
    events: events.slice(0, 10).map(({ weight, ...e }) => e),
    articleCount: events.length,
    geoStress: geo?.stress ?? null,
    geoEvents: geo?.events?.slice(0, 5) || [],
    summary: parts.join(' '),
    aliases,
  };
}

// ── World headlines for geopolitical stress (cached) ─────────────────────────
// General top-story feeds (not pre-filtered), so the share of geopolitical stories is meaningful.
const GEO_FEEDS = [
  'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en',
  'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-IN&gl=IN&ceid=IN:en',
  'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-IN&gl=IN&ceid=IN:en',
];
let geoCache = { at: 0, data: null };

function parseRss(xml) {
  const out = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  const tag = (b, t) => (b.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || '';
  const clean = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  while ((m = re.exec(xml))) {
    const b = m[1];
    const title = clean(tag(b, 'title'));
    if (!title) continue;
    const pub = tag(b, 'pubDate');
    out.push({ title, link: clean(tag(b, 'link')), source: clean(tag(b, 'source')) || 'Google News', publishedAt: pub ? new Date(pub).toISOString() : null });
  }
  return out;
}

export async function fetchGeoHeadlines() {
  if (geoCache.data && Date.now() - geoCache.at < 30 * 60 * 1000) return geoCache.data;
  const results = await Promise.all(GEO_FEEDS.map(async (url) => {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; InvestIQ/2.1)' },
        signal: AbortSignal.timeout(7000),
      });
      return res.ok ? parseRss(await res.text()).slice(0, 80) : [];
    } catch {
      return [];
    }
  }));
  const all = results.flat();
  if (all.length) geoCache = { at: Date.now(), data: all };
  return all;
}
