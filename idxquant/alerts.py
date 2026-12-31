"""A Telegram message when one of the app's picks ends. Off until both keys are set in the environment."""
import json
import urllib.error
import urllib.request

API = "https://api.telegram.org/bot{token}/sendMessage"
MAX_ROWS = 40  # Telegram refuses a message over 4,096 characters
KINDS = {"long": "long term", "short": "short term", "pair": "pair trade"}


def ended_between(record: list[dict], since: str, until: str) -> list[dict]:
    """Picks that ended after the last saved day, up to the new one, so running a day twice repeats nothing."""
    return [row for row in record if row["outcome"] != "Open" and since < (row["exit_on"] or "") <= until]


def message(rows: list[dict], data_date: str) -> str:
    lines = [
        f"{row['ticker']} ({KINDS.get(row['kind'], row['kind'])}): {row['outcome'].lower()}, {row['return']:+.1%} after fees. Picked {row['picked_on']} at {row['entry']:,}."
        for row in rows[:MAX_ROWS]
    ]
    if len(rows) > MAX_ROWS:
        lines.append(f"And {len(rows) - MAX_ROWS} more on the P&L page.")
    return "\n".join([f"IDX Quant, {data_date}: {len(rows)} {'pick' if len(rows) == 1 else 'picks'} ended", *lines])


def notify(record: list[dict], since: str | None, until: str, env, opener=urllib.request.urlopen) -> str | None:
    """Sends the alert and says what happened, or returns None when there was nothing to do."""
    token, chat = env.get("TELEGRAM_BOT_TOKEN"), env.get("TELEGRAM_CHAT_ID")
    rows = ended_between(record, since, until) if since else []
    if not (token and chat and rows):
        return None
    body = json.dumps({"chat_id": chat, "text": message(rows, until)}).encode()
    request = urllib.request.Request(API.format(token=token), data=body, headers={"Content-Type": "application/json"})
    try:
        opener(request, timeout=20).close()
    except (OSError, ValueError) as error:
        # The error's own text can hold the address, and the address holds the token
        reason = f"HTTP {error.code}" if isinstance(error, urllib.error.HTTPError) else type(error).__name__
        return f"warning: the Telegram alert wasn't sent ({reason})."
    return f"Sent a Telegram alert for {len(rows)} {'pick' if len(rows) == 1 else 'picks'}."
