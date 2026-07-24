"""
Export the walk-forward backtest dataset to JSON.

Joins each week-W game to the team ratings that were valid as of the START of
week W (built by data/ratings.py from strictly-prior data), attaches the closing
market lines and the realized outcome, and writes a flat JSON array the TS
evaluation harness consumes. This same file is the Phase-6 precompute.

No modeling happens here beyond the join — win probability, de-vig, and metrics
all live in /core and /eval (TypeScript), so the math has one source of truth.
"""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

DATA_CACHE = Path(__file__).parent.parent / "data" / "cache"
PARAMS_PATH = Path(__file__).parent.parent / "data" / "params.json"
OUT_DIR = Path(__file__).parent / "data"

# Minimum in-season games each team must have to be rated. Ratings before this
# are dominated by the carryover prior and add noise to the backtest.
MIN_GAMES = 4


def build_dataset() -> list[dict]:
    games = pd.read_parquet(DATA_CACHE / "games.parquet")
    ratings = pd.read_parquet(DATA_CACHE / "ratings.parquet")

    played = games.dropna(subset=["result"]).copy()

    r = ratings[["season", "week", "team", "net_pts", "games_played"]]
    home = r.rename(
        columns={"team": "home_team", "net_pts": "home_net_pts", "games_played": "home_gp"}
    )
    away = r.rename(
        columns={"team": "away_team", "net_pts": "away_net_pts", "games_played": "away_gp"}
    )

    df = played.merge(home, on=["season", "week", "home_team"], how="inner")
    df = df.merge(away, on=["season", "week", "away_team"], how="inner")

    # Both teams need enough history, and both closing moneylines must exist.
    df = df[(df["home_gp"] >= MIN_GAMES) & (df["away_gp"] >= MIN_GAMES)]
    df = df.dropna(subset=["closing_ml_home", "closing_ml_away"])

    records = []
    for _, g in df.iterrows():
        records.append(
            {
                "game_id": g["game_id"],
                "season": int(g["season"]),
                "week": int(g["week"]),
                "home_team": g["home_team"],
                "away_team": g["away_team"],
                "home_net_pts": round(float(g["home_net_pts"]), 4),
                "away_net_pts": round(float(g["away_net_pts"]), 4),
                "is_neutral_site": bool(g["is_neutral_site"]),
                "closing_ml_home": int(g["closing_ml_home"]),
                "closing_ml_away": int(g["closing_ml_away"]),
                "actual_margin": float(g["result"]),  # home - away
                "home_win": 1 if g["result"] > 0 else (0 if g["result"] < 0 else None),  # None = tie
            }
        )
    return records


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    records = build_dataset()
    params = json.loads(PARAMS_PATH.read_text())

    payload = {
        "params": params,
        "generated_from": "data/cache/{games,ratings}.parquet",
        "min_games_each_team": MIN_GAMES,
        "n_games": len(records),
        "games": records,
    }
    out = OUT_DIR / "backtest.json"
    out.write_text(json.dumps(payload, separators=(",", ":")))

    ties = sum(1 for r in records if r["home_win"] is None)
    seasons = sorted({r["season"] for r in records})
    print(f"Wrote {len(records)} games -> {out}")
    print(f"Seasons: {seasons[0]}-{seasons[-1]} ({len(seasons)} seasons), ties (pushes): {ties}")


if __name__ == "__main__":
    main()
