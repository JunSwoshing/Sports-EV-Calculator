"""
Leakage assertion + aggregation sanity for the ratings pipeline.

The leakage test is the load-bearing one the build spec demands: it rebuilds a
week-W prediction after deleting every play from week W onward and asserts the
prediction is byte-for-byte unchanged. If any future data leaked into the as-of
ratings, the two builds would differ.

Run: `pytest test_ratings.py` (needs data/cache/{pbp,games}.parquet).
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from ratings import build_asof_predictions, game_team_epa, opponent_adjust

CACHE = Path(__file__).parent / "cache"
K = 600.0
CARRYOVER = 0.65


@pytest.fixture(scope="module")
def data():
    if not (CACHE / "pbp.parquet").exists():
        pytest.skip("data/cache/pbp.parquet not present; run fetch.py first")
    # Two seasons is enough to exercise carryover + within-season walk-forward.
    pbp = pd.read_parquet(CACHE / "pbp.parquet")
    games = pd.read_parquet(CACHE / "games.parquet")
    seasons = [2022, 2023]
    pbp = pbp[pbp["season"].isin(seasons)]
    games = games[games["season"].isin(seasons)]
    return pbp, games


def test_no_leakage(data):
    """Deleting week>=W data must not change week-W predictions."""
    pbp, games = data
    tg = game_team_epa(pbp)

    target_season, target_week = 2023, 10
    full = build_asof_predictions(tg, games, K, carryover=CARRYOVER)
    full_wk = (
        full[(full["season"] == target_season) & (full["week"] == target_week)]
        .set_index("game_id")["rating_diff"]
        .sort_index()
    )
    assert len(full_wk) > 0, "no target-week games to test"

    # Remove everything from the target week onward (this and all later weeks/seasons).
    def before_target(df):
        return df[~((df["season"] > target_season) | ((df["season"] == target_season) & (df["week"] >= target_week)))]

    tg_trunc = before_target(tg)
    games_trunc = before_target(games)
    # Re-add ONLY the target-week game rows to games so they can be predicted,
    # but with no play-by-play (so they cannot inform ratings).
    target_games = games[(games["season"] == target_season) & (games["week"] == target_week)]
    games_for_build = pd.concat([games_trunc, target_games], ignore_index=True).drop_duplicates("game_id")

    trunc = build_asof_predictions(tg_trunc, games_for_build, K, carryover=CARRYOVER)
    trunc_wk = (
        trunc[(trunc["season"] == target_season) & (trunc["week"] == target_week)]
        .set_index("game_id")["rating_diff"]
        .sort_index()
    )

    common = full_wk.index.intersection(trunc_wk.index)
    assert len(common) == len(full_wk), "truncated build lost target-week games"
    np.testing.assert_allclose(
        full_wk.loc[common].values,
        trunc_wk.loc[common].values,
        atol=1e-9,
        err_msg="LEAKAGE: week-W predictions changed when future data was removed",
    )


def test_asof_prediction_ignores_future_blowout(data):
    """
    Injecting an absurd future game (huge EPA) for a team must not move that
    team's earlier-week rating. A second, independent guard against lookahead.
    """
    pbp, games = data
    tg = game_team_epa(pbp)
    base = build_asof_predictions(tg, games, K, carryover=CARRYOVER)
    base_wk = base[(base["season"] == 2023) & (base["week"] == 8)].set_index("game_id")["rating_diff"]

    # Fabricate a week-15 game row for a team with an extreme rating and append it.
    poisoned = tg.copy()
    row = poisoned.iloc[0].copy()
    row["season"], row["week"] = 2023, 15
    row["off_epa"], row["def_epa"], row["st_epa"] = 5.0, -5.0, 5.0
    poisoned = pd.concat([poisoned, pd.DataFrame([row])], ignore_index=True)

    after = build_asof_predictions(poisoned, games, K, carryover=CARRYOVER)
    after_wk = after[(after["season"] == 2023) & (after["week"] == 8)].set_index("game_id")["rating_diff"]

    common = base_wk.index.intersection(after_wk.index)
    np.testing.assert_allclose(base_wk.loc[common].values, after_wk.loc[common].values, atol=1e-9)


def test_offensive_epa_aggregation(data):
    """game_team_epa's offensive EPA equals the raw mean of the team's run/pass EPA."""
    pbp, games = data
    tg = game_team_epa(pbp)
    gid = tg["game_id"].iloc[0]
    team = tg[tg["game_id"] == gid]["team"].iloc[0]

    raw = pbp[
        (pbp["game_id"] == gid)
        & (pbp["posteam"] == team)
        & (pbp["special"] == 0)
        & (pbp["play_type"].isin(["run", "pass"]))
        & (pbp["epa"].notna())
    ]["epa"]
    expected = raw.mean()
    got = tg[(tg["game_id"] == gid) & (tg["team"] == team)]["off_epa"].iloc[0]
    assert abs(got - expected) < 1e-6


def test_opponent_adjustment_is_zero_sum_ish(data):
    """Opponent-adjusted offensive ratings are league-relative (mean ~ 0)."""
    pbp, games = data
    tg = game_team_epa(pbp[pbp["season"] == 2023])
    adj = opponent_adjust(tg)
    # Play-weighted mean of off_adj should be close to zero (league-relative).
    wmean = np.average(adj["off_adj"], weights=adj["off_n"])
    assert abs(wmean) < 0.02
