import io
import json
import urllib.error

import pytest

from idxquant import alerts


def row(ticker="PWON", outcome="Target hit", exit_on="2026-11-30", **extra):
    base = {"picked_on": "2026-11-24", "ticker": ticker, "kind": "short", "entry": 306, "outcome": outcome, "return": 0.061, "exit_on": exit_on}
    return base | extra


def test_only_picks_that_ended_since_the_last_run_are_new():
    record = [row(exit_on="2026-11-27"), row("UNVR"), row("BBNI", outcome="Open"), row("ASII", exit_on="2026-12-01")]
    assert [r["ticker"] for r in alerts.ended_between(record, "2026-11-27", "2026-11-30")] == ["UNVR"]


def test_running_again_on_the_same_day_repeats_nothing():
    assert alerts.ended_between([row()], "2026-11-30", "2026-11-30") == []


def test_message_names_the_pick_the_ending_and_the_result():
    text = alerts.message([row(), row("BUMI", "Stop hit", **{"return": -0.112})], "2026-11-30")
    assert "PWON" in text and "target hit" in text and "+6.1%" in text
    assert "BUMI" in text and "stop hit" in text and "-11.2%" in text


def test_a_long_list_stays_inside_telegrams_limit():
    text = alerts.message([row(f"T{i:03d}") for i in range(300)], "2026-11-30")
    assert len(text) < 4096 and "more" in text


class FakeTelegram:
    def __init__(self, error=None):
        self.requests, self.error = [], error

    def __call__(self, request, timeout):
        self.requests.append(request)
        if self.error:
            raise self.error
        return io.BytesIO(b'{"ok": true}')


KEYS = {"TELEGRAM_BOT_TOKEN": "123:abc", "TELEGRAM_CHAT_ID": "42"}


def test_sends_one_message_to_the_chat():
    telegram = FakeTelegram()
    assert alerts.notify([row()], "2026-11-27", "2026-11-30", KEYS, telegram) == "Sent a Telegram alert for 1 pick."
    body = json.loads(telegram.requests[0].data)
    assert body["chat_id"] == "42" and "PWON" in body["text"]


@pytest.mark.parametrize("env", [{}, {"TELEGRAM_BOT_TOKEN": "123:abc"}, {"TELEGRAM_BOT_TOKEN": "", "TELEGRAM_CHAT_ID": ""}])
def test_does_nothing_until_both_keys_are_set(env):
    telegram = FakeTelegram()
    assert alerts.notify([row()], "2026-11-27", "2026-11-30", env, telegram) is None
    assert telegram.requests == []


def test_sends_nothing_when_no_pick_ended_or_on_the_first_run():
    telegram = FakeTelegram()
    assert alerts.notify([row(outcome="Open")], "2026-11-27", "2026-11-30", KEYS, telegram) is None
    assert alerts.notify([row()], None, "2026-11-30", KEYS, telegram) is None
    assert telegram.requests == []


@pytest.mark.parametrize("error", [urllib.error.URLError("https://api.telegram.org/bot123:abc/sendMessage failed"), TimeoutError()])
def test_a_failed_send_is_reported_without_the_token(error):
    said = alerts.notify([row()], "2026-11-27", "2026-11-30", KEYS, FakeTelegram(error))
    assert "wasn't sent" in said and "123:abc" not in said
