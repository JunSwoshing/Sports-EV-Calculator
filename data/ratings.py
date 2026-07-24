"""
Derive team ratings from play-by-play EPA.

Pipeline, per the build spec:
  1. Offensive / defensive / special-teams EPA per play, split by unit.
  2. Opponent-strength adjustment (iterative, two-way additive model).
  3. Regression toward the mean: weight = n / (n + k), with k fit on data.
  4. Conversion to points-per-game so it plugs into the margin formula.

Nothing here peeks at the future on its own, but leakage-safety is the caller's
job: `build_asof_ratings` only ever passes rows strictly before the target week.
The evaluation harness (Phase 4) asserts that.

Sign conventions (all EPA/play, league-average-relative):
  off_adj > 0  -> offense adds more expected points than average
  def_adj < 0  -> defense allows fewer expected points than average (good)
  net = off_adj - def_adj + st_adj  (good offense, good defense, good ST all raise it)
"""
from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import pandas as pd

CACHE_DIR = Path(__file__).parent / "cache"
OFF_PLAY_TYPES = ("run", "pass")


# ---------------------------------------------------------------------------
# 1. Per-game team EPA (offense / defense / special teams)
# ---------------------------------------------------------------------------

def game_team_epa(pbp: pd.DataFrame) -> pd.DataFrame:
    """
    One row per (game, team): the team's offensive, defensive, and special-teams
    EPA per play in that game, plus play counts and home/opponent context.
    """
    epa = pbp[pbp["epa"].notna()]
    off_plays = epa[(epa["special"] == 0) & (epa["play_type"].isin(OFF_PLAY_TYPES))]
    st_plays = epa[epa["special"] == 1]

    # Offense: EPA generated when this team has the ball.
    off = (
        off_plays.groupby(["game_id", "season", "week", "posteam", "defteam"])["epa"]
        .agg(off_epa="mean", off_plays="size")
        .reset_index()
        .rename(columns={"posteam": "team", "defteam": "opp"})
    )
    # Defense: EPA allowed when this team is on defense.
    deff = (
        off_plays.groupby(["game_id", "defteam"])["epa"]
        .agg(def_epa="mean", def_plays="size")
        .reset_index()
        .rename(columns={"defteam": "team"})
    )
    # Special teams: net EPA on ST plays where this team had possession/execution.
    st = (
        st_plays.groupby(["game_id", "posteam"])["epa"]
        .agg(st_epa="mean", st_plays="size")
        .reset_index()
        .rename(columns={"posteam": "team"})
    )

    out = off.merge(deff, on=["game_id", "team"], how="left")
    out = out.merge(st, on=["game_id", "team"], how="left")
    out["st_epa"] = out["st_epa"].fillna(0.0)
    out["st_plays"] = out["st_plays"].fillna(0).astype(int)
    return out


# ---------------------------------------------------------------------------
# 2. Opponent adjustment (iterative two-way additive model)
# ---------------------------------------------------------------------------

