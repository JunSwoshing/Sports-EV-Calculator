# Sports EV Calculator — an NFL win-probability model that proves whether it works

**Live:** https://junswoshing.github.io/Sports-EV-Calculator/

A straight-up (moneyline) win-probability model for the NFL. It derives team power
ratings from play-by-play EPA, turns them into win probabilities, and holds those
up against the de-vigged market price. The point of the project is **not** the
calculator — it is the evaluation harness that answers the only question that
matters:

> Does the model actually beat the market?

**No. It does not.** Over 20 seasons the model is well-calibrated but measurably
less sharp than the closing line, and betting its disagreements loses money. That
finding — with confidence intervals, and stated plainly — is the deliverable. Most
projects in this space ship a slick UI and quietly skip the part where they check.

---

## TL;DR results (2006–2025, 3,704 games, strict walk-forward)

| Metric | Model | Market (de-vigged close) | Gap [95% CI] |
|---|---|---|---|
| Brier score | 0.2211 | 0.2085 | **+0.0127** [+0.0096, +0.0156] |
| Log loss | 0.6324 | 0.6038 | **+0.0286** [+0.0220, +0.0356] |
| Margin RMSE | 13.54 | 13.21 | +0.33 |

Both skill-gap CIs exclude zero: the model is **significantly worse** than the
closing line. It is, however, honestly calibrated (predicted 60% wins ≈ 60% of the
time). ROI from betting its >2% "edges" into the closing line:

| Staking | ROI | Bets | 95% CI (week-block bootstrap) |
|---|---|---|---|
| Flat | **−7.26%** | 3,029 | [−12.84%, −1.57%] |
| ¼-Kelly | **−7.05%** | 3,029 | [−13.42%, −0.92%] |

Closing-line value (CLV) is reported as **N/A** — only closing lines were cached,
and close-vs-close CLV is 0 by construction. Faking it would have been easy and
wrong.

---

## Why this is built the way it is

The differentiator is the backtest, so the architecture exists to make the backtest
trustworthy:

```
/core          Pure math. No I/O, no framework. 100% test coverage.
  odds.ts        American/decimal conversion, de-vig, EV, Kelly
  probability.ts normal CDF, margin -> win probability
  ratings.ts     unit ratings -> team strength -> projected margin
/data          Ingestion + rating derivation (Python). Talks to the outside world.
  fetch.py       pulls schedules, results, CLOSING lines, play-by-play (nflverse)
  ratings.py     EPA -> opponent-adjusted, regressed, points-scaled ratings
  params.json    fitted hyperparameters, committed BEFORE the backtest
  test_ratings.py the leakage assertion
/eval          The part that matters.
  export.py      joins as-of ratings + closing lines + outcomes -> JSON
  metrics.ts     Brier, log loss, calibration, ROI, CLV, bootstrap CIs (tested)
  backtest.ts    scores model vs market, writes results.json
/web           Vite + React + TS frontend. Imports the SAME math from /core.
```

`/core` imports nothing from `/data` or `/web`. The frontend and the backtest both
call the *same* unit-tested functions, so the number you see in the browser is the
number that was validated. There is one source of truth for the math.

---

## The model

### 1. Ratings from EPA

Per team, per week, from play-by-play:

1. **Offensive / defensive / special-teams EPA per play**, split by unit. Defense
   is EPA *allowed* (lower is better).
2. **Opponent adjustment** — an iterative two-way additive model
   (`observed_off_epa ≈ league + off[team] + def[opponent]`) solved by alternating
   play-weighted means. This separates "good offense" from "played bad defenses."
3. **Regression to the mean** — each unit shrunk by `weight = n / (n + k)`. Early in
   the season `n` is small, so ratings sit near league average; they earn their
   extremity as the sample grows. `k` is **fit on data**, not guessed.
4. **Cross-season carryover** — a season starts from the previous season's ending
   rating × `carryover`, not from zero, so week 1 isn't a blank slate.
