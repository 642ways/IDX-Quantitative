from idxquant.checklist import build
from idxquant.config import CONFIG


def play(kind="long"):
    return {"kind": kind, "entry_low": 5400, "entry_high": 5525}


def page(**overrides):
    base = {
        "ticker": "ASII",
        "sector": "Industrial",
        "plays": [play()],
        "valuation": {"as_of": "2025-12-31", "stale": False},
        "dcf": {"base": 6260.0, "low": 5062.0, "high": 7872.0, "position": "inside", "doubts": [], "reason": None},
        "events": {"earnings": {"next": "2027-02-25", "days": 56, "estimated": False}, "soon": None},
        "news": {"tone": 0.0, "count": 8},
        "insights": {"long_odds": {"prob": 0.48, "base_rate": 0.37, "check": {"edge": True}}},
        "diffusion": {"role": "leader", "status": None},
    }
    return base | overrides


def day(**overrides):
    base = {
        "backtest": {
            "short": {"trades": 3525, "avg_return": -0.0049, "any_day": {"trades": 9000, "avg_return": -0.0044}},
            "pair": {"trades": 68, "avg_return": 0.0163},
        },
        "regime": {"label": "Calm", "stress_prob": 0.1},
        "concentration": {
            "tickers": ["ASII", "UNTR", "ADRO", "ITMG"],
            "unmeasured": [],
            "close_pairs": [],
            "sectors": [{"sector": "Coal", "count": 2, "tickers": ["ADRO", "ITMG"]}, {"sector": "Industrial", "count": 2, "tickers": ["ASII", "UNTR"]}],
        },
    }
    return base | overrides


def item(key, stock=None, snapshot=None):
    return next((row for row in build(stock or page(), snapshot or day()) if row["key"] == key), None)


def test_every_item_has_a_label_a_status_and_words():
    rows = build(page(), day())
    assert rows and all(row["label"] and row["text"] and row["status"] in ("good", "careful", "neutral") for row in rows)


def test_setup_gives_the_buy_zone():
    assert item("setup")["status"] == "good" and "5,400 to 5,525" in item("setup")["text"]


def test_no_setup_today_is_a_caution():
    assert item("setup", page(plays=[]))["status"] == "careful"


def test_a_rule_that_lost_money_in_testing_is_a_caution_against_any_day():
    row = item("rule", page(plays=[play("short")]))
    assert row["status"] == "careful"
    assert "-0.5%" in row["text"] and "3,525" in row["text"] and "-0.4%" in row["text"]


def test_a_rule_that_made_money_in_testing_is_good():
    row = item("rule", page(plays=[play("pair")]))
    assert row["status"] == "good" and "+1.6%" in row["text"]


def test_the_long_term_rule_is_untested_so_neither_good_nor_bad():
    assert item("rule")["status"] == "neutral"


def test_price_under_the_dcf_range_is_good_and_over_it_a_caution():
    dcf = page()["dcf"]
    assert item("value", page(dcf=dcf | {"position": "below"}))["status"] == "good"
    assert item("value", page(dcf=dcf | {"position": "inside"}))["status"] == "neutral"
    assert item("value", page(dcf=dcf | {"position": "above"}))["status"] == "careful"


def test_a_weak_dcf_never_counts_as_good():
    weak = page()["dcf"] | {"position": "below", "doubts": ["runs_out"]}
    assert item("value", page(dcf=weak))["status"] == "neutral"


def test_no_dcf_value_gives_the_reason():
    none = {"base": None, "reason": "Its free cash flow is negative in a normal year.", "doubts": []}
    row = item("value", page(dcf=none))
    assert row["status"] == "neutral" and "negative" in row["text"]


def test_a_report_coming_soon_is_a_caution():
    soon = {"earnings": {"next": "2027-01-05", "days": 5, "estimated": False}, "soon": "Earnings report in 5 days"}
    assert item("report", page(events=soon)) | {"label": ""} == {"key": "report", "label": "", "status": "careful", "text": "Earnings report in 5 days."}
    assert item("report")["status"] == "good"
    assert item("report", page(events=None))["status"] == "neutral"


def test_news_follows_its_tone():
    assert item("news", page(news={"tone": -CONFIG.news_lean, "count": 3}))["status"] == "careful"
    assert item("news", page(news={"tone": CONFIG.news_lean, "count": 3}))["status"] == "good"
    assert item("news")["status"] == "neutral"
    assert item("news", page(news=None))["status"] == "neutral"


def test_moving_with_another_pick_is_a_caution_that_names_it():
    close = day()["concentration"] | {"close_pairs": [{"a": "UNTR", "b": "ASII", "corr": 0.7}]}
    row = item("overlap", snapshot=day(concentration=close))
    assert row["status"] == "careful" and "UNTR" in row["text"]


def test_a_crowded_sector_is_a_caution():
    crowded = day()["concentration"] | {"sectors": [{"sector": "Industrial", "count": 3, "tickers": ["ASII", "UNTR", "X"]}]}
    assert item("overlap", snapshot=day(concentration=crowded))["status"] == "careful"


def test_overlap_is_left_out_for_a_stock_that_isnt_a_pick():
    assert item("overlap", page(ticker="BBCA")) is None
    assert item("overlap")["status"] == "good"


def test_a_stressed_market_is_a_caution():
    assert item("market", snapshot=day(regime={"label": "Stressed", "stress_prob": 0.9}))["status"] == "careful"
    assert item("market")["status"] == "good"


def test_ml_odds_only_count_for_a_long_term_play_with_a_tested_edge():
    odds = page()["insights"]["long_odds"]
    assert item("odds")["status"] == "good"
    assert item("odds", page(insights={"long_odds": odds | {"prob": 0.2}}))["status"] == "careful"
    assert item("odds", page(insights={"long_odds": odds | {"check": {"edge": False}}})) is None
    assert item("odds", page(plays=[play("short")])) is None


def test_missing_a_fall_is_a_caution_and_otherwise_isnt_listed():
    assert item("leaders") is None
    assert item("leaders", page(diffusion={"status": "missed a fall"}))["status"] == "careful"


def test_old_financials_are_a_caution():
    assert item("report_age") is None
    assert item("report_age", page(valuation={"as_of": "2024-12-31", "stale": True}))["status"] == "careful"


def test_an_old_or_bare_snapshot_still_gives_a_checklist():
    assert build({"ticker": "AAAA"}, {})
    older = {"base": 10.0, "low": 8.0, "high": 12.0, "reason": None}  # Saved before positions existed
    assert item("value", page(dcf=older))["status"] == "neutral"
