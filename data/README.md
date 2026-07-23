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
- `cache/pbp.parquet` — play-by-play with EPA, for deriving ratings in Phase 3.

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

## NBA

NBA closing-line history has no free equivalent to nflverse and likely needs a paid
odds API. Per the build spec, NFL ships first rather than stalling on NBA sourcing.
