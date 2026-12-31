from datetime import datetime, timedelta
import threading

from fastapi.testclient import TestClient
import pandas as pd
import pytest

from idxquant.api import create_app
from idxquant.config import CONFIG
from idxquant.factors import MIN_SECTOR_SIZE
from idxquant.pipeline import WIB
from idxquant.plays import SHORT_TREND_DAYS
from idxquant.store import PRICE_COLUMNS, Store


def snapshot(**overrides):
    now = datetime.now(WIB)
    base = {
        "run_date": "2026-10-30",
        "data_date": "2026-10-30",
        "ran_at": now.isoformat(),
        "picks": [],
        "stocks": {"BBCA": {"ticker": "BBCA", "plays": []}},
        "backtest": {"short": {"trades": 4}},
        "skipped": [],
        "warnings": [],
    }
    return base | overrides


@pytest.fixture
def store(tmp_path):
    return Store(tmp_path / "db.sqlite")


def client_for(store, runner=lambda s: snapshot()):
    return TestClient(create_app(store, runner, auto_refresh=False))


def test_today_without_snapshot_says_so(store):
    response = client_for(store).get("/api/today").json()
    assert response["picks"] == []
    assert response["data_date"] is None


def test_today_includes_the_market_regime(store):
    store.save_snapshot("2026-10-30", snapshot(regime={"label": "Stressed"}))
    assert client_for(store).get("/api/today").json()["regime"]["label"] == "Stressed"


def test_today_includes_the_market_type(store):
    store.save_snapshot("2026-10-30", snapshot(market_type={"label": "Panic"}))
    assert client_for(store).get("/api/today").json()["market_type"]["label"] == "Panic"


def test_results_include_the_market_type(store):
    store.save_snapshot("2026-10-30", snapshot(market_type={"label": "Panic"}))
    assert client_for(store).get("/api/results").json()["market_type"]["label"] == "Panic"


def test_today_returns_latest_snapshot(store):
    store.save_snapshot("2026-10-30", snapshot())
    assert client_for(store).get("/api/today").json()["data_date"] == "2026-10-30"


def test_stock_returns_its_page(store):
    store.save_snapshot("2026-10-30", snapshot())
    assert client_for(store).get("/api/stock/BBCA").json()["ticker"] == "BBCA"


def test_unknown_ticker_404(store):
    store.save_snapshot("2026-10-30", snapshot())
    assert client_for(store).get("/api/stock/NOPE").status_code == 404


def test_results_has_backtest_and_track_record(store):
    store.save_snapshot("2026-10-30", snapshot())
    body = client_for(store).get("/api/results").json()
    assert body["backtest"]["short"]["trades"] == 4
    assert body["track_record"] == []


def test_results_include_profit_and_loss_against_the_ihsg(store):
    pick = {"ticker": "AAAA", "kind": "long", "entry_high": 1000, "target": 1300, "stop": 750, "rank": 1}
    store.save_snapshot("2026-10-29", snapshot(run_date="2026-10-29", data_date="2026-10-29", picks=[pick]))
    days = pd.to_datetime(["2026-10-29", "2026-10-30"])
    store.save_prices("AAAA", pd.DataFrame({column: [1000.0, 1100.0] for column in PRICE_COLUMNS}, index=days))
    store.save_prices("^JKSE", pd.DataFrame({column: [100.0, 102.0] for column in PRICE_COLUMNS}, index=days))
    everything = client_for(store).get("/api/results").json()["pnl"]["groups"][0]
    assert everything["picks"] == 1
    assert everything["avg"] == pytest.approx((1100 * 0.9975) / (1000 * 1.0015) - 1)
    assert everything["index_avg"] == pytest.approx(0.02)


def test_results_include_the_market_regime(store):
    store.save_snapshot("2026-10-30", snapshot(regime={"label": "Calm"}))
    assert client_for(store).get("/api/results").json()["regime"]["label"] == "Calm"


def test_second_refresh_ignored_while_running(store):
    release, calls = threading.Event(), []

    def slow(_):
        calls.append(1)
        release.wait(5)
        return snapshot()

    client = client_for(store, slow)
    assert client.post("/api/refresh").json()["started"] is True
    assert client.post("/api/refresh").json()["started"] is False
    release.set()
    assert len(calls) == 1