def opponent_adjust(rows: pd.DataFrame, iterations: int = 20) -> pd.DataFrame:
    """
    Decompose each observed offensive EPA into team-offense + opponent-defense:
        obs_off_epa[t vs o] ~= league_mean + off[t] + def[o]
    and solve by alternating means (Gauss-Seidel). Returns per-team
    league-relative off_adj / def_adj / st_adj plus play counts.

    `rows` must have: team, opp, off_epa, def_epa, st_epa, off_plays, def_plays, st_plays.
    """
    league_off = np.average(rows["off_epa"], weights=rows["off_plays"])
    teams = pd.Index(sorted(set(rows["team"]) | set(rows["opp"])))
    off = pd.Series(0.0, index=teams)
    deff = pd.Series(0.0, index=teams)

    # Pre-group for speed: each team's offensive games (with opponent) and defensive games.
    off_games = rows[["team", "opp", "off_epa", "off_plays"]].copy()
    def_games = rows[["team", "opp", "off_epa", "off_plays"]].copy()  # opp's offense vs this team's D

    for _ in range(iterations):
        # off[t] = play-weighted mean over t's offensive games of (obs - league - def[opp])
        adj = off_games["off_epa"].values - league_off - deff.reindex(off_games["opp"]).values
        off = (
            pd.Series(adj * off_games["off_plays"].values, index=off_games["team"].values)
            .groupby(level=0).sum()
            .div(off_games.groupby("team")["off_plays"].sum())
            .reindex(teams).fillna(0.0)
        )
        # def[t] = play-weighted mean over games where opp==t of (obs - league - off[opp_offense])
        adj_d = def_games["off_epa"].values - league_off - off.reindex(def_games["team"]).values
        deff = (
            pd.Series(adj_d * def_games["off_plays"].values, index=def_games["opp"].values)
            .groupby(level=0).sum()
            .div(def_games.groupby("opp")["off_plays"].sum())
            .reindex(teams).fillna(0.0)
        )

    # Special teams: opponent adjustment is negligible; use league-relative raw mean.
    w = rows["st_plays"].clip(lower=1)
    league_st = np.average(rows["st_epa"], weights=w)
    wsum = pd.Series((rows["st_epa"] * w).values, index=rows["team"].values).groupby(level=0).sum()
    weight = pd.Series(w.values, index=rows["team"].values).groupby(level=0).sum()
    st = (wsum / weight - league_st).reindex(teams).fillna(0.0)

    off_n = rows.groupby("team")["off_plays"].sum().reindex(teams).fillna(0)
    def_n = rows.groupby("opp")["off_plays"].sum().reindex(teams).fillna(0)
    st_n = rows.groupby("team")["st_plays"].sum().reindex(teams).fillna(0)

    return pd.DataFrame(
        {
            "off_adj": off,
            "def_adj": deff,
            "st_adj": st,
            "off_n": off_n,
            "def_n": def_n,
            "st_n": st_n,
        }
    )


# ---------------------------------------------------------------------------
# 3. Regression to the mean
# ---------------------------------------------------------------------------

def regress_to_mean(value: pd.Series, n: pd.Series, k: float) -> pd.Series:
    """Shrink a league-relative rating toward 0 by weight = n / (n + k)."""
    w = n / (n + k)
    return value * w


# ---------------------------------------------------------------------------
# 4. Points scale
# ---------------------------------------------------------------------------

PLAYS_PER_GAME = 63.0  # empirical: ~62.6 offensive plays per team-game (reference)

# A single fitted `scale` maps net EPA/play directly to points, so no explicit
# plays-per-game multiply is needed in the rating path — the scale absorbs it.


# ---------------------------------------------------------------------------
# Walk-forward as-of ratings + hyperparameter fitting
# ---------------------------------------------------------------------------

def _net_epa_rating(adjusted: pd.DataFrame, k: float, prior: pd.Series | None = None) -> pd.Series:
    """
    Regressed net EPA/play per team (points scale applied later).

    Each unit is shrunk by weight = n/(n+k) toward a prior. With no prior the
    prior is 0 (league average); with a carryover prior it is last season's
    ending rating, so the prior gets weight k/(n+k) and this season n/(n+k).
    """
    off = regress_to_mean(adjusted["off_adj"], adjusted["off_n"], k)
    deff = regress_to_mean(adjusted["def_adj"], adjusted["def_n"], k)
    st = regress_to_mean(adjusted["st_adj"], adjusted["st_n"], k)
    this_season = off - deff + st
    if prior is None:
        return this_season
    # Shrink toward the carryover prior instead of 0, using the offensive play
    # count as the sample-size proxy (units share a game cadence).
    n = adjusted["off_n"]
    prior_weight = k / (n + k)
    return this_season + prior.reindex(this_season.index).fillna(0.0) * prior_weight


def _season_final_rating(team_games: pd.DataFrame, season: int, k: float) -> pd.Series:
    """Full-season opponent-adjusted net-EPA rating, for use as next season's prior."""
    tg = team_games[team_games["season"] == season]
    if tg.empty:
        return pd.Series(dtype=float)
    return _net_epa_rating(opponent_adjust(tg), k)


