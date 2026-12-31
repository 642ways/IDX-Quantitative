"""What the app already knows about a stock, gathered into one list to read before buying. It decides nothing."""
from idxquant.config import CONFIG

GOOD, CAREFUL, NEUTRAL = "good", "careful", "neutral"
KINDS = {"long": "Long-term", "short": "Short-term", "pair": "Pair"}
MIN_TRADES = 30  # Fewer past trades than this say too little either way


def _item(key: str, label: str, status: str, text: str) -> dict:
    return {"key": key, "label": label, "status": status, "text": text}


def _setup(play):
    if not play:
        return _item("setup", "Setup today", CAREFUL, "No setup qualifies today, so there's no buy zone, target or stop to follow.")
    kind = KINDS.get(play["kind"], play["kind"])
    return _item("setup", "Setup today", GOOD, f"{kind} play. Buy zone {play['entry_low']:,} to {play['entry_high']:,}.")


def _rule(play, backtest):
    """How this kind of play did in the past, and for the short-term one, whether its signal beat buying on any day."""
    if not play:
        return None
    label, kind = "This kind of play in testing", play["kind"]
    result = backtest.get(kind) or {}
    if kind == "long":
        return _item("rule", label, NEUTRAL, "Not tested. Free data has too few years of reports to check it.")
    if result.get("avg_return") is None or result["trades"] < MIN_TRADES:
        return _item("rule", label, NEUTRAL, "Too few past trades to judge it.")
    text = f"Averaged {result['avg_return']:+.1%} a trade after fees over {result['trades']:,} past trades."
    any_day = (result.get("any_day") or {}).get("avg_return")
    if any_day is not None:
        text += f" Buying on any day with the same stop and target averaged {any_day:+.1%}."
    return _item("rule", label, GOOD if result["avg_return"] > 0 else CAREFUL, text)


def _value(dcf):
    label = "Price against DCF value"
    if dcf.get("base") is None:
        return _item("value", label, NEUTRAL, dcf.get("reason") or "No DCF value for this stock.")
    span = f"{dcf['low']:,.0f} to {dcf['high']:,.0f}"
    position = dcf.get("position")
    if position == "below":
        if dcf.get("doubts"):
            return _item("value", label, NEUTRAL, f"The price is below the whole DCF range ({span}), but the estimate is weak for this stock.")
        return _item("value", label, GOOD, f"The price is below the whole DCF range ({span}).")
    if position == "above":
        return _item("value", label, CAREFUL, f"The price is above the whole DCF range ({span}).")
    inside = " The price is inside it, which says little either way." if position == "inside" else ""
    return _item("value", label, NEUTRAL, f"The DCF range is {span}.{inside}")


def _report(events):
    label, earnings = "Next earnings report", events.get("earnings") or {}
    if events.get("soon"):
        return _item("report", label, CAREFUL, f"{events['soon']}.")
    if earnings.get("days") is None:
        return _item("report", label, NEUTRAL, "Yahoo has no date for it.")
    return _item("report", label, GOOD, f"{'About ' if earnings.get('estimated') else ''}{earnings['days']} days away.")


def _news(news, cfg):
    label = f"News, last {cfg.news_days} days"
    if not news or news.get("tone") is None:
        return _item("news", label, NEUTRAL, "No headlines naming it.")
    status, word = (GOOD, "positive") if news["tone"] >= cfg.news_lean else (CAREFUL, "negative") if news["tone"] <= -cfg.news_lean else (NEUTRAL, "mixed")
    return _item("news", label, status, f"The tone is {word}, from {news['count']} {'headline' if news['count'] == 1 else 'headlines'}.")


def _overlap(ticker, overlap, cfg):
    """Only for today's picks, since the overlap is measured between them."""
    picks = [*overlap.get("tickers", []), *overlap.get("unmeasured", [])]
    if ticker not in picks:
        return None
    label = "Overlap with other picks"
    partners = [pair["b"] if pair["a"] == ticker else pair["a"] for pair in overlap.get("close_pairs", []) if ticker in (pair["a"], pair["b"])]
    if partners:
        return _item("overlap", label, CAREFUL, f"Moves closely with {', '.join(partners)}. Buying them together is close to one bet.")
    for row in overlap.get("sectors", []):
        if ticker in row["tickers"] and row["count"] >= cfg.conc_min_sector and row["count"] / len(picks) >= cfg.conc_sector_share:
            return _item("overlap", label, CAREFUL, f"{row['count']} of today's {len(picks)} picks are {row['sector']} stocks.")
    return _item("overlap", label, GOOD, "Doesn't move closely with another of today's picks.")


def _market(regime):
    if not regime:
        return None
    stressed = regime["label"] == "Stressed"
    return _item("market", "Market stress", CAREFUL if stressed else GOOD, f"The market reads as {regime['label'].lower()}.")


def _odds(play, insights):
    """The model learned the long-term levels, so it only speaks for a long-term play, and only with a tested edge."""
    odds = insights.get("long_odds") or {}
    if not play or play["kind"] != "long" or not (odds.get("check") or {}).get("edge"):
        return None
    better = odds["prob"] >= odds["base_rate"]
    return _item("odds", "ML odds", GOOD if better else CAREFUL, f"{odds['prob']:.0%} to reach the target first, against a usual {odds['base_rate']:.0%}.")


def _leaders(flow):
    if flow.get("status") != "missed a fall":
        return None
    return _item("leaders", "Sector leaders", CAREFUL, "The sector's leaders fell this week and this stock hasn't yet.")


def _report_age(valuation):
    if not valuation.get("stale"):
        return None
    return _item("report_age", "Financial data", CAREFUL, f"The latest annual report is from {valuation['as_of']}, which is out of date.")


def build(page: dict, snapshot: dict, cfg=CONFIG) -> list[dict]:
    part = lambda source, key: source.get(key) or {}
    play = (page.get("plays") or [None])[0]
    items = [
        _setup(play),
        _rule(play, part(snapshot, "backtest")),
        _value(part(page, "dcf")),
        _odds(play, part(page, "insights")),
        _report(part(page, "events")),
        _news(page.get("news"), cfg),
        _overlap(page.get("ticker"), part(snapshot, "concentration"), cfg),
        _market(snapshot.get("regime")),
        _leaders(part(page, "diffusion")),
        _report_age(part(page, "valuation")),
    ]
    return [item for item in items if item]
