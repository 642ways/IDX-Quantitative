from dataclasses import replace

import pytest

from idxquant.config import CONFIG
from idxquant.dcf import fair_value, implied_growth, present_value


def year(as_of, cash, **extra):
    return {"as_of": as_of, "free_cash_flow": cash, "net_income": 100.0, "net_income_all": 100.0, "interest_paid_financing": None} | extra


def report(*cash, **extra):
    years = [year(f"{2026 - len(cash) + i}-12-31", value) for i, value in enumerate(cash)]
    return {"currency": "IDR", "shares": 10.0, "dividends_ttm": 5.0, "history": years} | extra


def figures(**extra):
    """No growth: everything earned is paid out."""
    return {"roe": 0.10, "payout_ratio": 1.0, "stale": False} | extra


# Nothing grows, so the value is simply cash / rate
FLAT = replace(CONFIG, dcf_discount=0.10, dcf_terminal_growth=0.0)


def test_cash_that_never_grows_is_worth_cash_over_the_rate():
    value, _ = present_value(10.0, growth=0.0, discount=0.10, terminal=0.0)
    assert value == pytest.approx(100.0)


def test_steady_growth_matches_the_gordon_formula():
    value, _ = present_value(10.0, growth=0.04, discount=0.13, terminal=0.04)
    assert value == pytest.approx(10.0 * 1.04 / (0.13 - 0.04))


def test_faster_growth_is_worth_more_and_fades_to_the_long_run_rate():
    fast, _ = present_value(10.0, growth=0.08, discount=0.13, terminal=0.04)
    forever = 10.0 * 1.08 / (0.13 - 0.08)
    assert 10.0 * 1.04 / (0.13 - 0.04) < fast < forever


def test_share_of_the_value_that_comes_after_year_ten():
    value, later = present_value(10.0, growth=0.0, discount=0.10, terminal=0.0)
    assert later == pytest.approx(1 / 1.10**10)


def test_the_middle_year_is_used_so_one_boom_year_doesnt_set_the_value():
    result = fair_value(report(100.0, 5000.0, 100.0, 100.0), figures(), 80.0, None, "Coal", FLAT)
    assert result["cash"] == pytest.approx(10.0)
    assert result["base"] == pytest.approx(100.0)
    assert result["upside"] == pytest.approx(0.25)


def test_only_the_shareholders_part_of_the_cash_counts():
    years = [year(f"{y}-12-31", 100.0, net_income=80.0, net_income_all=100.0) for y in (2023, 2024, 2025)]
    result = fair_value(report() | {"history": years}, figures(), 80.0, None, "Industrial", FLAT)
    assert result["cash"] == pytest.approx(8.0)


def test_interest_booked_under_financing_is_taken_off():
    years = [year(f"{y}-12-31", 100.0, interest_paid_financing=-20.0) for y in (2023, 2024, 2025)]
    result = fair_value(report() | {"history": years}, figures(), 80.0, None, "Industrial", FLAT)
    assert result["cash"] == pytest.approx(8.0)


def test_interest_is_taken_off_when_yahoo_doesnt_say_where_it_was_paid():
    value = lambda **extra: fair_value(
        report() | {"history": [year(f"{y}-12-31", 100.0, interest_expense=30.0, **extra) for y in (2023, 2024, 2025)]},
        figures(), 80.0, None, "Energy", FLAT,
    )["cash"]
    assert value() == pytest.approx(7.0)
    # Interest booked under operations is already out of free cash flow, so it isn't taken off twice
    assert value(interest_paid_operating=-30.0) == pytest.approx(10.0)


def test_dollar_reporters_are_converted_to_rupiah():
    funda = report(100.0, 100.0, 100.0, currency="USD")
    assert fair_value(funda, figures(), 80.0, 16000.0, "Coal", FLAT)["cash"] == pytest.approx(160000.0)
    assert "USD/IDR" in fair_value(funda, figures(), 80.0, None, "Coal", FLAT)["reason"]