def build_asof_predictions(
    team_games: pd.DataFrame,
    games: pd.DataFrame,
    k: float,
    carryover: float = 0.0,
    min_prior_games: int = 3,
) -> pd.DataFrame:
    """
    For every game, compute each team's net-EPA rating using ONLY data available
    before that week: prior weeks in the same season (strict walk-forward) plus,
    optionally, a `carryover` fraction of the previous season's ending rating as
    the shrinkage target. Returns one row per game with the rating differential
    and the actual margin.

    `min_prior_games` drops games where either team has too little in-season
    history to rate (unless carryover fully covers them via the prior).
    """
    seasons = sorted(games["season"].unique())
    records = []
    prev_final: pd.Series | None = None
    for season in seasons:
        season_games = games[games["season"] == season]
        tg_season = team_games[team_games["season"] == season]
        prior_target = None if (carryover == 0.0 or prev_final is None) else prev_final * carryover
        played = season_games.dropna(subset=["result"]).sort_values("week")
        for week in sorted(played["week"].unique()):
            prior = tg_season[tg_season["week"] < week]
            if prior.empty and prior_target is None:
                continue
            if prior.empty:
                # Week 1 with carryover: rating is just the (decayed) prior.
                rating = prior_target.copy()
                counts = pd.Series(dtype=int)
            else:
                rating = _net_epa_rating(opponent_adjust(prior), k, prior_target)
                counts = prior.groupby("team").size()
            for _, gm in played[played["week"] == week].iterrows():
                h, a = gm["home_team"], gm["away_team"]
                have_prior = prior_target is not None and h in prior_target.index and a in prior_target.index
                if not have_prior and (counts.get(h, 0) < min_prior_games or counts.get(a, 0) < min_prior_games):
                    continue
                if h not in rating.index or a not in rating.index:
                    continue
                records.append(
                    {
                        "game_id": gm["game_id"],
                        "season": season,
                        "week": week,
                        "home_team": h,
                        "away_team": a,
                        "rating_diff": rating[h] - rating[a],
                        "is_neutral_site": bool(gm["is_neutral_site"]),
                        "actual_margin": gm["result"],
                    }
                )
        prev_final = _season_final_rating(team_games, season, k)
    return pd.DataFrame.from_records(records)


def fit_scale_hfa(pred: pd.DataFrame) -> tuple[float, float, float]:
    """
    OLS: actual_margin ~ scale * rating_diff + hfa * is_home_game.
    Home indicator is 1 except at neutral sites. Returns (scale, hfa, rmse).
    """
    home_ind = (~pred["is_neutral_site"]).astype(float).values
    X = np.column_stack([pred["rating_diff"].values, home_ind])
    y = pred["actual_margin"].values
    coef, *_ = np.linalg.lstsq(X, y, rcond=None)
    scale, hfa = coef
    resid = y - X @ coef
    rmse = float(np.sqrt(np.mean(resid**2)))
    return float(scale), float(hfa), rmse


def fit_hyperparams(
    team_games: pd.DataFrame,
    games: pd.DataFrame,
    k_grid: list[float] | None = None,
    carryover_grid: list[float] | None = None,
) -> dict:
    """
    Fit k (regression constant), the cross-season carryover fraction, the
    EPA->points scale, and HFA by minimizing walk-forward margin RMSE across all
    seasons. Everything is out-of-sample in time: each game is predicted from
    prior-week (and prior-season) data only.
    """
    if k_grid is None:
        k_grid = [100, 200, 300, 400, 600]
    if carryover_grid is None:
        carryover_grid = [0.0, 0.25, 0.4, 0.55, 0.7]
    results = []
    for k in k_grid:
        for c in carryover_grid:
            pred = build_asof_predictions(team_games, games, k, carryover=c)
            scale, hfa, rmse = fit_scale_hfa(pred)
            results.append({"k": k, "carryover": c, "scale": scale, "hfa": hfa, "rmse": rmse, "n": len(pred)})
    best = min(results, key=lambda r: r["rmse"])
    return {"best": best, "grid": results}


# ---------------------------------------------------------------------------
# As-of ratings table (per season / week / team, in points)
# ---------------------------------------------------------------------------

