"""
NFL data ingestion.

Pulls game results and *closing* market lines from nflverse (via nfl_data_py)
and caches them to local parquet. Nothing here is called during a backtest run —
the backtest reads only the cached files.

Two datasets:
  games   one row per game: teams, final score, and closing spread/moneyline/total.
  pbp     play-by-play with EPA, used later to derive team ratings (Phase 3).

Line provenance: nflverse schedule lines are CLOSING lines, sourced from Lee
Sharpe's games dataset. `spread_line` is from the HOME team's perspective
(positive => home favored). Columns are labeled explicitly to avoid the
opening/closing confusion called out in the build spec.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import nfl_data_py as nfl
import pandas as pd

CACHE_DIR = Path(__file__).parent / "cache"
DEFAULT_SEASONS = list(range(2006, 2026))  # 20 seasons through 2025

GAMES_COLUMNS = [
    "game_id",
    "season",
    "game_type",
    "week",
    "gameday",
    "away_team",
    "home_team",
    "away_score",
    "home_score",
    "result",           # home_score - away_score (nflverse convention)
    "total",            # away_score + home_score
    "location",         # 'Home' or 'Neutral'
    "away_rest",
    "home_rest",
    "div_game",
    "roof",
    # --- CLOSING market lines (labeled to prevent opening/closing confusion) ---
    "spread_line",      # closing spread, home perspective (positive => home favored)
    "away_moneyline",   # closing American moneyline, away
    "home_moneyline",   # closing American moneyline, home
    "total_line",       # closing total
]


def fetch_games(seasons: list[int]) -> pd.DataFrame:
    df = nfl.import_schedules(seasons)
    missing = [c for c in GAMES_COLUMNS if c not in df.columns]
    if missing:
        raise RuntimeError(
            f"nflverse schema drift: expected columns not found: {missing}. "
            f"Available: {sorted(df.columns)}"
        )
    games = df[GAMES_COLUMNS].copy()

    # Rename to make closing-line provenance unmistakable downstream.
    games = games.rename(
        columns={
            "spread_line": "closing_spread_home",
            "away_moneyline": "closing_ml_away",
            "home_moneyline": "closing_ml_home",
            "total_line": "closing_total",
        }
    )
    games["is_neutral_site"] = games["location"].eq("Neutral")
    games["has_closing_ml"] = games["closing_ml_home"].notna() & games["closing_ml_away"].notna()
    games["has_final_score"] = games["result"].notna()
    return games


def report_coverage(games: pd.DataFrame) -> None:
    """Surface non-random missingness in the odds (survivorship pitfall)."""
    played = games[games["has_final_score"]]
    total = len(played)
    ml = int(played["has_closing_ml"].sum())
    print(f"  games with final score:      {total}")
    print(f"  games with closing moneyline: {ml} ({ml / total:.1%})")
    if ml < total:
        gap = played[~played["has_closing_ml"]]
        by_season = gap.groupby("season").size()
        print("  moneyline GAPS by season (check for non-random missingness):")
        for season, n in by_season.items():
            print(f"    {season}: {n} missing")


def fetch_pbp(seasons: list[int]) -> pd.DataFrame:
    # EPA + the fields needed to split offense/defense/special-teams contribution.
    cols = [
        "game_id",
        "season",
        "week",
        "posteam",
        "defteam",
        "home_team",
        "away_team",
        "play_type",
        "special",
        "epa",
    ]
    df = nfl.import_pbp_data(seasons, columns=cols, downcast=True, cache=False)
    return df


def main() -> int:
    parser = argparse.ArgumentParser(description="Ingest NFL games and play-by-play to parquet.")
    parser.add_argument(
        "--seasons",
        nargs="+",
        type=int,
        default=DEFAULT_SEASONS,
        help="Seasons to fetch (default: 2006-2025).",
    )
    parser.add_argument(
        "--pbp",
        action="store_true",
        help="Also fetch play-by-play (large; ~hundreds of MB across all seasons).",
    )
    args = parser.parse_args()

    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    print(f"Fetching games for {min(args.seasons)}-{max(args.seasons)} ({len(args.seasons)} seasons)...")
    games = fetch_games(args.seasons)
    games_path = CACHE_DIR / "games.parquet"
    games.to_parquet(games_path, index=False)
    print(f"Wrote {len(games)} games -> {games_path}")
    report_coverage(games)

    if args.pbp:
        print(f"\nFetching play-by-play for {len(args.seasons)} seasons (this is slow)...")
        pbp = fetch_pbp(args.seasons)
        pbp_path = CACHE_DIR / "pbp.parquet"
        pbp.to_parquet(pbp_path, index=False)
        print(f"Wrote {len(pbp)} plays -> {pbp_path}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
