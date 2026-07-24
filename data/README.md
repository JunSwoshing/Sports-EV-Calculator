# /data — ingestion and caching

Talks to the outside world so `/eval` never has to. The backtest reads only the
parquet files in `cache/`; it never hits the network.

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Usage

```bash
python fetch.py                 # games only (fast), 2006-2025
python fetch.py --pbp           # also pull play-by-play with EPA (slow, large)
python fetch.py --seasons 2020 2021 2022
```

Outputs (git-ignored):

- `cache/games.parquet` — one row per game: teams, final score, and **closing**
  spread / moneyline / total.
- `cache/pbp.parquet` — play-by-play with EPA, for deriving the team ratings.

## Line provenance (read this)

nflverse schedule lines are **closing** lines (Lee Sharpe's games dataset), not
opening lines. This matters: CLV is meaningless if compared against the wrong one.
Columns are renamed on ingest to make it unmistakable:

| Raw nflverse | Cached as | Meaning |
|---|---|---|
| `spread_line` | `closing_spread_home` | closing spread, **home** perspective (positive => home favored) |
| `home_moneyline` | `closing_ml_home` | closing American moneyline, home |
| `away_moneyline` | `closing_ml_away` | closing American moneyline, away |
| `total_line` | `closing_total` | closing total |

`result` is nflverse convention: `home_score - away_score`.

## Odds coverage / survivorship

Moneyline coverage is ~97.5% across 2006-2025, but the gaps are **not random** —
they concentrate in 2006-2009 (early data quality). Spread lines are 100% covered.
`fetch.py` prints a per-season gap report on every run, and `games.parquet` carries
a `has_closing_ml` flag so downstream code can filter explicitly rather than
silently dropping games. Do not treat missing lines as missing-at-random.

## Ratings (`ratings.py`)

Derives team power ratings from play-by-play EPA, replacing the manual sliders.

```bash
python ratings.py --k 600 --carryover 0.65   # build + cache cache/ratings.parquet
```

Pipeline:

1. **EPA per play, split by unit** — offense (EPA when `posteam`), defense (EPA
   allowed when `defteam`, lower is better), special teams (`special == 1`).
2. **Opponent adjustment** — iterative two-way additive model
   (`obs_off_epa ≈ league + off[team] + def[opp]`), solved by alternating
   play-weighted means until convergence.
3. **Regression to the mean** — each unit shrunk by `weight = n / (n + k)`.
   Early weeks (small `n`) shrink hard toward the prior; later weeks trust the
   sample. `k` is **fit on data**, not guessed.
4. **Cross-season carryover** — a season's shrinkage target is the previous
   season's ending rating × `carryover`, not zero, so week 1 isn't a blank slate.
5. **Points scale** — a single fitted `scale` maps net EPA/play to points:
   `projected_margin = net_pts[home] − net_pts[away] + hfa`.

### Fitted hyperparameters (`params.json`)

`k` and `carryover` were fit by minimizing **strict walk-forward** margin RMSE
(each game predicted only from prior-week and prior-season data) over a grid. The
RMSE surface is flat across `k ∈ [600, 1300]`, `carryover ∈ [0.55, 0.85]` — the
exact value barely matters — so locked, round values from the plateau center are
used: `k = 600`, `carryover = 0.65`.

| Metric | Value |
|---|---|
| Model walk-forward margin RMSE | **13.54** |
| Market closing-spread RMSE | **13.21** |
| Fitted HFA | 2.09 pts |

The model is ~0.3 points **worse** than the closing spread. That is the expected,
honest result: the closing line is very hard to beat. The backtest quantifies whether
the model nonetheless has any exploitable disagreement, with confidence intervals.

Params were committed to git **before** the backtest was written (timestamp = pre-registration).

### `cache/ratings.parquet`

One row per `(season, week, team)`, as-of the **start** of that week (prior data
only). `net_pts` is the power rating that feeds the margin. `off_pts` / `def_pts`
(positive = good defense) / `st_pts` are this-season components for display and do
**not** sum to `net_pts` when a carryover prior is in effect (the prior is applied
once, to the net). `games_played` shows how settled the rating is.

## NBA

NBA closing-line history has no free equivalent to nflverse and likely needs a paid
odds API. Per the build spec, NFL ships first rather than stalling on NBA sourcing.
