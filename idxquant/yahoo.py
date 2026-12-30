"""The only module that talks to Yahoo Finance. It is unofficial, so failures return empty results."""
import json
import time
import urllib.parse
import urllib.request

import pandas as pd
import yfinance as yf

INDEX_SYMBOL = "^JKSE"
FX_SYMBOL = "USDIDR=X"
TIMESERIES_URL ="https://query2.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/{symbol}"
YEAR_FIELDS = {
    "revenue": "annualTotalRevenue",
    "gross_profit": "annualGrossProfit",
    "operating_income": "annualOperatingIncome",
    "ebitda": "annualEBITDA",
    "free_cash_flow": "annualFreeCashFlow",
    "total_assets": "annualTotalAssets",
    "cash": "annualCashAndCashEquivalents",
    "current_assets": "annualCurrentAssets",
    "current_liabilities": "annualCurrentLiabilities",
    "interest_expense": "annualInterestExpense",
    "total_debt": "annualTotalDebt",
    "net_income": "annualNetIncome",
    "net_income_all": "annualNetIncomeIncludingNoncontrollingInterests",
    "interest_paid_financing": "annualInterestPaidCFF",
    "interest_paid_operating": "annualInterestPaidDirect",
    "equity": "annualStockholdersEquity",
    "shares": "annualOrdinarySharesNumber",
}
# Only used when Yahoo leaves out the usual figure
FILL_IN_FIELDS = ("annualOperatingRevenue", "annualNormalizedEBITDA", "annualTotalUnusualItems")
FIELDS = [*YEAR_FIELDS.values(), "annualDilutedEPS", "annualBasicEPS", *FILL_IN_FIELDS]
PRICE_RENAMES = {
    "Open": "open",
    "High": "high",
    "Low": "low",
    "Close": "close",
    "Adj Close": "adj_close",
    "Volume": "volume",
}


def _download(symbol: str, years: int) -> pd.DataFrame:
    return yf.Ticker(symbol).history(period=f"{years}y", interval="1d", auto_adjust=False)


def _download_fx() -> pd.DataFrame:
    return yf.Ticker("USDIDR=X").history(period="5d", interval="1d")


def _dividends(symbol: str) -> pd.Series:
    return yf.Ticker(symbol).dividends


