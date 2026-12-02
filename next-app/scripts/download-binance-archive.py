#!/usr/bin/env python3
"""Download official Binance USD-M Futures daily archives for a reproducible replay."""
import concurrent.futures
import csv
import datetime as dt
import io
import json
import os
import time
import urllib.request
import zipfile
from pathlib import Path

SYMBOL = "BTCUSDT"
BASE = "https://data.binance.vision/data/futures/um"
DAYS = int(os.environ.get("BACKTEST_DAYS", "30"))
OUT = Path("historical-dataset.json")
INTERVALS = ("5m", "15m", "1h", "4h")
UTC = dt.timezone.utc


def utc_day(value: dt.date) -> int:
    return int(dt.datetime.combine(value, dt.time.min, tzinfo=UTC).timestamp() * 1000)


def read_zip_csv(url: str):
    last_error = None
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "BTC-RADAR-historical-validation/1.0"})
            with urllib.request.urlopen(request, timeout=30) as response:
                payload = response.read()
            with zipfile.ZipFile(io.BytesIO(payload)) as archive:
                bad = archive.testzip()
                if bad:
                    raise ValueError(f"Corrupt ZIP member: {bad}")
                csv_names = [name for name in archive.namelist() if name.lower().endswith(".csv")]
                if not csv_names:
                    raise ValueError(f"No CSV found in {url}")
                with archive.open(csv_names[0]) as raw:
                    return list(csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8")))
        except Exception as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(1 + attempt)
    raise RuntimeError(f"Failed to download {url}: {last_error}")


def download_one(interval: str, day: dt.date):
    stamp = day.isoformat()
    filename = f"{SYMBOL}-{interval}-{stamp}.zip"
    url = f"{BASE}/daily/klines/{SYMBOL}/{interval}/{filename}"
    rows = read_zip_csv(url)
    candles = []
    for row in rows:
        try:
            open_time = int(float(row.get("open_time", row.get("0", ""))))
            candle = {
                "time": open_time,
                "open": float(row["open"]),
                "high": float(row["high"]),
                "low": float(row["low"]),
                "close": float(row["close"]),
                "volume": float(row["volume"]),
                "closeTime": int(float(row["close_time"])),
            }
        except (ValueError, TypeError, KeyError):
            continue
        if (
            candle["closeTime"] > candle["time"]
            and candle["open"] > 0
            and candle["low"] > 0
            and candle["high"] >= max(candle["open"], candle["close"])
            and candle["low"] <= min(candle["open"], candle["close"])
            and candle["volume"] >= 0
        ):
            candles.append(candle)
    return interval, day, candles


def download_metrics(day: dt.date):
    stamp = day.isoformat()
    filename = f"{SYMBOL}-metrics-{stamp}.zip"
    url = f"{BASE}/daily/metrics/{SYMBOL}/{filename}"
    rows = read_zip_csv(url)
    points = []
    for row in rows:
        try:
            created = dt.datetime.strptime(row["create_time"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=UTC)
            value = float(row["sum_open_interest"])
        except (ValueError, TypeError, KeyError):
            continue
        if value <= 0:
            continue
        # Binance Vision's USD-M metrics labels changed in June 2026. For
        # post-change archives, the stock OI snapshot is observed five minutes
        # after the create_time label; shift availability forward to avoid
        # introducing a future OI value into the decision candle.
        if day >= dt.date(2026, 6, 25):
            created += dt.timedelta(minutes=5)
        points.append({"time": int(created.timestamp() * 1000), "value": value})
    return day, points


def month_range(start: dt.date, end: dt.date):
    year, month = start.year, start.month
    while (year, month) <= (end.year, end.month):
        yield year, month
        if month == 12:
            year, month = year + 1, 1
        else:
            month += 1


def first_monday_of_next_month(year: int, month: int) -> dt.date:
    if month == 12:
        first = dt.date(year + 1, 1, 1)
    else:
        first = dt.date(year, month + 1, 1)
    return first + dt.timedelta(days=(7 - first.weekday()) % 7)


def download_funding(start_day: dt.date, end_day: dt.date):
    events = []
    warnings = []
    today = dt.datetime.now(UTC).date()
    for year, month in month_range(start_day, end_day):
        publication_day = first_monday_of_next_month(year, month)
        if today < publication_day:
            warnings.append(f"Funding archive for {year}-{month:02d} is not published yet; a dated Binance REST snapshot may be used if available.")
            continue
        ym = f"{year:04d}-{month:02d}"
        filename = f"{SYMBOL}-fundingRate-{ym}.zip"
        url = f"{BASE}/monthly/fundingRate/{SYMBOL}/{filename}"
        try:
            rows = read_zip_csv(url)
        except Exception as exc:
            warnings.append(f"Funding archive {ym} unavailable: {exc}")
            continue
        for row in rows:
            try:
                time_ms = int(float(row["calc_time"]))
                rate = float(row["last_funding_rate"])
            except (ValueError, TypeError, KeyError):
                continue
            if utc_day(start_day) <= time_ms < utc_day(end_day + dt.timedelta(days=1)):
                events.append({"time": time_ms, "rate": rate})
    unique = {event["time"]: event for event in events}
    return [unique[key] for key in sorted(unique)], warnings


def main():
    if DAYS < 10 or DAYS > 30:
        raise ValueError("BACKTEST_DAYS must be between 10 and 30.")

    requested_end = os.environ.get("BACKTEST_END_DATE")
    end_exclusive = dt.date.fromisoformat(requested_end) if requested_end else dt.datetime.now(UTC).date()
    end_day = end_exclusive - dt.timedelta(days=1)
    start_day = end_day - dt.timedelta(days=DAYS - 1)
    # The live Instant engine receives up to 240 closed candles for both EMA trend frames.
    # Keep the same historical context: 10 days for 1h and 40 days for 4h.
    # The 15m replay itself has a 240-candle warmup; 5m/15m S/R only needs its latest 80 bars.
    trend_warmup_days = {"1h": 10, "4h": 40}

    requests = []
    for interval in INTERVALS:
        first_day = start_day - dt.timedelta(days=trend_warmup_days.get(interval, 0))
        day = first_day
        while day <= end_day:
            requests.append((interval, day))
            day += dt.timedelta(days=1)

    metrics_days = []
    day = start_day
    while day <= end_day:
        metrics_days.append(day)
        day += dt.timedelta(days=1)

    print(f"Downloading {len(requests)} official Binance USD-M kline archives and {len(metrics_days)} OI metrics archives...")
    market_rows = {interval: [] for interval in INTERVALS}
    open_interest = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(download_one, interval, day) for interval, day in requests]
        futures.extend(pool.submit(download_metrics, day) for day in metrics_days)
        completed = 0
        for future in concurrent.futures.as_completed(futures):
            value = future.result()
            if len(value) == 3:
                interval, day, rows = value
                market_rows[interval].extend(rows)
            else:
                day, points = value
                open_interest.extend(points)
            completed += 1
            if completed % 20 == 0 or completed == len(futures):
                print(f"Downloaded {completed}/{len(futures)} archives")

    market = {}
    for interval, rows in market_rows.items():
        unique = {int(row["time"]): row for row in rows}
        market[interval] = [unique[key] for key in sorted(unique)]

    open_interest = [
        point for point in sorted(open_interest, key=lambda item: item["time"])
        if utc_day(start_day) <= point["time"] < utc_day(end_day + dt.timedelta(days=1))
    ]
    oi_unique = {point["time"]: point for point in open_interest}
    open_interest = [oi_unique[key] for key in sorted(oi_unique)]

    if len(market["15m"]) < 260 or len(market["5m"]) < 25 or len(market["1h"]) < 240 or len(market["4h"]) < 240:
        raise RuntimeError("Downloaded Binance archive does not contain enough candles for the replay and 1h/4h trend warmup.")

    funding, funding_warnings = download_funding(start_day, end_day)
    warnings = [
        "Candles loaded from Binance official USD-M Futures public archives.",
        "1h and 4h trend frames include 10 and 40 prior days respectively, providing at least 240 closed candles at the first replay decision.",
        "Open Interest loaded from Binance daily metrics archives; post-2026-06-25 create_time labels were shifted forward by 5 minutes to avoid lookahead.",
        "The replay uses complete UTC days only; the current partial UTC day is excluded.",
    ]
    if not open_interest:
        warnings.append("No historical OI metrics were available; OI was disabled.")
    if not funding:
        warnings.append("No funding events were available from monthly archives; funding PnL is zero unless a dated REST snapshot is merged.")
    warnings.extend(funding_warnings)

    result = {
        "marketCandles": market,
        "funding": funding,
        "openInterest": open_interest,
        "warnings": warnings,
        "startTime": utc_day(start_day),
        "endTime": utc_day(end_day + dt.timedelta(days=1)),
    }
    OUT.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    print(
        f"Saved {OUT}: "
        + ", ".join(f"{k}={len(v)}" for k, v in market.items())
        + f", funding={len(funding)}, OI={len(open_interest)}"
    )


if __name__ == "__main__":
    main()
