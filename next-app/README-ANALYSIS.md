# BTC RADAR — Read-only Technical Analysis

Arabic, browser-based technical-analysis workspace restricted to **Bitcoin BTCUSDT USDT-M Futures only**. The application is designed for **market-data reading and analysis only**. It contains no trading credentials, order endpoints, or buy/sell execution code.

## Current implementation\n\n- Product identity: `Bitcoin Futures Technical Analysis — BTCUSDT`.\n- Data contract: Bitcoin / BTCUSDT / USDT-M Futures / USDT quote asset only.\n- Score formula and weights are preserved; the score is a descriptive agreement measure, not a price probability, success rate, or forecast.\n

- Binance public REST adapter for Spot and USDⓈ-M Futures.
- Symbol input, market selection, candle count (100–1000), optional hypothetical base-asset quantity, and selectable timeframes.
- Supported Binance kline intervals: 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w, 1M.
- 1-second candles are deliberately marked unsupported: Binance public Klines does not provide a 1-second interval.
- OHLCV validation: invalid values, duplicates, incomplete candles, chronological ordering, gaps, and stale last candle warnings.
- EMA 20/50/200, SMA 20, Wilder RSI 14, MACD, ADX, ATR, Bollinger Bands, loaded-window VWAP, volume average/ratio, recent high/low, change, ATR range and per-candle realized volatility.
- Swing-high/low clustering into support/resistance zones, candle-pattern scanning, multi-timeframe comparison, and weighted technical-confluence score.
- Current order-book snapshot, best bid/ask-derived spread, near-mid depth, depth imbalance, recent trades, and optional hypothetical buy-side book-walk slippage estimate.
- Futures funding rate, next funding time, open interest, mark price, index price, basis, contract type/status, 24-hour Futures turnover, and source/update timestamps when public endpoints respond. Missing fields remain unavailable; no Spot or synthetic fallback is used.
- JSON and text report exports.
- Unit tests using Node's built-in test runner and the installed TypeScript compiler.

## Important calculation notes and limitations

This is a practical first implementation, not a claim that every requested advanced market-microstructure model is complete:

1. **No 1-second candles:** unsupported by the selected public Binance Klines API.
2. **Volume Profile / Point of Control / Value Area:** not implemented yet. Current zones are based on swing highs/lows clustered by price proximity, not a true volume-at-price histogram.
3. **Pivot Point families and rejection-count backtesting:** not yet implemented. Zone strength is a simple pivot-cluster heuristic; it is not a statistically validated probability.
4. **Candlestick catalogue:** common patterns are implemented (Doji, Hammer, Inverted Hammer, Shooting Star, engulfing, Morning/Evening Star, Marubozu, Pin Bar, Inside/Outside Bar, Tweezer tops/bottoms and long wicks). Pattern context and completion are heuristic; the detector does not claim predictive power.
5. **VWAP:** calculated over the candles loaded for the selected timeframe, not an exchange-wide consolidated session VWAP.
6. **Historical volatility:** shown as the standard deviation of log returns per loaded candle, not annualized. Compare only like-for-like timeframes.
7. **Slippage:** the optional quantity is in base-asset units and estimates walking the current ask side (hypothetical buy-side impact only). It is not a promise of execution price and does not model hidden liquidity, queue position, latency or market impact beyond visible levels.
8. **Large-order count:** a simple threshold relative to displayed nearby depth; it is not an exchange-defined iceberg/whale detector.
9. **No full historical liquidity archive:** depth and recent trades are snapshots at analysis time. Historical volume comes from OHLCV.
10. **Cross-exchange aggregation:** not implemented. Data is from Binance only.
11. **Data freshness and availability:** public endpoints can rate-limit, return errors, or be unavailable by region. Missing fields remain null/unavailable; no fabricated fallback is inserted.
12. **Scoring:** the 0–100 score is a weighted descriptive agreement of available technical components only. It is not a probability, forecast, win rate, or trading signal. Missing components are excluded and the available weight coverage is shown.

## Local setup

Requirements: Node.js 20+ and npm.

```bash
cd next-app
npm install
npm run dev
```

Open the local Next.js URL printed in the terminal.

## Build and tests

```bash
cd next-app
npm test
npm run build
```

The test command uses Node's built-in test runner and the TypeScript compiler already present in devDependencies.

## Data-source adapter

The provider boundary is `lib/market-data.ts`:

- `fetchCandles(symbol, market, interval, limit)`
- `fetchSnapshot(symbol, market, quantity)`

Replace these functions to use another provider while preserving the normalized Candle and MarketSnapshot contracts in `lib/technical-analysis.ts` / `lib/market-data.ts`. Do not add private keys to client code. If a future provider requires credentials, use a server-side environment variable and a read-only key; never expose secrets to the browser.

The current deployment is a static export for GitHub Pages. It calls Binance's public REST endpoints from the browser and therefore depends on network access and provider CORS/rate-limit policy.

## Add an indicator

Add a pure calculation function to `lib/technical-analysis.ts`, add its typed field to `IndicatorSet`, populate it in `calculateIndicators`, then render it in the Indicators panel and cover it with deterministic tests in `tests/analysis.test.cjs`.

## Add a timeframe

Add a Timeframe entry to `TIMEFRAMES` with an ID, display label, provider interval, group (short/medium/long), and duration. Confirm the provider supports the interval. If it does not, return an explicit unsupported status instead of approximating it.

## Safety

- Read-only public market-data endpoints only.
- No order placement, cancellation, trading keys, account trading endpoints, entry/exit levels, take-profit or stop-loss instructions.
- Futures leverage increases losses and can cause liquidation.
- Technical analysis is uncertain and may be wrong.