def test_banks_are_valued_on_dividends_not_cash_flow():
    result = fair_value(report(-900.0, -900.0, -900.0), figures(), 40.0, None, "Banks", FLAT)
    assert result["method"] == "dividends"
    assert result["base"] == pytest.approx(50.0)


def test_growth_is_what_the_company_keeps_and_earns_on_it_up_to_a_cap():
    funda = report(100.0, 100.0, 100.0)
    growth = lambda **extra: fair_value(funda, figures(**extra), 80.0, None, "Retail", CONFIG)["growth"]
    assert growth(roe=0.10, payout_ratio=0.5) == pytest.approx(0.05)
    assert growth(roe=0.60, payout_ratio=0.1) == CONFIG.dcf_growth_cap
    assert growth(roe=0.10, payout_ratio=1.5) == 0.0
    assert growth(roe=-0.10, payout_ratio=None) == 0.0


def test_low_and_high_surround_the_base():
    result = fair_value(report(100.0, 100.0, 100.0), figures(), 80.0, None, "Retail", CONFIG)
    assert result["low"] < result["base"] < result["high"]


@pytest.mark.parametrize(
    "funda, extra, sector, word",
    [
        (None, {}, "Coal", "financial data"),
        (report(100.0, 100.0), {}, "Coal", "3 years"),
        (report(-5.0, -5.0, 100.0), {}, "Coal", "negative"),
        (report(100.0, 100.0, 100.0), {"stale": True}, "Coal", "out of date"),
        (report(100.0, 100.0, 100.0, dividends_ttm=0.0), {}, "Banks", "dividend"),
        (report(100.0, 100.0, 100.0, shares=None), {}, "Coal", "share count"),
    ],
)
def test_a_missing_value_says_why(funda, extra, sector, word):
    result = fair_value(funda, figures(**extra), 80.0, None, sector, CONFIG)
    assert result["base"] is None
    assert word in result["reason"]


def test_implied_growth_is_the_growth_that_makes_the_value_equal_the_price():
    growth = implied_growth(10.0, 150.0)
    value, _ = present_value(10.0, growth, CONFIG.dcf_discount, CONFIG.dcf_terminal_growth)
    assert value == pytest.approx(150.0, rel=1e-4)


def test_a_price_no_growth_can_explain_has_no_implied_growth():
    assert implied_growth(10.0, 1e6) is None
    assert implied_growth(10.0, 0.01) is None


def test_fair_value_carries_the_growth_todays_price_needs():
    result = fair_value(report(100.0, 100.0, 100.0), figures(), 80.0, None, "Industrial")
    assert result["implied_growth"] == pytest.approx(implied_growth(10.0, 80.0))


@pytest.mark.parametrize(("close", "position"), [(1.0, "below"), (None, "inside"), (1e6, "above")])
def test_position_says_where_the_price_sits_against_the_range(close, position):
    base = fair_value(report(100.0, 100.0, 100.0), figures(), 80.0, None, "Industrial")["base"]
    result = fair_value(report(100.0, 100.0, 100.0), figures(), close or base, None, "Industrial")
    assert result["position"] == position


@pytest.mark.parametrize(
    ("eps", "sector", "doubts"),
    [
        (10.0, "Industrial", []),
        (-5.0, "Industrial", ["loss"]),
        (2.0, "Industrial", ["mismatch"]),
        (30.0, "Industrial", ["mismatch"]),
        (10.0, "Coal", ["runs_out"]),
        (None, "Industrial", []),
        (30.0, "Banks", []),  # Banks are valued on dividends, so cash flow against profit says nothing
    ],
)
def test_doubts_list_why_a_value_is_weak(eps, sector, doubts):
    result = fair_value(report(100.0, 100.0, 100.0), figures(eps_idr=eps), 80.0, None, sector)
    assert result["doubts"] == doubts