def _timeseries(symbol: str) -> dict[str, list[dict]]:
    query = urllib.parse.urlencode(
        {"symbol": symbol, "type": ",".join(FIELDS), "period1": 1420070400, "period2": int(time.time())}
    )
    request = urllib.request.Request(
        f"{TIMESERIES_URL.format(symbol=symbol)}?{query}", headers={"User-Agent": "Mozilla/5.0"}
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = json.load(response)
    series = {}
    for result in payload["timeseries"]["result"]:
        name = result["meta"]["type"][0]
        series[name] = [point for point in result.get(name) or [] if point]
    return series


def fetch_prices(ticker: str, years: int = 10) -> pd.DataFrame:
    return _prices(f"{ticker}.JK", years)


def fetch_index(years: int = 10) -> pd.DataFrame:
    """The Jakarta Composite Index (IHSG)."""
    return _prices(INDEX_SYMBOL, years)


def fetch_usdidr_history(years: int = 10) -> pd.DataFrame:
    """Exchange rates have no dividends, so a missing adjusted close doesn't matter."""
    return _prices(FX_SYMBOL, years, needs_adjusted=False)


def _prices(symbol: str, years: int, needs_adjusted: bool = True) -> pd.DataFrame:
    try:
        raw = _download(symbol, years)
        if raw is None or raw.empty:
            return pd.DataFrame()
        if not needs_adjusted and "Adj Close" not in raw:
            raw = raw.assign(**{"Adj Close": raw["Close"]})
        frame = raw.rename(columns=PRICE_RENAMES)[list(PRICE_RENAMES.values())]
        index = pd.DatetimeIndex(frame.index)
        frame.index = (index.tz_localize(None) if index.tz is not None else index).normalize()
        return frame
    except Exception:
        return pd.DataFrame()


def _latest(series: dict, name: str) -> dict | None:
    points = series.get(name) or []
    return points[-1] if points else None


def _value(point: dict | None) -> float | None:
    return point["reportedValue"]["raw"] if point else None


def _by_date(series: dict, name: str) -> dict[str, float]:
    return {point["asOfDate"]: _value(point) for point in series.get(name) or []}


def _eps_from_income(net_income: float | None, shares: float | None) -> float | None:
    """Yahoo stopped sending EPS for IDX stocks in December 2026.

    Net income / shares from the same report came within 2% of Yahoo's own EPS for 83% of 547 past reports.
    """
    return net_income / shares if net_income is not None and shares else None


def _fill_in(columns: dict, series: dict) -> None:
    """Yahoo stopped sending total revenue and EBITDA for IDX stocks in December 2026.

    Against about 500 past reports, operating revenue came within 1% of total revenue 99% of the time, and
    normalised EBITDA with unusual items put back came within 1% of EBITDA 98% of the time.
    """
    columns["revenue"] = _by_date(series, "annualOperatingRevenue") | columns["revenue"]
    unusual = _by_date(series, "annualTotalUnusualItems")
    normal = _by_date(series, "annualNormalizedEBITDA")
    columns["ebitda"] = {day: value + unusual.get(day, 0) for day, value in normal.items()} | columns["ebitda"]


def _yearly(series: dict) -> list[dict]:
    """One row per report date, so a figure can never be matched with another year's."""
    columns = {key: _by_date(series, name) for key, name in YEAR_FIELDS.items()}
    _fill_in(columns, series)
    eps = _by_date(series, "annualBasicEPS") | _by_date(series, "annualDilutedEPS")
    dates = sorted(columns["net_income"])
    rows = []
    for day in dates:
        row = {key: values.get(day) for key, values in columns.items()}
        reported = eps.get(day)
        rows.append({"as_of": day, "eps": reported if reported is not None else _eps_from_income(row["net_income"], row["shares"])} | row)
    return rows


def _dividends_ttm(symbol: str) -> float | None:
    """Dividends per share paid over the last year, always in rupiah."""
    try:
        paid = _dividends(symbol)
    except Exception:
        return None
    if paid is None or paid.empty:
        return None
    index = pd.DatetimeIndex(paid.index)
    index = index.tz_localize(None) if index.tz is not None else index
    return float(paid[index >= pd.Timestamp.now() - pd.Timedelta(days=365)].sum())


def fetch_fundamentals(ticker: str) -> dict | None:
    symbol = f"{ticker}.JK"
    try:
        series = _timeseries(symbol)
        income = _latest(series, "annualNetIncome")
        if income is None:
            return None
        eps = _value(_latest(series, "annualDilutedEPS") or _latest(series, "annualBasicEPS"))
        history = _yearly(series)
        if eps is None:
            eps = next((row["eps"] for row in history if row["as_of"] == income["asOfDate"]), None)
        return {
            "as_of": income["asOfDate"],
            "currency": income.get("currencyCode"),
            "eps": eps,
            "equity": _value(_latest(series, "annualStockholdersEquity")),
            "net_income_history": [_value(point) for point in series["annualNetIncome"]],
            "total_debt": _value(_latest(series, "annualTotalDebt")),
            "shares": _value(_latest(series, "annualOrdinarySharesNumber")),
            "dividends_ttm": _dividends_ttm(symbol),
            "history": history,
        }
    except Exception:
        return None


EARNINGS_DATES = 12  # About three years of quarterly reports, past and announced


def _earnings_dates(symbol: str) -> list[str]:
    """Report dates in Jakarta time. Yahoo stamps them in New York time, which can fall on the day before."""
    found = yf.Ticker(symbol).get_earnings_dates(limit=EARNINGS_DATES)
    if found is None or found.empty:
        return []
    index = pd.DatetimeIndex(found.index)
    local = index.tz_convert("Asia/Jakarta") if index.tz is not None else index
    return sorted({day.strftime("%Y-%m-%d") for day in local})


def _actions(symbol: str) -> pd.DataFrame:
    return yf.Ticker(symbol).actions


def fetch_events(ticker: str) -> dict | None:
    """Earnings report dates, dividends paid and stock splits. Each part is left empty if Yahoo fails on it."""
    symbol = f"{ticker}.JK"
    result = {"earnings": [], "dividends": [], "splits": []}
    try:
        result["earnings"] = _earnings_dates(symbol)
    except Exception:
        pass
    try:
        actions = _actions(symbol)
        index = pd.DatetimeIndex(actions.index)
        actions.index = (index.tz_localize(None) if index.tz is not None else index).normalize()
        for column, key in (("Dividends", "dividends"), ("Stock Splits", "splits")):
            if column in actions:
                paid = actions[column][actions[column] > 0]
                result[key] = [[day.strftime("%Y-%m-%d"), float(value)] for day, value in paid.items()]
    except Exception:
        pass
    return result if any(result.values()) else None


def fetch_usdidr() -> float | None:
    try:
        frame = _download_fx()
    except Exception:
        return None
    return None if frame is None or frame.empty else float(frame["Close"].iloc[-1])