def build_asof_ratings_table(
    team_games: pd.DataFrame,
    games: pd.DataFrame,
    k: float,
    carryover: float,
    scale: float,
) -> pd.DataFrame:
    """
    Per (season, week, team) rating as-of the START of that week — uses only
    prior-week and prior-season data. Points are the fitted-scale power rating:
    projected margin = net_pts[home] - net_pts[away] + hfa.

    Emits net/off/def/st in points (positive = good, including defense) plus the
    in-season game count so the frontend can show how settled a rating is.
    """
    seasons = sorted(games["season"].unique())
    records = []
    prev_final: pd.Series | None = None
    for season in seasons:
        tg_season = team_games[team_games["season"] == season]
        prior_target = None if (carryover == 0.0 or prev_final is None) else prev_final * carryover
        weeks = sorted(games[games["season"] == season]["week"].unique())
        for week in weeks:
            prior = tg_season[tg_season["week"] < week]
            if prior.empty and prior_target is None:
                continue
            if prior.empty:
                # Week 1 with carryover: net rating is the decayed prior; no
                # in-season components yet.
                net = prior_target.copy()
                off = deff = st = None
                counts = pd.Series(dtype=int)
            else:
                adj = opponent_adjust(prior)
                counts = prior.groupby("team").size()
                # Components are regressed this-season values (display/transparency);
                # the carryover prior is applied once, to the net rating that feeds
                # the margin.
                off = regress_to_mean(adj["off_adj"], adj["off_n"], k)
                deff = regress_to_mean(adj["def_adj"], adj["def_n"], k)
                st = regress_to_mean(adj["st_adj"], adj["st_n"], k)
                net = _net_epa_rating(adj, k, prior_target)
            for team in net.index:
                records.append(
                    {
                        "season": int(season),
                        "week": int(week),
                        "team": team,
                        "net_pts": float(net[team] * scale),
                        "off_pts": float(off[team] * scale) if off is not None and team in off.index else 0.0,
                        "def_pts": float(-deff[team] * scale) if deff is not None and team in deff.index else 0.0,
                        "st_pts": float(st[team] * scale) if st is not None and team in st.index else 0.0,
                        "games_played": int(counts.get(team, 0)),
                    }
                )
        prev_final = _season_final_rating(team_games, season, k)
    return pd.DataFrame.from_records(records)


def build(k: float, carryover: float, out_name: str = "ratings.parquet") -> None:
    import json

    pbp = pd.read_parquet(CACHE_DIR / "pbp.parquet")
    games = pd.read_parquet(CACHE_DIR / "games.parquet")
    tg = game_team_epa(pbp)

    pred = build_asof_predictions(tg, games, k, carryover=carryover)
    scale, hfa, rmse = fit_scale_hfa(pred)

    table = build_asof_ratings_table(tg, games, k, carryover, scale)
    table.to_parquet(CACHE_DIR / out_name, index=False)

    params = {
        "k": k,
        "carryover": carryover,
        "scale": round(scale, 4),
        "hfa": round(hfa, 4),
        "sigma": 13.5,
        "plays_per_game": PLAYS_PER_GAME,
        "walkforward_rmse": round(rmse, 4),
        "n_games": int(len(pred)),
        "seasons": [int(games["season"].min()), int(games["season"].max())],
        "note": "Fit on all seasons via walk-forward RMSE. Locked BEFORE the Phase 4 backtest.",
    }
    with open(Path(__file__).parent / "params.json", "w") as f:
        json.dump(params, f, indent=2)

    print(f"Wrote {len(table)} rating rows -> cache/{out_name}")
    print(f"Params: k={k} carryover={carryover} scale={scale:.3f} hfa={hfa:.3f} rmse={rmse:.4f} n={len(pred)}")
    latest = table[(table["season"] == table["season"].max())]
    latest = latest[latest["week"] == latest["week"].max()].sort_values("net_pts", ascending=False)
    print(f"\nLatest snapshot ({int(latest['season'].iloc[0])} wk{int(latest['week'].iloc[0])}), net points:")
    print(latest[["team", "net_pts", "games_played"]].head(10).to_string(index=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build and cache the as-of ratings table.")
    parser.add_argument("--k", type=float, default=600.0)
    parser.add_argument("--carryover", type=float, default=0.65)
    args = parser.parse_args()
    build(args.k, args.carryover)
