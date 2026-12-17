// How each sector / industry tends to react to macro and geopolitical factors.
// Values are sensitivities in [-1, 1]: +1 = benefits strongly when the factor is "on",
// -1 = hurt strongly. They encode well-known relationships (e.g. weak rupee helps IT/pharma
// exporters, oil spikes hurt airlines and paint makers). They are deliberately data, not code,
// so they can be reviewed and recalibrated against the signal track record.
//
// Factors (each measured in [-1, 1] by lib/engine/macro.js):
//   rupeeWeakening  USD/INR above its 200-day average            (India-listed only)
//   oilShock        Brent/WTI above its 200-day average
//   ratesRising     US 10-year yield above its 200-day average
//   dollarStrong    Dollar index above its 200-day average
//   riskOff         Volatility index elevated (India VIX / VIX)
//   marketTrend     Home index above its 200-day average
//   geoStress       Gold rallying above trend + geopolitical news stress (safe-haven demand)

export const FACTORS = ['rupeeWeakening', 'oilShock', 'ratesRising', 'dollarStrong', 'riskOff', 'marketTrend', 'geoStress'];

export const FACTOR_LABELS = {
  rupeeWeakening: 'Rupee weakening',
  oilShock: 'Oil prices',
  ratesRising: 'US bond yields',
  dollarStrong: 'US dollar strength',
  riskOff: 'Market fear (VIX)',
  marketTrend: 'Broad market trend',
  geoStress: 'Geopolitical stress',
};

const SECTORS = {
  Technology:        { rupeeWeakening: 0.6,  oilShock: 0,    ratesRising: -0.4, dollarStrong: 0.3,  riskOff: -0.4, marketTrend: 0.6, geoStress: -0.2 },
  Financial:         { rupeeWeakening: -0.3, oilShock: -0.2, ratesRising: -0.4, dollarStrong: -0.3, riskOff: -0.6, marketTrend: 0.7, geoStress: -0.3 },
  Healthcare:        { rupeeWeakening: 0.5,  oilShock: -0.1, ratesRising: -0.1, dollarStrong: 0.2,  riskOff: 0.1,  marketTrend: 0.3, geoStress: 0 },
  Energy:            { rupeeWeakening: -0.1, oilShock: 0.3,  ratesRising: -0.1, dollarStrong: -0.2, riskOff: -0.3, marketTrend: 0.5, geoStress: 0.2 },
  Materials:         { rupeeWeakening: 0.1,  oilShock: -0.2, ratesRising: -0.2, dollarStrong: -0.4, riskOff: -0.5, marketTrend: 0.6, geoStress: -0.1 },
  ConsumerDef:       { rupeeWeakening: -0.2, oilShock: -0.4, ratesRising: -0.1, dollarStrong: -0.1, riskOff: 0.2,  marketTrend: 0.3, geoStress: 0.1 },
  ConsumerCyc:       { rupeeWeakening: -0.3, oilShock: -0.5, ratesRising: -0.4, dollarStrong: -0.2, riskOff: -0.5, marketTrend: 0.7, geoStress: -0.3 },
  RealEstate:        { rupeeWeakening: -0.1, oilShock: -0.1, ratesRising: -0.7, dollarStrong: -0.1, riskOff: -0.5, marketTrend: 0.6, geoStress: -0.2 },
  Utilities:         { rupeeWeakening: -0.1, oilShock: -0.3, ratesRising: -0.5, dollarStrong: 0,    riskOff: 0.2,  marketTrend: 0.2, geoStress: 0.1 },
  Industrials:       { rupeeWeakening: 0,    oilShock: -0.3, ratesRising: -0.3, dollarStrong: -0.1, riskOff: -0.5, marketTrend: 0.7, geoStress: -0.1 },
  Communication:     { rupeeWeakening: -0.1, oilShock: -0.1, ratesRising: -0.3, dollarStrong: 0,    riskOff: -0.2, marketTrend: 0.4, geoStress: -0.1 },
  General:           { rupeeWeakening: -0.1, oilShock: -0.2, ratesRising: -0.3, dollarStrong: -0.1, riskOff: -0.5, marketTrend: 0.6, geoStress: -0.2 },
};

// Industry overrides refine the sector row (matched by regex on Yahoo's industry name).
const INDUSTRIES = [
  { match: /oil & gas (e&p|drilling|equipment)|coal/i, row: { oilShock: 0.8, geoStress: 0.3 } },
  { match: /refining|marketing/i, row: { oilShock: -0.6 } },
  { match: /airline/i, row: { oilShock: -0.9, rupeeWeakening: -0.5, geoStress: -0.5 } },
  { match: /specialty chemical|paint|tire|rubber/i, row: { oilShock: -0.6 } },
  { match: /aerospace & defense|defen[cs]e/i, row: { geoStress: 0.6, riskOff: 0 } },
  { match: /gold|precious metal|jewel/i, row: { geoStress: 0.7, riskOff: 0.4, dollarStrong: -0.5 } },
  { match: /steel|aluminum|copper|metal/i, row: { dollarStrong: -0.5, riskOff: -0.6 } },
  { match: /auto manufactur|auto parts/i, row: { oilShock: -0.5, ratesRising: -0.4 } },
  { match: /information technology services|software/i, row: { rupeeWeakening: 0.7 } },
  { match: /drug manufactur|pharma/i, row: { rupeeWeakening: 0.5 } },
  { match: /banks?\b/i, row: { ratesRising: -0.3 } },
  { match: /insurance/i, row: { ratesRising: 0.1 } },
  { match: /shipping|marine|logistics|freight/i, row: { oilShock: -0.4, geoStress: -0.4 } },
  { match: /fertili[sz]er|agricultur/i, row: { oilShock: -0.4 } },
  { match: /cement|building material/i, row: { oilShock: -0.4 } },
];

export function mapSector(sector = '', industry = '') {
  const s = `${sector}`.toLowerCase();
  const i = `${industry}`.toLowerCase();
  if (/bank|financial|nbfc|insurance|capital markets/.test(s + ' ' + i)) return 'Financial';
  if (/tech|software|semiconductor|information/.test(s)) return 'Technology';
  if (/health|pharma|drug|biotech|medical/.test(s)) return 'Healthcare';
  if (/energy|oil|gas|petroleum/.test(s)) return 'Energy';
  if (/material|steel|metal|mining|chemical/.test(s)) return 'Materials';
  if (/defensive|fmcg|food|beverage|staples/.test(s)) return 'ConsumerDef';
  if (/cyclical|auto|retail|discretionary/.test(s)) return 'ConsumerCyc';
  if (/real estate|reit|housing/.test(s)) return 'RealEstate';
  if (/util|power|electric/.test(s)) return 'Utilities';
  if (/industrial|engineer|infra|construct|capital goods/.test(s)) return 'Industrials';
  if (/communication|telecom|media/.test(s)) return 'Communication';
  return 'General';
}

/** Sensitivity row for a company, with industry overrides applied. */
export function exposureFor(sector, industry) {
  const key = mapSector(sector, industry);
  const row = { ...SECTORS[key] };
  for (const o of INDUSTRIES) if (o.match.test(industry || '')) Object.assign(row, o.row);
  return { sectorKey: key, row };
}