5. **Points scale** — one fitted `scale` maps net EPA/play to points, so
   `projected_margin = net_pts[home] − net_pts[away] + HFA`.

### 2. The unit weights (and why coaching is weighted lowest)

The manual-override model apportions team strength across four phases. Expressed as
a share of total swing:

| Unit | Swing (pts) | Weight | Rationale |
|---|---|---|---|
| Offense | 6.0 | **≈ 49%** | Passing/rushing efficiency explains the most game-to-game variance. |
| Defense | 4.5 | **≈ 37%** | Real and large, but noisier and more opponent-dependent than offense. |
| Special teams | 1.0 | **≈ 8%** | Field position and kicking matter, but a fraction of a full down of offense. |
| Coaching | 0.8 | **≈ 6%** | Weighted lowest **because it is largely double-counted inside unit performance** — good coaching already shows up as better offensive and defensive EPA. Rating it separately would count it twice. |

The **data-derived** pipeline makes this concrete: it has no "coaching" input at
all. Coaching effects are subsumed into offensive and defensive EPA, which is
exactly the reason the manual weight is small. The pipeline validates the
intuition rather than restating it.

### 3. Sigma calibration (checked against real outcomes)

Win probability is `Φ(projected_margin / σ)` with `σ = 13.5` for the NFL. Below,
the model's implied win rate for a favorite of N points vs. the **actual** straight-
up win rate of favorites at that closing spread over 2006–2025:

| Spread | Model `Φ(N/13.5)` | Historical (real data) | n |
|---|---|---|---|
| 3 | 58.8% | 55.8% | 1,234 |
| 7 | 69.8% | 74.9% | 594 |
| 10 | 77.1% | 81.9% | 299 |
| 14 | 85.0% | 88.5% | 130 |

`σ = 13.5` is a defensible central value, but honestly it is not perfect on this
sample: it slightly **over**states short favorites and **under**states heavy ones —
real favorites win a bit more at the top of the board than a single fixed sigma
predicts. A margin-dependent sigma would fit the tails better; it is listed under
limitations rather than quietly patched in.

### Domain constants

```
NFL margin sigma   13.5     NFL home field   1.8 (reference) / 2.09 (fit)   Neutral site   0.0
Unit swing (pts a 100-rated unit adds over a 50-rated one):
  Offense 6.0   Defense 4.5   Special teams 1.0   Coaching 0.8
```

---

## The evaluation harness

### Strict walk-forward, and a test that proves it

For every week W, ratings may use **only** data from before week W. This is the
single most common way a project like this silently fails, so it is asserted, not
assumed: `data/test_ratings.py` rebuilds a week-W prediction after deleting every
play from week W onward and checks the prediction is unchanged to 1e-9. If any
future data leaked, that test fails.

### What the harness reports

- **Calibration curve** — plotted in the app. Predicted home-win probability tracks
  the realized rate closely across the range; the model is honest about its
  uncertainty.
- **Brier score vs. market** — the model is worse by 0.0127, CI [+0.0096, +0.0156].
- **Log loss** — worse by 0.0286, same story, penalizing confident errors harder.
- **ROI at fractional Kelly** — −7% into the closing line, CI excludes zero. The
  model flags an "edge" on ~82% of games, which is itself the tell: a model that
  disagrees with the market *everywhere* has not found edges, it is just less sharp.
  **Disagreement is not edge.**
- **CLV** — N/A. See below.

Confidence intervals come from a seeded bootstrap (reproducible). ROI uses a
**week-level block bootstrap** because six Sunday games are not independent —
resampling individual bets would understate the variance.

### Read ROI last, and with its standard error

Over ~272 games (one season) the standard error on ROI is roughly 6%, so a single
season cannot distinguish a 10% return from noise. Brier and calibration converge
far faster and are the trustworthy signals. A positive ROI over one season would
**not** have validated anything, and this README would say so even if the number
had come out green.

