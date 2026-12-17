# InvestIQ analysis model (v2.1)

How the score on the Analysis page is produced, what it means, and what testing has shown so far.
Code lives in `lib/engine/`.

## What the score is (and is not)

The score (0–100) ranks how well a stock's current data lines up across four layers. **It is not a
probability of profit.** The Track Record page shows how each score band has actually performed, and
that is the only evidence of accuracy the product should claim.

## Layers

| Layer | Weight | Inputs | File |
|---|---|---|---|
| Fundamentals | 45% | Valuation range, quality (ROE, margins, D/E, liquidity, FCF), growth | `fundamental.js` |
| Price trend & momentum | 25% | Trend (50/200 EMA), 12-1 month momentum, 6-month strength vs index, 1-month reversal | `technical.js` |
| Macro & geopolitics | 15% | Rupee, Brent/WTI, US 10Y, dollar index, India VIX/VIX, index trend, gold (geo-stress) and news stress, mapped through sector sensitivities | `macro.js`, `exposures.js` |
| News & events | 15% | Classified recent headlines (earnings, guidance, regulation, rates, war/sanctions, tariffs…) with recency decay | `news.js` |

Each layer returns a score in [−1, 1] and a **coverage** in [0, 1] (share of its inputs that had data).
Effective weight = weight × coverage, so missing data reduces a layer's influence instead of adding
points. When overall coverage is low the composite is shrunk toward 50 (HOLD).

Signals: ≥72 with ≥75% coverage, positive fundamentals and trend, and no red flags → HIGH CONVICTION BUY;
≥60 ACCUMULATE; 43–59 HOLD; 31–42 REDUCE; ≤30 AVOID / SELL.

Red flags (block the top rating): D/E > 3 (non-financials), negative ROE, trailing losses, current ratio < 0.7.

## Valuation

- Non-financials: two-stage DCF (5 years at the growth estimate, fading to terminal growth over years
  6–10), averaging two cash measures: reported free cash flow, and earnings-based FCFE
  = net income × (1 − g / ROE). Heavy-capex companies have depressed FCF, so the blend avoids absurd results.
- Banks, insurers, lenders: justified P/B = BVPS × (ROE − g) / (COE − g).
- Cost of equity = risk-free + beta × equity risk premium (INR 6.8% + 6.5%; USD live 10Y + 5%).
  Yahoo betas are used only for US listings and are clamped to 0.8–1.6.
- Growth = recent revenue/earnings growth shrunk 50% toward long-run nominal growth (INR 10%, USD 5%).
- Bear / base / bull values vary growth and discount rate.

**Calibration finding (Dec 2026):** with these assumptions the median large cap shows −63% (India) and
−47% (US) "upside": markets persistently price large caps above conservative DCFs. So the valuation
**score** compares a stock with the median of a 15-stock large-cap basket in the same market
(`valuationBaseline.js`), i.e. "cheaper or dearer than the typical large cap". The absolute range is
still displayed.

## News and geopolitics

- Company news: Google News headlines for the company (last ~3 weeks), matched by aliases and
  classified by rules (fraud, regulatory action, earnings beat/miss, guidance up/down, rating changes,
  order wins, buybacks, dilution, management exits…). Each event has a fixed impact and decays with age;
  score = Σ impact × weight / (Σ weight + 1), so one headline can never dominate. No news = neutral.
- Geopolitical stress: the recency-weighted **share** of general World/Business top stories (US and India
  editions) that describe conflict, sanctions, tariffs or oil-supply disruption, measured against a
  baseline of 6% (the level observed on a typical day, Dec 2026). It feeds the macro layer's
  "geopolitical stress" factor together with gold vs its 200-day average, so defence and gold names
  benefit and airlines, shipping and cyclicals are penalised when stress rises.
- The news layer is live-only: the nightly track-record universe run and the backtest skip it, so
  logged signals for that run reflect fundamentals, trend and macro only.

## Backtest results (price-trend layer)

Walk-forward test, monthly, 2017–2026, using only data available at each date (`lib/backtest.js`,
`/api/backtest`). Fundamentals and news cannot be replayed point-in-time with free data.

Cross-sectional rank correlation (IC) between each component and the next 3-month return, 25 Indian and
25 US large caps (t-stats are overstated by roughly √3 because 3-month windows overlap):

| Component | India IC (t) | US IC (t) |
|---|---|---|
| Trend (EMA) | 0.002 (0.1) | −0.059 (−2.5) |
| 12-1M momentum | 0.006 (0.2) | 0.028 (1.0) |
| 6M strength vs index | −0.002 (−0.1) | 0.027 (1.0) |
| MACD | −0.056 (−2.3) | 0.002 (0.1) |
| 1M reversal | 0.046 (2.1) | −0.002 (−0.1) |
| **v2.0 technical score** | −0.004 (−0.2) | 0.030 (1.1) |
| **v2.1 technical score** | 0.028 (1.1) | 0.022 (0.8) |

Conclusions acted on in v2.1: MACD removed from scoring; 1-month reversal added; momentum and relative
strength carry most weight; the technical layer's share of the composite was cut from 35% to 25%.
Timing single stocks with the trend score underperformed buy-and-hold for TCS, Reliance, Infosys and Apple
(it mainly reduced drawdowns). **Price signals alone have weak predictive power among large caps** — this
is consistent with the academic literature, and the UI says so.

## Validating changes

1. Change weights only with evidence: rerun the IC test on a broad universe and compare with the track record.
2. Bump `MODEL_VERSION` in `confluence.js` whenever scoring changes so the track record separates versions.
3. Sector sensitivities in `exposures.js` are judgement-based starting points; recalibrate them against
   realised returns once there is enough track record.