def wait_for_refresh(client):
    for _ in range(200):
        status = client.get("/api/refresh/status").json()
        if not status["running"]:
            return status
        threading.Event().wait(0.01)
    raise AssertionError("refresh never finished")


def test_failed_refresh_keeps_last_data_and_warns(store):
    store.save_snapshot("2026-10-30", snapshot())

    def broken(_):
        raise RuntimeError("boom")

    client = client_for(store, broken)
    client.post("/api/refresh")
    assert wait_for_refresh(client)["running"] is False
    body = client.get("/api/today").json()
    assert body["data_date"] == "2026-10-30"
    assert body["warnings"]


def test_warning_from_failed_run_is_shown_until_next_success(store):
    store.save_snapshot("2026-10-30", snapshot())
    client = client_for(store, lambda s: snapshot(warnings=["Refresh failed"]))
    client.post("/api/refresh")
    wait_for_refresh(client)
    assert client.get("/api/today").json()["warnings"] == ["Refresh failed"]


def test_methods_shows_the_live_settings(store):
    body = client_for(store).get("/api/methods").json()
    assert body["long_stop"] == CONFIG.long_stop
    assert body["mc_paths"] == CONFIG.mc_paths
    assert body["short_trend_days"] == SHORT_TREND_DAYS
    assert body["min_sector_size"] == MIN_SECTOR_SIZE


def test_methods_script_is_served(store):
    assert client_for(store).get("/static/methods.js").status_code == 200


def test_health_check(store):
    assert client_for(store).get("/health").json() == {"status": "ok"}


def test_server_limits_how_often_refresh_can_run(store):
    calls = []
    app = create_app(store, lambda s: calls.append(1) or snapshot(), auto_refresh=False, limit_refresh=True)
    client = TestClient(app)
    assert client.post("/api/refresh").json()["started"] is True
    wait_for_refresh(client)
    assert client.post("/api/refresh").json()["started"] is False
    assert calls == [1]


def test_local_refresh_is_not_limited(store):
    client = client_for(store)
    assert client.post("/api/refresh").json()["started"] is True
    wait_for_refresh(client)
    assert client.post("/api/refresh").json()["started"] is True


def test_scheduler_refreshes_when_data_is_due(store):
    calls = []
    done = threading.Event()

    def runner(_):
        calls.append(1)
        done.set()
        return snapshot()

    app = create_app(store, runner, auto_refresh=False, scheduled=True, schedule_seconds=0.01)
    assert done.wait(5)
    threading.Event().wait(0.1)
    app.state.stop_schedule.set()
    assert len(calls) == 1


def test_scheduler_leaves_fresh_data_alone(store):
    today = datetime.now(WIB).date().isoformat()
    store.save_snapshot(today, snapshot(data_date=today))
    calls = []
    app = create_app(
        store, lambda s: calls.append(1) or snapshot(), auto_refresh=False, scheduled=True, schedule_seconds=0.01
    )
    threading.Event().wait(0.2)
    app.state.stop_schedule.set()
    assert calls == []


def test_page_is_served(store):
    response = client_for(store).get("/")
    assert response.status_code == 200
    assert "Model output, not personal advice" in response.text


def test_auto_refresh_runs_when_data_is_old(store):
    old = (datetime.now(WIB) - timedelta(days=9)).isoformat()
    store.save_snapshot("2026-10-20", snapshot(ran_at=old))
    calls = []
    app = create_app(store, lambda s: calls.append(1) or snapshot(), auto_refresh=True)
    client = TestClient(app)
    client.get("/api/today")
    wait_for_refresh(client)
    assert calls == [1]


def test_results_include_the_model_checks(store):
    store.save_snapshot("2026-10-30", snapshot(models={"long": {"auc": 0.56}}))
    assert client_for(store).get("/api/results").json()["models"]["long"]["auc"] == 0.56


def test_today_includes_the_concentration_check(store):
    store.save_snapshot("2026-10-30", snapshot(concentration={"effective_bets": 2.5}))
    assert client_for(store).get("/api/today").json()["concentration"]["effective_bets"] == 2.5


def test_today_includes_the_sector_rotation(store):
    store.save_snapshot("2026-10-30", snapshot(rotation={"weeks": ["2026-10-30"]}))
    assert client_for(store).get("/api/today").json()["rotation"]["weeks"] == ["2026-10-30"]


