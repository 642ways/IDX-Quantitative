"""Profit and loss of the real picks so far, with open picks valued at their latest close."""
import pandas as pd

STAKE = 1_000_000  # Rupiah put into every pick, so the totals read as money
KINDS = ("long", "short", "pair")


def _mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _index_return(index: pd.Series | None, start: str, end: str | None) -> float | None:
    """The IHSG's move over the same days as the pick, from its pick day close to its last day held."""
    if index is None or index.empty or end is None:
        return None
    first, last = index.asof(pd.Timestamp(start)), index.asof(pd.Timestamp(end))
    if pd.isna(first) or pd.isna(last) or not first:
        return None
    return float(last / first - 1)


def _group(kind: str, rows: list[dict]) -> dict:
    valued = [row for row in rows if row["return"] is not None]
    returns = [row["return"] for row in valued]
    closed = [row["return"] for row in valued if row["outcome"] != "Open"]
    still_open = [row["return"] for row in valued if row["outcome"] == "Open"]
    against = [row["index_return"] for row in valued if row["index_return"] is not None]
    return {
        "kind": kind,
        "picks": len(rows),
        "open": sum(row["outcome"] == "Open" for row in rows),
        "closed": sum(row["outcome"] != "Open" for row in rows),
        "targets": sum(row["outcome"] == "Target hit" for row in rows),
        "stops": sum(row["outcome"] == "Stop hit" for row in rows),
        "timeouts": sum(row["outcome"] == "Time limit" for row in rows),
        "winners": sum(value > 0 for value in returns),
        "closed_avg": _mean(closed),
        "open_avg": _mean(still_open),
        "avg": _mean(returns),
        "index_avg": _mean(against),
        "rupiah": sum(returns) * STAKE,
        "staked": len(returns) * STAKE,
    }


def summary(record: list[dict], index: pd.Series | None) -> dict:
    """Totals for every pick and for each kind of play, plus the open and closed picks one by one."""
    rows = [row | {"index_return": _index_return(index, row["picked_on"], row.get("exit_on"))} for row in record]
    groups = []
    if rows:
        groups.append(_group("all", rows))
        groups += [_group(kind, [row for row in rows if row["kind"] == kind]) for kind in KINDS if any(row["kind"] == kind for row in rows)]
    best_first = lambda row: -(row["return"] if row["return"] is not None else float("-inf"))
    return {
        "groups": groups,
        "open": sorted((row for row in rows if row["outcome"] == "Open"), key=best_first),
        "closed": sorted((row for row in rows if row["outcome"] != "Open"), key=lambda row: row["picked_on"], reverse=True),
        "stake": STAKE,
    }
