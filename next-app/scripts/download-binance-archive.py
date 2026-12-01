#!/usr/bin/env python3
"""Download official Binance USD-M Futures daily kline archives for a reproducible replay."""
import concurrent.futures
import csv
import datetime as dt
import hashlib
import io
import json
import os
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

SYMBOL = "BTCUSDT"
BASE = "https://data.binance.vision/data/futures/um/daily/klines"
DAYS = int(os.environ.get("BACKTEST_DAYS", "30"))
OUT = Path("historical-dataset.json")
INTERVALS = ("5m", "15m", "1h", "4h")


def utc_day(value: dt.date) -> int:
    return int(dt.datetime.combine(value, dt.time.min, tzinfo=dt.timezone.utc).timestamp() * 1000)


def download_one(interval: str, day: dt.date):
    stamp = day.isoformat()
    filename = f"{SYMBOL}-{interval}-{stamp}.zip"
    url = f"{BASE}/{SYMBOL}/{interval}/{filename}"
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
                    raise ValueError(f"No CSV found in {filename}")
                with archive.open(csv_names[0]) as raw:
                    text = io.TextIOWrapper(raw, encoding="utf-8")
                    rows = []
                    for row in csv.reader(text):
                        if not row or len(row) < 7:
                            continue
                        try:
                            open_time = int(float(row[0]))
                            candle = [
                                open_time,
                                float(row[1]),
                                float(row[2]),
                                float(row[3]),
                                float(row[4]),
                                float(row[5]),
                                int(float(row[6])),
                            ]
                        except (ValueError, TypeError):
                            # Futures archive files may include a header row.
                            continue
                        if candle[6] > candle[0] and candle[1] > 0 and candle[3] > 0 and candle[2] >= max(candle[1], candle[4]) and candle[3] <= min(candle[1], candle[4]) and candle[5] >= 0:
                            rows.append(candle)
            return interval, day, rows
        except Exception as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(1 + attempt)
    raise RuntimeError(f"Failed to download {url}: {last_error}")


def main():
    if DAYS < 10 or DAYS > 30:
        raise ValueError("BACKTEST_DAYS must be between 10 and 30.")

    # BACKTEST_END_DATE is an exclusive UTC boundary; daily archives are
    # available after the UTC day completes. Defaults to the start of today.
    requested_end = os.environ.get("BACKTEST_END_DATE")
    end_exclusive = (
        dt.date.fromisoformat(requested_end)
        if requested_end
        else dt.datetime.now(dt.timezone.utc).date()
    )
    end_day = end_exclusive - dt.timedelta(days=1)
    start_day = end_day - dt.timedelta(days=DAYS - 1)
    warmup_day = start_day - dt.timedelta(days=10)

    requests = []
    for interval in INTERVALS:
        first_day = warmup_day if interval == "4h" else start_day
        day = first_day
        while day <= end_day:
            requests.append((interval, day))
            day += dt.timedelta(days=1)

    print(f"Downloading {len(requests)} official Binance USD-M daily kline archives...")
    collected = {interval: [] for interval in INTERVALS}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(download_one, interval, day) for interval, day in requests]
        completed = 0
        for future in concurrent.futures.as_completed(futures):
            interval, day, rows = future.result()
            collected[interval].extend(rows)
            completed += 1
            if completed % 20 == 0 or completed == len(futures):
                print(f"Downloaded {completed}/{len(futures)} daily archives")

    market = {}
    for interval, rows in collected.items():
        unique = {int(row[0]): row for row in rows}
        ordered = [unique[key] for key in sorted(unique)]
        market[interval] = [
            {
                "time": row[0],
                "open": row[1],
                "high": row[2],
                "low": row[3],
                "close": row[4],
                "volume": row[5],
                "closeTime": row[6],
            }
            for row in ordered
        ]

    if len(market["15m"]) < 260 or len(market["5m"]) < 25 or len(market["1h"]) < 50 or len(market["4h"]) < 50:
        raise RuntimeError("Downloaded Binance archive does not contain enough candles for the requested replay.")

    result = {
        "marketCandles": market,
        "funding": [],
        "openInterest": [],
        "warnings": [
            "Candles loaded from Binance official USD-M Futures public archives.",
            "Funding history was not included in the archive replay; funding PnL is zero for this run.",
            "Historical Open Interest was not included in the archive replay; OI was disabled.",
            "The replay uses complete UTC days only; the current partial UTC day is excluded.",
        ],
        "startTime": utc_day(start_day),
        "endTime": utc_day(end_day + dt.timedelta(days=1)),
    }
    OUT.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {OUT}: " + ", ".join(f"{k}={len(v)}" for k, v in market.items()))


if __name__ == "__main__":
    main()