def test_stock_page_carries_its_price_history(store):
    days = pd.bdate_range(end="2026-10-30", periods=300)
    store.save_prices("BBCA", pd.DataFrame({column: 1000.0 for column in PRICE_COLUMNS}, index=days))
    store.save_snapshot("2026-10-30", snapshot())
    page = client_for(store).get("/api/stock/BBCA").json()
    assert page["history"]["dates"][-1] == "2026-10-30"
    assert "history" not in client_for(store).get("/api/today").json()["stocks"]["BBCA"]


def test_today_includes_information_diffusion(store):
    store.save_snapshot("2026-10-30", snapshot(diffusion={"candidates": []}))
    assert client_for(store).get("/api/today").json()["diffusion"] == {"candidates": []}


def full_page():
    return {
        "ticker": "BBCA",
        "name": "Bank Central Asia",
        "sector": "Banks",
        "close": 8000.0,
        "valuation": {"pe": 20.0, "pbv": 4.0, "dividend_yield": 0.03, "roe": 0.2, "ps": 9.0, "graham_value": 5000.0},
        "scores": {"composite": 70.0, "value": 40.0},
        "insights": {"long_odds": {"prob": 0.5, "drivers": [{"feature": "ret_1m"}]}, "similar": {"examples": [1, 2]}},
        "events": {"earnings": {"next": "2027-01-26", "days": 79, "estimated": False, "last": "2026-10-27"}, "dividend": {"last": {}}},
        "news": {"tone": 0.4, "count": 12, "items": [{"title": "x"}] * 8},
        "plays": [{"kind": "long", "entry_low": 7900, "entry_high": 8000, "monte_carlo": {"chart": {"paths": [1] * 60}}}],
        "pairs": [{"with": "BBRI"}],
        "years": [{"year": "2025"}],
        "diffusion": {"role": "leader", "path": {"weeks": [1] * 13}},
    }


def test_today_carries_short_stock_summaries_and_the_stock_page_the_full_one(store):
    store.save_snapshot("2026-10-30", snapshot(stocks={"BBCA": full_page()}))
    summary = client_for(store).get("/api/today").json()["stocks"]["BBCA"]
    assert summary == {
        "ticker": "BBCA",
        "name": "Bank Central Asia",
        "sector": "Banks",
        "close": 8000.0,
        "valuation": {"pe": 20.0, "pbv": 4.0, "dividend_yield": 0.03, "roe": 0.2},
        "scores": {"composite": 70.0},
        "insights": {"long_odds": {"prob": 0.5}},
        "events": {"earnings": {"next": "2027-01-26", "days": 79, "estimated": False}},
        "news": {"tone": 0.4, "count": 12},
        "plays": [{"kind": "long"}],
        "dcf": None,
    }
    assert client_for(store).get("/api/stock/BBCA").json()["news"]["items"]


def test_a_stock_missing_parts_still_gets_a_summary(store):
    store.save_snapshot("2026-10-30", snapshot())
    summary = client_for(store).get("/api/today").json()["stocks"]["BBCA"]
    assert summary["plays"] == [] and summary["news"] is None and summary["insights"] is None


def test_summary_carries_the_dcf_for_the_screener_and_the_picks(store):
    dcf = {"base": 9000.0, "low": 7000.0, "high": 11000.0, "upside": 0.125, "position": "inside", "doubts": ["loss"], "cash": 500.0}
    store.save_snapshot("2026-10-30", snapshot(stocks={"BBCA": full_page() | {"dcf": dcf}}))
    summary = client_for(store).get("/api/today").json()["stocks"]["BBCA"]
    assert summary["dcf"] == {"base": 9000.0, "upside": 0.125, "position": "inside", "weak": True}


def test_a_stock_without_a_dcf_value_has_none_in_its_summary(store):
    store.save_snapshot("2026-10-30", snapshot(stocks={"BBCA": full_page() | {"dcf": {"base": None, "reason": "No cash"}}}))
    assert client_for(store).get("/api/today").json()["stocks"]["BBCA"]["dcf"] is None


def test_stock_page_carries_the_checklist(store):
    store.save_snapshot("2026-10-30", snapshot(regime={"label": "Stressed", "stress_prob": 0.9}))
    checklist = client_for(store).get("/api/stock/BBCA").json()["checklist"]
    assert {"key": "market", "status": "careful"}.items() <= next(row for row in checklist if row["key"] == "market").items()
