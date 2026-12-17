import pandas as pd
import pytest

from idxquant.pnl import STAKE, summary


def pick(ticker, kind, outcome, ret, picked_on="2026-11-02", exit_on="2026-11-06"):
    return {
        "picked_on": picked_on,
        "ticker": ticker,
        "kind": kind,
        "entry": 1000,
        "target": 1100,
        "stop": 950,
        "outcome": outcome,
        "latest_close": 1000.0,
        "return": ret,
        "exit_on": exit_on,
    }


RECORD = [
    pick("AAAA", "long", "Open", 0.10),
    pick("BBBB", "long", "Target hit", 0.20),
    pick("CCCC", "short", "Stop hit", -0.05),
    pick("DDDD", "short", "Time limit", 0.01),
]
INDEX = pd.Series([100.0, 105.0], index=pd.to_datetime(["2026-11-02", "2026-11-06"]))


def group(result, kind):
    return next(g for g in result["groups"] if g["kind"] == kind)


def test_every_pick_counts_in_all_and_in_its_own_kind():
    result = summary(RECORD, INDEX)
    assert [g["kind"] for g in result["groups"]] == ["all", "long", "short"]
    assert group(result, "all")["picks"] == 4
    assert group(result, "long")["picks"] == 2
    assert group(result, "short")["picks"] == 2


def test_open_and_closed_picks_are_averaged_apart():
    short = group(summary(RECORD, INDEX), "short")
    assert short["open"] == 0
    assert short["closed"] == 2
    assert short["closed_avg"] == pytest.approx(-0.02)
    assert short["open_avg"] is None
    assert short["avg"] == pytest.approx(-0.02)


def test_outcomes_and_winners_are_counted():
    everything = group(summary(RECORD, INDEX), "all")
    assert (everything["targets"], everything["stops"], everything["timeouts"]) == (1, 1, 1)
    assert everything["winners"] == 3


def test_rupiah_assumes_the_same_stake_in_every_pick():
    everything = group(summary(RECORD, INDEX), "all")
    assert everything["rupiah"] == pytest.approx((0.10 + 0.20 - 0.05 + 0.01) * STAKE)
    assert everything["staked"] == 4 * STAKE


def test_the_ihsg_is_measured_over_each_picks_own_days():
    record = [pick("AAAA", "long", "Open", 0.10), pick("BBBB", "long", "Open", 0.10, picked_on="2026-11-06")]
    result = summary(record, INDEX)
    assert [row["index_return"] for row in result["open"]] == pytest.approx([0.05, 0.0])
    assert group(result, "long")["index_avg"] == pytest.approx(0.025)


def test_picks_without_a_later_price_are_counted_but_not_averaged():
    record = [pick("AAAA", "long", "Open", 0.10), pick("NEW", "long", "Open", None, exit_on=None)]
    longs = group(summary(record, INDEX), "long")
    assert longs["picks"] == 2
    assert longs["avg"] == pytest.approx(0.10)
    assert longs["staked"] == STAKE


def test_open_picks_list_best_first_and_closed_newest_first():
    record = RECORD + [pick("EEEE", "short", "Stop hit", -0.07, picked_on="2026-11-05")]
    result = summary(record, INDEX)
    assert [row["ticker"] for row in result["open"]] == ["AAAA"]
    assert [row["ticker"] for row in result["closed"]][0] == "EEEE"


def test_no_index_leaves_the_comparison_blank():
    result = summary(RECORD, None)
    assert group(result, "all")["index_avg"] is None


def test_no_picks_gives_no_groups():
    assert summary([], INDEX) == {"groups": [], "open": [], "closed": [], "stake": STAKE}