---

## Pre-registered vs. tuned

To avoid tuning on the test set:

- **Pre-registered (fit, then frozen before the backtest):** the regression constant
  `k = 600` and cross-season `carryover = 0.65`, chosen from a walk-forward RMSE
  grid whose surface is flat across `k ∈ [600, 1300]`, `carryover ∈ [0.55, 0.85]`
  (the exact value barely matters). These were written to `data/params.json` and
  committed **before** the evaluation harness was written — the commit that adds the
  ratings pipeline and `params.json` precedes the commit that adds the backtest, so
  the git history fixes the ordering.
- **Tuned / structural, disclosed:** the EPA→points `scale` and `HFA` are ordinary
  least-squares fits given `k` and `carryover`; `σ = 13.5` is a domain constant, not
  fit here. The de-vig method shown by default is proportional.
- **Honest caveat:** `k` and `carryover` were fit on all 20 seasons rather than a
  held-out block, so they are pre-registered relative to the *scoring* but not
  cross-validated across time. Given the flatness of the RMSE surface this has
  negligible effect, but it is a real caveat and stated as one.

---

## Pitfalls, and how each is handled

- **Lookahead bias** → asserted against by `test_ratings.py`.
- **Tuning on the test set** → parameters committed before the backtest; ordering in git.
- **Correlated simultaneous bets** → ROI CI is a week-block bootstrap; weekly stake
  is capped rather than summed.
- **Survivorship in odds data** → moneyline coverage is ~97.5% and the gaps cluster
  non-randomly in 2006–2009; `has_closing_ml` flags them and `fetch.py` prints a
  coverage report. Nothing is silently dropped.
- **Opening vs. closing lines** → columns are relabeled on ingest
  (`closing_spread_home`, `closing_ml_home/away`); CLV is refused rather than
  computed against the wrong line.
- **Reading a positive ROI as validation** → it wouldn't be, at this sample size,
  and the README says so regardless of sign.

---

## Reproduce it

```bash
# Math core (no network, no data)
cd core && npm install && npm test          # 44 tests, 100% coverage

# Data pipeline (Python)
cd data && python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python fetch.py --pbp                         # cache games + play-by-play (parquet)
python ratings.py                             # derive ratings -> cache/ratings.parquet
python -m pytest test_ratings.py              # leakage assertion + sanity

# Evaluation harness (TS)
cd ../eval && source ../data/.venv/bin/activate && python export.py
npm install && npm test                       # metrics unit tests
npm run backtest                              # prints the report, writes results.json

# Frontend
cd ../web && npm install && npm run dev       # or: npm run build
```

The large parquet cache and the Python venv are git-ignored, so the repo does not
carry the raw data — re-run `fetch.py` to regenerate it. The model outputs the
frontend needs are precomputed to small committed JSON (`web/src/data/`), so the
deployed browser never runs the pipeline.

---

## Scope and limitations

- **NFL only.** NBA is deferred: there is no free equivalent to nflverse for NBA
  closing-line history, and shipping a real, validated NFL model beats stalling on
  NBA data sourcing. The math core is league-agnostic; only the data layer is NFL.
- **Fixed sigma** misfits the tails slightly (see the calibration table). A
  margin-dependent sigma is the obvious next improvement.
- **No CLV** without opening/bet-time lines. Adding an opening-line source is the
  single highest-value extension — it would let the harness measure whether the
  model's disagreements are directionally right even when the final price isn't beaten.
- **Ratings are team-level**, not player- or injury-adjusted beyond what EPA already
  encodes. A key QB injury is not modeled explicitly.

## Honest bottom line

The pipeline is correct and leak-free, the math is unit-tested, and the model is
well-calibrated — but it does **not** beat the market, and betting its
disagreements loses money. That is the result. Presenting this as a profitable
picks tool would be the dishonest move; it is presented as what it is.

*Not betting advice.*
