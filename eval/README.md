# /eval — the evaluation harness

This is the part that matters. Anyone can ship a calculator; this proves whether
the model actually works. It replays 20 NFL seasons strictly walk-forward and
scores the model against the de-vigged closing market, with confidence intervals.

## Run

```bash
# 1. (Python) export the as-of dataset from cached ratings + games
cd ../data && source .venv/bin/activate && cd ../eval && python export.py

# 2. (TS) score the model against the market
npm install
npm run backtest        # prints the report, writes data/results.json
npm test                # metrics unit tests
```

## Pieces

- **`export.py`** — joins each week-W game to the ratings valid as of the start of
  week W (built by `data/ratings.py` from strictly prior data), attaches closing
  lines and outcomes, writes `data/backtest.json`. Pure join, no modeling.
- **`metrics.ts`** — Brier, log loss, calibration curve, ROI, CLV, and a seeded
  bootstrap for confidence intervals. Pure functions, unit-tested.
- **`backtest.ts`** — turns rating differentials into win probabilities with
  `/core`, de-vigs the closing line with `/core`, scores model vs market, writes
  `data/results.json` for the frontend.

## Leakage

The single most common way this kind of project silently fails. Every rating in
the dataset was built from strictly-prior data, and `data/test_ratings.py`
asserts it: it rebuilds a week-W prediction after deleting all week-≥W plays and
checks the prediction is unchanged to 1e-9. If any future data leaked, that test
fails.

## Results (2006–2025, 3,704 games)

Pre-registered parameters (`data/params.json`, committed before this backtest ran).

| Metric | Model | Market (de-vig close) | Gap [95% CI] |
|---|---|---|---|
| Brier score | 0.2211 | 0.2085 | **+0.0127** [+0.0096, +0.0156] |
| Log loss | 0.6324 | 0.6038 | **+0.0286** [+0.0220, +0.0356] |

**The model is significantly worse than the closing line** — both CIs exclude
zero. This is the honest, expected result: the closing line aggregates far more
information than team EPA alone, and it is very hard to beat.

**Calibration is good even though sharpness isn't.** Predicted home-win
probability tracks the realized rate closely across bins (e.g. 0.55→0.55,
0.65→0.66, 0.74→0.75). The model is honest about its own uncertainty; it just
carries less information than the market.

**ROI is negative.** Betting every spot where the model shows a >2% edge *into the
closing line* (pessimistic — the close is the sharpest price of the week):

| Staking | ROI | Bets | 95% CI (week-block bootstrap) |
|---|---|---|---|
| Flat | **−7.26%** | 3,029 | [−12.84%, −1.57%] |
| ¼-Kelly | **−7.05%** | 3,029 | [−13.42%, −0.92%] |

The model flags an "edge" on ~82% of games — which is the tell: a model that
disagrees with the market everywhere hasn't found edges, it's just less sharp.
Those disagreements lose money. **Disagreement is not edge.**

## What this does NOT show

- **CLV is not computed.** The dataset holds only *closing* lines. Real closing-
  line value needs a bet-time price earlier than the close; comparing close to
  close is 0 by construction. Reported as N/A, not faked. Adding opening lines is
  the obvious next step.
- **A positive ROI would not have validated anything at this sample size** either.
  The week-block bootstrap CI is ±5–6% wide over 20 seasons; a single season
  (~272 games) cannot distinguish a 10% return from noise. Brier and calibration
  converge much faster and are the trustworthy signals here.

## Honest bottom line

The pipeline is correct and leak-free, and the model is well-calibrated — but it
does **not** beat the market, and betting its disagreements loses money. That is
the finding. Shipping it as a "profitable model" would be the dishonest move.
