"""Discounted cash flow: what the cash a company makes for its shareholders is worth today."""
from statistics import median

from idxquant.config import CONFIG
from idxquant.factors import FINANCIAL_SECTORS, rate_to_idr

GROWTH_YEARS = 5  # Years at the full growth rate
FADE_YEARS = 5  # Years sliding from there to the long-run rate
MIN_YEARS = 3
RUNS_OUT = {"Coal", "Metals", "Energy"}  # Mines and wells empty, so cash that lasts forever is too kind to them
IMPLIED_LIMIT = 0.5  # Growth the price needs is only searched for between -50% and +50% a year


def present_value(cash: float, growth: float, discount: float, terminal: float) -> tuple[float, float]:
    """The value today of a yearly cash flow, and the share of it that comes after the last forecast year."""
    total, factor = 0.0, 1.0
    for year in range(1, GROWTH_YEARS + FADE_YEARS + 1):
        fade = max(year - GROWTH_YEARS, 0) / FADE_YEARS
        cash *= 1 + growth + (terminal - growth) * fade
        factor /= 1 + discount
        total += cash * factor
    later = cash * (1 + terminal) / (discount - terminal) * factor
    return total + later, later / (total + later)


def implied_growth(cash: float, price: float, cfg=CONFIG) -> float | None:
    """The sum run backwards: the yearly growth over the first years that would make the value equal the price."""
    worth = lambda growth: present_value(cash, growth, cfg.dcf_discount, cfg.dcf_terminal_growth)[0]
    low, high = -IMPLIED_LIMIT, IMPLIED_LIMIT
    if not worth(low) <= price <= worth(high):
        return None
    for _ in range(50):  # More growth is always worth more, so halving the gap closes in on the answer
        middle = (low + high) / 2
        low, high = (middle, high) if worth(middle) < price else (low, middle)
    return (low + high) / 2


def _doubts(cash: float, eps: float | None, method: str, sector: str) -> list[str]:
    """Reasons to trust this value less than usual."""
    found = []
    if method == "cash" and eps is not None:
        if eps <= 0:
            found.append("loss")
        elif cash > eps * 2 or cash < eps / 2:
            found.append("mismatch")
    return found + (["runs_out"] if sector in RUNS_OUT else [])


def _shareholders_part(years: list[dict]) -> float:
    """The share of group profit that belongs to this company's shareholders and not to its subsidiaries' other owners."""
    both = [(y["net_income"], y["net_income_all"]) for y in years if y.get("net_income") is not None and y.get("net_income_all") is not None]
    ours, everyones = sum(pair[0] for pair in both), sum(pair[1] for pair in both)
    return min(ours / everyones, 1.0) if ours > 0 and everyones > 0 else 1.0


def _interest_still_owed(year: dict) -> float:
    """Interest that isn't out of free cash flow yet, since lenders are paid before shareholders."""
    if year.get("interest_paid_financing") is not None:
        return abs(year["interest_paid_financing"])
    if year.get("interest_paid_operating") is not None:
        return 0.0
    # Yahoo doesn't say where it was paid, so assume the worse case. Without this MEDC looked worth over 4 times its price
    return abs(year.get("interest_expense") or 0)


def _free_cash(funda: dict, usdidr: float | None) -> tuple[float | None, str | None]:
    """A normal year's free cash flow per share in rupiah, or the reason there isn't one."""
    years = [y for y in funda.get("history") or [] if y.get("free_cash_flow") is not None]
    if len(years) < MIN_YEARS:
        return None, f"It needs at least {MIN_YEARS} years of free cash flow."
    if not funda.get("shares"):
        return None, "Yahoo has no share count for it."
    rate = rate_to_idr(funda.get("currency"), usdidr)
    if rate is None:
        return None, "There's no USD/IDR rate today to convert its cash flow."
    yearly = [y["free_cash_flow"] - _interest_still_owed(y) for y in years]
    # The middle year, because one commodity boom would pull an average far up
    cash = median(yearly) * _shareholders_part(years) * rate / funda["shares"]
    return (cash, None) if cash > 0 else (None, "Its free cash flow is negative in a normal year.")


def _growth(figures: dict, cfg) -> float:
    """What a company keeps, times what it earns on it. Past growth isn't used, because 4 years mostly show the cycle."""
    kept = 1 - (figures.get("payout_ratio") or 0)
    return min(max((figures.get("roe") or 0) * kept, 0.0), cfg.dcf_growth_cap)


def fair_value(funda: dict | None, figures: dict, close: float, usdidr: float | None, sector: str, cfg=CONFIG) -> dict:
    """Low, base and high value per share. When there's no value, `reason` says why."""
    method = "dividends" if sector in FINANCIAL_SECTORS else "cash"
    result = dict.fromkeys(("cash", "growth", "low", "base", "high", "upside", "position", "implied_growth", "later_share", "reason"))
    result |= {"method": method, "doubts": []}
    if not funda:
        return result | {"reason": "There's no financial data for it."}
    if figures.get("stale"):
        return result | {"reason": "Its latest annual report is out of date."}
    if method == "dividends":
        # A bank's cash flow is mostly customers' deposits moving, so its dividends are what shareholders can count on
        cash = funda.get("dividends_ttm") or None
        reason = None if cash else "It paid no dividend in the last year, and banks are valued on dividends."
    else:
        cash, reason = _free_cash(funda, usdidr)
    if cash is None:
        return result | {"reason": reason}

    growth = _growth(figures, cfg)
    value = lambda growth_step, rate_step: present_value(cash, growth + growth_step, cfg.dcf_discount + rate_step, cfg.dcf_terminal_growth)
    base, later_share = value(0, 0)
    low = value(-cfg.dcf_growth_step, cfg.dcf_discount_step)[0]
    high = value(cfg.dcf_growth_step, -cfg.dcf_discount_step)[0]
    return result | {
        "cash": cash,
        "growth": growth,
        "low": low,
        "base": base,
        "high": high,
        "upside": base / close - 1,
        "position": "below" if close < low else "above" if close > high else "inside",
        "implied_growth": implied_growth(cash, close, cfg),
        "doubts": _doubts(cash, figures.get("eps_idr"), method, sector),
        "later_share": later_share,
    }
