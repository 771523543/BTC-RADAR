import test from "node:test";
import assert from "node:assert/strict";
import { runHistoricalBacktest, type BacktestCandle, type BacktestSignal } from "./backtest";
import { createInstantHistoricalSignalProvider } from "./historical-strategy";
import { calculateLevels } from "./market";
import { buildSharedTradeLevels } from "./trade-engine";
import { analyze, findCrossedLevel, hasDirectionalEntryTrigger, isDirectionalTrendAligned, isFreshBreakEntry, isPriceNearLevel, measureCandleCompression, pattern, resolveLevelEvidence, type BreakTracker, type C, type Data } from "./strategy-engine";

const candles = (count: number, overrides: Record<number, Partial<BacktestCandle>> = {}): BacktestCandle[] =>
  Array.from({ length: count }, (_, i) => ({
    time: i * 60_000,
    closeTime: i * 60_000 + 59_999,
    open: 100,
    high: 100.5,
    low: 99.5,
    close: 100,
    volume: 10,
    ...overrides[i],
  }));

const longSignal: BacktestSignal = {
  side: "LONG",
  stopLoss: 99,
  takeProfit1: 101,
  takeProfit2: 102,
  riskPercent: 0.5,
};

test("higher-timeframe direction requires price confirmation beyond EMA20, not EMA order alone", () => {
  const bullish = { ema20: 105, ema50: 100, direction: "صاعد" as const };
  const bearish = { ema20: 95, ema50: 100, direction: "هابط" as const };
  assert.equal(isDirectionalTrendAligned(bullish, 106, "LONG"), true);
  assert.equal(isDirectionalTrendAligned(bullish, 104, "LONG"), false);
  assert.equal(isDirectionalTrendAligned(bullish, 94, "SHORT"), false);
  assert.equal(isDirectionalTrendAligned(bearish, 94, "SHORT"), true);
  assert.equal(isDirectionalTrendAligned(bearish, 96, "SHORT"), false);
  assert.equal(isDirectionalTrendAligned(bearish, 106, "LONG"), false);
  assert.equal(isDirectionalTrendAligned(bullish, Number.NaN, "LONG"), false);
});

test("does not activate LONG or SHORT from scores or level proximity without a completed trigger", () => {
  const proximityOnly = {
    levelReaction: false,
    breakConfirmed: false,
    retestConfirmed: false,
    patternConfirmed: false,
  };
  assert.equal(hasDirectionalEntryTrigger(proximityOnly), false);
  assert.equal(hasDirectionalEntryTrigger({ ...proximityOnly, levelReaction: true }), true);
  assert.equal(hasDirectionalEntryTrigger({ ...proximityOnly, breakConfirmed: true }), true);
  assert.equal(hasDirectionalEntryTrigger({ ...proximityOnly, retestConfirmed: true }), true);
  assert.equal(hasDirectionalEntryTrigger({ ...proximityOnly, patternConfirmed: true }), true);
});

test("returns the five nearest closed support and resistance zones from an 80-candle window", () => {
  const interval = 15 * 60_000;
  const rows = Array.from({ length: 81 }, (_, i) => {
    const close = 100 + Math.sin(i * 0.45) * 2;
    // Keep each candle's body neutral so adjacent bars do not duplicate
    // the prior close as the next open and flatten the pivot highs/lows.
    const open = close;
    return {
      time: i * interval,
      closeTime: (i + 1) * interval - 1,
      open,
      high: close + 0.3,
      low: close - 0.3,
      close,
      volume: 100 + (i % 7) * 5,
    };
  });
  // The last candle is deliberately still open at asOfTime and must be excluded.
  const asOfTime = 80 * interval + 1;
  const levels = calculateLevels(rows, rows, rows, rows, 100, asOfTime);

  assert.ok(levels.support.length > 0);
  assert.ok(levels.resistance.length > 0);
  assert.ok(levels.support.length <= 5);
  assert.ok(levels.resistance.length <= 5);
  assert.ok(levels.support.every(level => level.price < 100));
  assert.ok(levels.resistance.every(level => level.price > 100));
  assert.ok(levels.support.every((level, i, all) => i === 0 || all[i - 1].price > level.price));
  assert.ok(levels.resistance.every((level, i, all) => i === 0 || all[i - 1].price < level.price));
  assert.ok([...levels.support, ...levels.resistance].every(level => level.timeframes.length === 4));
});

test("recognizes a broken resistance as current support and preserves its original pivot identity", () => {
  const interval = 15 * 60_000;
  const rows = Array.from({ length: 80 }, (_, i) => {
    const close = 100 + Math.sin(i * 0.45) * 2;
    // Keep each candle's body neutral so adjacent bars do not duplicate
    // the prior close as the next open and flatten the pivot highs/lows.
    const open = close;
    return {
      time: i * interval,
      closeTime: (i + 1) * interval - 1,
      open,
      high: close + 0.3,
      low: close - 0.3,
      close,
      volume: 100,
    };
  });
  const levels = calculateLevels(rows, rows, rows, rows, 103, 81 * interval);
  assert.ok(levels.support.some(level => level.side === "resistance" && level.flipped));
});

test("rejects malformed OHLC candles before simulation", () => {
  const rows = candles(52, { 12: { open: 101, high: 100.5 } });
  assert.throws(
    () => runHistoricalBacktest({
      candles: rows,
      getSignal: () => null,
      capital: 10_000,
      minWarmupCandles: 50,
    }),
    /شموع غير صالحة/,
  );
});

test("uses only closed history and enters at the next candle open", () => {
  const rows = candles(52, { 51: { open: 100.25, high: 100.5, low: 99.5, close: 100.1 } });
  let calls = 0;
  let seenHistoryLength = 0;
  let seenExecutionPrice = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    maxHoldingCandles: 1,
    getSignal: (history, executionPrice) => {
      calls += 1;
      seenHistoryLength = history.length;
      seenExecutionPrice = executionPrice;
      return calls === 1 ? longSignal : null;
    },
  });
  assert.equal(seenHistoryLength, 51);
  assert.equal(seenExecutionPrice, rows[51].open);
  assert.equal(result.trades[0].signalTime, rows[50].closeTime);
  assert.equal(result.trades[0].openedAt, rows[51].time);
  assert.equal(result.trades[0].entry, rows[51].open);
});

test("resolves same-candle stop and target ambiguity conservatively for LONG", () => {
  const rows = candles(52, { 51: { high: 102.5, low: 98.5, close: 100 } });
  let calls = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    getSignal: () => calls++ === 0 ? longSignal : null,
  });
  assert.equal(result.closedTrades, 1);
  assert.equal(result.longTrades, 1);
  assert.equal(result.stopClosures, 1);
  assert.equal(result.tp1Partials, 0);
  assert.equal(result.trades[0].exitPrice, longSignal.stopLoss);
});

test("records TP1 partial before closing the remainder at TP2", () => {
  const rows = candles(53, {
    51: { high: 101.5, low: 99.5, close: 101.2 },
    52: { open: 101, high: 102.5, low: 100.5, close: 102.2 },
  });
  let calls = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    getSignal: () => calls++ === 0 ? longSignal : null,
  });
  assert.equal(result.closedTrades, 1);
  assert.equal(result.tp1Partials, 1);
  assert.equal(result.tp2Closures, 1);
  assert.equal(result.trades[0].tp1Hit, true);
  assert.equal(result.trades[0].status, "حقق TP2 كاملاً");
});

test("applies the same conservative stop-first rule to SHORT", () => {
  const rows = candles(52, { 51: { high: 102, low: 97.5, close: 100 } });
  let calls = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    getSignal: () => calls++ === 0 ? {
      side: "SHORT",
      stopLoss: 101,
      takeProfit1: 99,
      takeProfit2: 98,
      riskPercent: 0.5,
    } : null,
  });
  assert.equal(result.shortTrades, 1);
  assert.equal(result.stopClosures, 1);
  assert.equal(result.trades[0].exitPrice, 101);
});


test("keeps TP1 partial realized when the remaining half later hits SL", () => {
  const rows = candles(53, {
    51: { high: 101.5, low: 99.5, close: 101.2 },
    52: { high: 100.5, low: 98.5, close: 99 },
  });
  let calls = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    getSignal: () => calls++ === 0 ? longSignal : null,
  });
  assert.equal(result.closedTrades, 1);
  assert.equal(result.tp1Partials, 1);
  assert.equal(result.stopClosures, 1);
  assert.equal(result.trades[0].tp1Hit, true);
  assert.equal(result.trades[0].status, "ضرب الوقف SL ❌");
  assert.ok(Number.isFinite(result.trades[0].netPnl));
});

test("does not count an open end-of-window position as a closed win or loss", () => {
  const rows = candles(52, { 51: { high: 100.5, low: 99.5, close: 100.25 } });
  let calls = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    getSignal: () => calls++ === 0 ? longSignal : null,
  });
  assert.equal(result.openAtEnd, 1);
  assert.equal(result.closedTrades, 0);
  assert.equal(result.closedNetPnl, 0);
  assert.equal(result.openPnl, result.trades[0].netPnl);
  assert.equal(result.netPnl, result.openPnl);
  assert.equal(result.winRate, null);
  assert.equal(result.profitFactor, 0);
  assert.equal(result.trades[0].status, "مفتوحة عند نهاية الاختبار");
});

test("charges historical funding only after the position has opened", () => {
  const rows = candles(53, {
    51: { high: 100.5, low: 99.5, close: 100 },
    52: { high: 100.5, low: 99.5, close: 100 },
  });
  let calls = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    fundingEvents: [
      { time: rows[50].time, rate: 0.001, markPrice: 100 },
      { time: rows[52].time, rate: 0.001, markPrice: 100 },
    ],
    getSignal: () => calls++ === 0 ? longSignal : null,
  });
  assert.equal(result.fundingNetPnl, result.trades[0].fundingPnl);
  assert.ok(result.fundingNetPnl < 0);
});

test("scores a confirmed rejection at a flipped support now acting as resistance", () => {
  const evidence = resolveLevelEvidence({
    priceBelowSupport: true,
    priceAboveResistance: false,
    nearSupport: false,
    nearResistance: true,
    supportBounce: false,
    resistanceRejection: true,
    supportSweep: false,
    resistanceSweep: true,
  });
  assert.equal(evidence.support, false);
  assert.equal(evidence.resistance, true);
  assert.equal(evidence.resistanceSweep, true);
});

test("does not mix resistance evidence into a support-side sweep", () => {
  const evidence = resolveLevelEvidence({
    priceBelowSupport: true,
    priceAboveResistance: false,
    nearSupport: true,
    nearResistance: true,
    supportBounce: false,
    resistanceRejection: false,
    supportSweep: true,
    resistanceSweep: false,
  });
  assert.equal(evidence.support, true);
  assert.equal(evidence.resistance, false);
  assert.equal(evidence.supportSweep, true);
  assert.equal(evidence.resistanceSweep, false);
});

test("scores a confirmed bounce at a flipped resistance now acting as support", () => {
  const evidence = resolveLevelEvidence({
    priceBelowSupport: false,
    priceAboveResistance: true,
    nearSupport: true,
    nearResistance: true,
    supportBounce: true,
    resistanceRejection: false,
    supportSweep: true,
    resistanceSweep: false,
  });
  assert.equal(evidence.support, true);
  assert.equal(evidence.resistance, false);
  assert.equal(evidence.supportSweep, true);
  assert.equal(evidence.resistanceSweep, false);
});

test("does not award directional evidence for proximity without a confirmed reaction", () => {
  const evidence = resolveLevelEvidence({
    priceBelowSupport: false,
    priceAboveResistance: false,
    nearSupport: true,
    nearResistance: true,
    supportBounce: false,
    resistanceRejection: false,
    supportSweep: false,
    resistanceSweep: false,
  });
  assert.equal(evidence.support, false);
  assert.equal(evidence.resistance, false);
});

test("keeps normal support and resistance evidence inside the range", () => {
  const evidence = resolveLevelEvidence({
    priceBelowSupport: false,
    priceAboveResistance: false,
    nearSupport: true,
    nearResistance: true,
    supportBounce: true,
    resistanceRejection: true,
    supportSweep: true,
    resistanceSweep: true,
  });
  assert.equal(evidence.support, true);
  assert.equal(evidence.resistance, true);
  assert.equal(evidence.supportSweep, true);
  assert.equal(evidence.resistanceSweep, true);
});

test("unsigned feature importance and OI delta sign do not change LONG/SHORT scores", () => {
  const makeCandles = (count: number, intervalMs: number): C[] =>
    Array.from({ length: count }, (_, i) => {
      const close = 100 + i * 0.025 + Math.sin(i / 7) * 1.8;
      const open = i === 0 ? close - 0.1 : 100 + (i - 1) * 0.025 + Math.sin((i - 1) / 7) * 1.8;
      return {
        time: i * intervalMs,
        closeTime: (i + 1) * intervalMs - 1,
        open,
        high: Math.max(open, close) + 0.45,
        low: Math.min(open, close) - 0.45,
        close,
        volume: 100 + (i % 9) * 7,
      };
    });
  const marketCandles = {
    "5m": makeCandles(240, 5 * 60_000),
    "15m": makeCandles(240, 15 * 60_000),
    "1h": makeCandles(240, 60 * 60_000),
    "4h": makeCandles(240, 4 * 60 * 60_000),
  };
  const candles = marketCandles["15m"];
  const last = candles[candles.length - 1];
  const data = (oiDelta: number | null): Data => ({
    price: last.close,
    mark: last.close,
    funding: 0,
    oi: 10_000,
    oiDelta,
    candles,
    chartCandles: [],
    marketCandles,
    volumeAverage15m: 100,
    trend1h: { ema20: 105, ema50: 104, direction: "صاعد" },
    trend4h: { ema20: 105, ema50: 104, direction: "صاعد" },
    updated: last.closeTime + 1,
  });
  const tracker = (): BreakTracker => ({
    frame: "15m",
    level: null,
    type: null,
    status: null,
    remaining: 0,
    lastCandleTime: 0,
    detail: "",
    impactLong: 0,
    impactShort: 0,
  });
  const weights = {
    symbol: "BTCUSDT",
    timeframe: "15m",
    weights: { dist_ema_200: 1 },
    feature_stats: { dist_ema_200: { mean: 0, std: 0.01 } },
  };
  const asOfTime = last.closeTime + 1;
  const risingOi = analyze(data(25), "15m", tracker(), null, "not loaded", "balanced", asOfTime, true);
  const fallingOiAndUnsignedWeights = analyze(data(-25), "15m", tracker(), weights, "loaded", "balanced", asOfTime, true);

  assert.equal(risingOi.longScore, fallingOiAndUnsignedWeights.longScore);
  assert.equal(risingOi.shortScore, fallingOiAndUnsignedWeights.shortScore);
  assert.equal(risingOi.finalSignalMetrics.flowBreakPct, fallingOiAndUnsignedWeights.finalSignalMetrics.flowBreakPct);
  assert.equal(fallingOiAndUnsignedWeights.trainedWeightBias, 0);
  assert.equal(fallingOiAndUnsignedWeights.trainedWeightAdjustment, 0);
});


test("detects a closed support break from original pivot identity even after price moves below it", () => {
  const levels = [
    { price: 98, side: "support" as const },
    { price: 102, side: "resistance" as const },
  ];
  assert.deepEqual(findCrossedLevel(levels, 100, 97), {
    type: "BROKEN_SUPPORT",
    level: 98,
  });
});

test("detects a closed resistance breakout from original pivot identity even after price moves above it", () => {
  const levels = [
    { price: 98, side: "support" as const },
    { price: 102, side: "resistance" as const },
  ];
  assert.deepEqual(findCrossedLevel(levels, 100, 103), {
    type: "BROKEN_RESISTANCE",
    level: 102,
  });
});

test("detects an intrabar breach without mislabeling it as a closed break", () => {
  const levels = [
    { price: 98, side: "support" as const },
    { price: 102, side: "resistance" as const },
  ];
  assert.deepEqual(findCrossedLevel(levels, 98.5, 97.5), {
    type: "BROKEN_SUPPORT",
    level: 98,
  });
  assert.equal(findCrossedLevel(levels, 97.5, 97.2), null);
  assert.equal(findCrossedLevel(levels, 103, 104), null);
});

test("uses the pattern signal candle volume, not the later confirmation candle volume", () => {
  const base: C[] = Array.from({ length: 20 }, (_, i) => ({
    time: i * 900_000,
    closeTime: (i + 1) * 900_000 - 1,
    open: 100,
    high: 100.2,
    low: 99.8,
    close: 100,
    volume: 100,
  }));
  const buildPatternCandles = (signalVolume: number, confirmationVolume: number): C[] => [
    ...base,
    {
      time: 20 * 900_000,
      closeTime: 21 * 900_000 - 1,
      open: 101,
      high: 101.2,
      low: 99.8,
      close: 100,
      volume: 100,
    },
    {
      time: 21 * 900_000,
      closeTime: 22 * 900_000 - 1,
      open: 99.8,
      high: 101.6,
      low: 99.7,
      close: 101.4,
      volume: signalVolume,
    },
    {
      time: 22 * 900_000,
      closeTime: 23 * 900_000 - 1,
      open: 101.4,
      high: 102,
      low: 101.2,
      close: 101.8,
      volume: confirmationVolume,
    },
  ];
  const context = {
    support: 100,
    resistance: 105,
    nearSupport: true,
    nearResistance: false,
    sweepLow: false,
    sweepHigh: false,
    atr: 1,
  };
  const highSignalVolume = pattern(buildPatternCandles(200, 20), context);
  const lowSignalVolume = pattern(buildPatternCandles(20, 200), context);

  assert.equal(highSignalVolume.name, "Bullish Engulfing");
  assert.equal(highSignalVolume.status, "confirmed");
  assert.equal(highSignalVolume.volumeConfirmed, true);
  assert.equal(highSignalVolume.score, 9);

  assert.equal(lowSignalVolume.name, "Bullish Engulfing");
  assert.equal(lowSignalVolume.status, "confirmed");
  assert.equal(lowSignalVolume.volumeConfirmed, false);
  assert.equal(lowSignalVolume.score, 9 * 0.65);
});


test("builds LONG and SHORT trade plans from the same directional S/R geometry", () => {
  const long = buildSharedTradeLevels({
    direction: "LONG", entry: 100, atr: 1, support: 99.5, resistance: 104,
  });
  assert.equal(long.valid, true);
  assert.ok(long.stopLoss < long.entry);
  assert.ok(long.takeProfit1 > long.entry);
  assert.ok(long.takeProfit2 > long.takeProfit1);
  assert.ok(long.rewardRiskRatio >= 1.5);

  const short = buildSharedTradeLevels({
    direction: "SHORT", entry: 100, atr: 1, support: 96, resistance: 100.5,
  });
  assert.equal(short.valid, true);
  assert.ok(short.stopLoss > short.entry);
  assert.ok(short.takeProfit1 < short.entry);
  assert.ok(short.takeProfit2 < short.takeProfit1);
  assert.ok(short.rewardRiskRatio >= 1.5);
});

test("rejects LONG and SHORT plans when the nearest opposing zone leaves insufficient net reward", () => {
  const long = buildSharedTradeLevels({
    direction: "LONG", entry: 100, atr: 1, support: 99.5, resistance: 101,
  });
  const short = buildSharedTradeLevels({
    direction: "SHORT", entry: 100, atr: 1, support: 99, resistance: 100.5,
  });
  assert.equal(long.valid, false);
  assert.equal(short.valid, false);
  assert.match(long.reason, /الحد الأدنى للعائد/);
  assert.match(short.reason, /الحد الأدنى للعائد/);
});


test("rejects stale breakout entries after price extends away from the broken level", () => {
  assert.equal(isFreshBreakEntry(101, 100, "LONG", 1.5), true);
  assert.equal(isFreshBreakEntry(103, 100, "LONG", 1.5), false);
  assert.equal(isFreshBreakEntry(99, 100, "SHORT", 1.5), true);
  assert.equal(isFreshBreakEntry(97, 100, "SHORT", 1.5), false);
  assert.equal(isFreshBreakEntry(100, 100, "LONG", 1.5), false);
  assert.equal(isFreshBreakEntry(101, 100, "SHORT", 1.5), false);
});

test("blocks stale LONG/SHORT level reactions after price has moved away", () => {
  const maxDistance = 25;
  assert.equal(isPriceNearLevel(10010, 10000, maxDistance), true);
  assert.equal(isPriceNearLevel(10040, 10000, maxDistance), false);
  assert.equal(isPriceNearLevel(9990, 10000, maxDistance), true);
  assert.equal(isPriceNearLevel(9960, 10000, maxDistance), false);
});

test("does not treat invalid or negative proximity bounds as a fresh level reaction", () => {
  assert.equal(isPriceNearLevel(Number.NaN, 100, 2), false);
  assert.equal(isPriceNearLevel(100, Number.NaN, 2), false);
  assert.equal(isPriceNearLevel(100, 100, -1), false);
});


test("ignores future market, funding and OI observations when producing a closed historical decision", () => {
  const interval = {
    "5m": 5 * 60_000,
    "15m": 15 * 60_000,
    "1h": 60 * 60_000,
    "4h": 4 * 60 * 60_000,
  } as const;
  const anchor = 50 * interval["4h"];
  const makeRows = (count: number, step: number, start = 0): C[] =>
    Array.from({ length: count }, (_, i) => {
      const close = 100 + Math.sin(i / 9) * 1.2 + i * 0.0001;
      const open = close - 0.08;
      return {
        time: start + i * step,
        closeTime: start + (i + 1) * step - 1,
        open,
        high: Math.max(open, close) + 0.5,
        low: Math.min(open, close) - 0.5,
        close,
        volume: 100 + (i % 7) * 5,
      };
    });

  const history = makeRows(240, interval["15m"], anchor);
  const last = history[history.length - 1];
  const asOfTime = last.closeTime + 1;
  const baseMarket = {
    "5m": makeRows(Math.floor(asOfTime / interval["5m"]) + 1, interval["5m"]),
    "15m": [...history, ...makeRows(1, interval["15m"], asOfTime)],
    "1h": makeRows(Math.floor(asOfTime / interval["1h"]) + 1, interval["1h"]),
    "4h": makeRows(Math.floor(asOfTime / interval["4h"]) + 1, interval["4h"]),
  };
  const mutateFuture = (rows: readonly C[]): C[] => rows.map(row =>
    row.time >= asOfTime
      ? {
          ...row,
          open: row.open * 4,
          high: row.high * 4,
          low: row.low * 4,
          close: row.close * 4,
          volume: row.volume * 100,
        }
      : row
  );
  const changedMarket = {
    "5m": mutateFuture(baseMarket["5m"]),
    "15m": mutateFuture(baseMarket["15m"]),
    "1h": mutateFuture(baseMarket["1h"]),
    "4h": mutateFuture(baseMarket["4h"]),
  };

  const run = (marketCandles: typeof baseMarket, futureFundingRate: number, futureOiValue: number) => {
    let diagnostic: unknown = null;
    const provider = createInstantHistoricalSignalProvider({
      marketCandles,
      funding: [{ time: asOfTime + 1, rate: futureFundingRate }],
      openInterest: [{ time: asOfTime + 1, value: futureOiValue }],
      oiMode: "5m",
      mode: "balanced",
      frame: "15m",
      onDecision: value => { diagnostic = value; },
    });
    const signal = provider(history, last.close);
    return { signal, diagnostic };
  };

  const baseline = run(baseMarket, 0.001, 10_000);
  const futureChanged = run(changedMarket, -0.05, 9_000_000);

  assert.ok(baseline.diagnostic);
  assert.deepEqual(futureChanged, baseline);
});

test("mirrored bullish and bearish engulfing patterns receive symmetric confirmation and scores", () => {
  const interval = 15 * 60_000;
  const base: C[] = Array.from({ length: 20 }, (_, i) => ({
    time: i * interval,
    closeTime: (i + 1) * interval - 1,
    open: 100,
    high: 100.2,
    low: 99.8,
    close: 100,
    volume: 100,
  }));
  const bullish: C[] = [
    ...base,
    { time: 20 * interval, closeTime: 21 * interval - 1, open: 101, high: 101.2, low: 99.8, close: 100, volume: 100 },
    { time: 21 * interval, closeTime: 22 * interval - 1, open: 99.8, high: 101.6, low: 99.7, close: 101.4, volume: 150 },
    { time: 22 * interval, closeTime: 23 * interval - 1, open: 101.4, high: 102, low: 101.2, close: 101.8, volume: 120 },
  ];
  const mirrorPrice = (price: number) => 200 - price;
  const bearish = bullish.map(candle => ({
    ...candle,
    open: mirrorPrice(candle.open),
    high: mirrorPrice(candle.low),
    low: mirrorPrice(candle.high),
    close: mirrorPrice(candle.close),
  }));
  const bullishPattern = pattern(bullish, {
    support: 100, resistance: 105, nearSupport: true, nearResistance: false,
    sweepLow: false, sweepHigh: false, atr: 1,
  });
  const bearishPattern = pattern(bearish, {
    support: 95, resistance: 100, nearSupport: false, nearResistance: true,
    sweepLow: false, sweepHigh: false, atr: 1,
  });

  assert.equal(bullishPattern.name, "Bullish Engulfing");
  assert.equal(bearishPattern.name, "Bearish Engulfing");
  assert.equal(bullishPattern.status, "confirmed");
  assert.equal(bearishPattern.status, "confirmed");
  assert.equal(bullishPattern.score, bearishPattern.score);
  assert.equal(bullishPattern.volumeConfirmed, bearishPattern.volumeConfirmed);
});

test("full strategy scores mirror between LONG and SHORT on reflected market data", () => {
  const makeCandles = (count: number, intervalMs: number): C[] =>
    Array.from({ length: count }, (_, i) => {
      const close = 100 + i * 0.025 + Math.sin(i / 7) * 1.8;
      const open = i === 0 ? close - 0.1 : 100 + (i - 1) * 0.025 + Math.sin((i - 1) / 7) * 1.8;
      return {
        time: i * intervalMs,
        closeTime: (i + 1) * intervalMs - 1,
        open,
        high: Math.max(open, close) + 0.45,
        low: Math.min(open, close) - 0.45,
        close,
        volume: 100 + (i % 9) * 7,
      };
    });
  const baseMarket = {
    "5m": makeCandles(240, 5 * 60_000),
    "15m": makeCandles(240, 15 * 60_000),
    "1h": makeCandles(240, 60 * 60_000),
    "4h": makeCandles(240, 4 * 60 * 60_000),
  };
  const reflectPrice = (price: number) => 200 - price;
  const reflectCandles = (rows: C[]): C[] => rows.map(candle => ({
    ...candle,
    open: reflectPrice(candle.open),
    high: reflectPrice(candle.low),
    low: reflectPrice(candle.high),
    close: reflectPrice(candle.close),
  }));
  const mirroredMarket = {
    "5m": reflectCandles(baseMarket["5m"]),
    "15m": reflectCandles(baseMarket["15m"]),
    "1h": reflectCandles(baseMarket["1h"]),
    "4h": reflectCandles(baseMarket["4h"]),
  };
  const last = baseMarket["15m"][baseMarket["15m"].length - 1];
  const mirroredLast = mirroredMarket["15m"][mirroredMarket["15m"].length - 1];
  const makeData = (marketCandles: typeof baseMarket, mirrored: boolean): Data => ({
    price: mirrored ? reflectPrice(last.close) : last.close,
    mark: mirrored ? reflectPrice(last.close) : last.close,
    funding: mirrored ? -0.0002 : 0.0002,
    oi: 10_000,
    oiDelta: mirrored ? -25 : 25,
    candles: marketCandles["15m"],
    chartCandles: [],
    marketCandles,
    volumeAverage15m: 100,
    trend1h: mirrored
      ? { ema20: 95, ema50: 96, direction: "هابط" }
      : { ema20: 105, ema50: 104, direction: "صاعد" },
    trend4h: mirrored
      ? { ema20: 95, ema50: 96, direction: "هابط" }
      : { ema20: 105, ema50: 104, direction: "صاعد" },
    updated: mirrored ? mirroredLast.closeTime + 1 : last.closeTime + 1,
  });
  const tracker = (): BreakTracker => ({
    frame: "15m",
    level: null,
    type: null,
    status: null,
    remaining: 0,
    lastCandleTime: 0,
    detail: "",
    impactLong: 0,
    impactShort: 0,
  });
  const asOfTime = last.closeTime + 1;
  const normal = analyze(makeData(baseMarket, false), "15m", tracker(), null, "not loaded", "balanced", asOfTime, true);
  const mirrored = analyze(makeData(mirroredMarket, true), "15m", tracker(), null, "not loaded", "balanced", asOfTime, true);

  assert.equal(normal.longScore, mirrored.shortScore, "LONG score must equal reflected SHORT score");
  assert.equal(normal.shortScore, mirrored.longScore, "SHORT score must equal reflected LONG score");
});



test("LONG and SHORT scores remain symmetric across rising, falling, and neutral mirrored markets", () => {
  const makeCandles = (count: number, intervalMs: number, slope: number): C[] =>
    Array.from({ length: count }, (_, i) => {
      const close = 100 + i * slope + Math.sin(i / 7) * 1.8;
      const previous = 100 + Math.max(0, i - 1) * slope + Math.sin(Math.max(0, i - 1) / 7) * 1.8;
      const open = i === 0 ? close - slope : previous;
      return {
        time: i * intervalMs,
        closeTime: (i + 1) * intervalMs - 1,
        open,
        high: Math.max(open, close) + 0.45,
        low: Math.min(open, close) - 0.45,
        close,
        volume: 100 + (i % 9) * 7,
      };
    });
  const reflectPrice = (price: number) => 300 - price;
  const reflect = (rows: C[]): C[] => rows.map(c => ({
    ...c,
    open: reflectPrice(c.open),
    high: reflectPrice(c.low),
    low: reflectPrice(c.high),
    close: reflectPrice(c.close),
  }));
  const reverseTrend = (direction: "صاعد" | "هابط" | "محايد") =>
    direction === "صاعد" ? "هابط" : direction === "هابط" ? "صاعد" : "محايد";
  const tracker = (): BreakTracker => ({
    frame: "15m", level: null, type: null, status: null, remaining: 0,
    lastCandleTime: 0, detail: "", impactLong: 0, impactShort: 0,
  });

  for (const slope of [-0.025, 0, 0.025]) {
    const baseMarket = {
      "5m": makeCandles(240, 5 * 60_000, slope),
      "15m": makeCandles(240, 15 * 60_000, slope),
      "1h": makeCandles(240, 60 * 60_000, slope),
      "4h": makeCandles(240, 4 * 60 * 60_000, slope),
    };
    const mirroredMarket = {
      "5m": reflect(baseMarket["5m"]),
      "15m": reflect(baseMarket["15m"]),
      "1h": reflect(baseMarket["1h"]),
      "4h": reflect(baseMarket["4h"]),
    };
    const last = baseMarket["15m"][baseMarket["15m"].length - 1];
    const direction = slope > 0 ? "صاعد" : slope < 0 ? "هابط" : "محايد";
    const ema20 = direction === "صاعد" ? 105 : direction === "هابط" ? 95 : 100;
    const ema50 = direction === "صاعد" ? 104 : direction === "هابط" ? 96 : 100;
    const makeData = (inverted: boolean): Data => {
      const marketCandles = inverted ? mirroredMarket : baseMarket;
      const candles = marketCandles["15m"];
      const current = candles[candles.length - 1];
      const trend = inverted ? reverseTrend(direction) : direction;
      const mirrored = inverted;
      return {
        price: current.close,
        mark: current.close,
        funding: mirrored ? -0.0001 : 0.0001,
        oi: 10_000,
        oiDelta: mirrored ? -25 : 25,
        candles,
        chartCandles: [],
        marketCandles,
        volumeAverage15m: 100,
        trend1h: { ema20: mirrored ? reflectPrice(ema20) : ema20, ema50: mirrored ? reflectPrice(ema50) : ema50, direction: trend },
        trend4h: { ema20: mirrored ? reflectPrice(ema20) : ema20, ema50: mirrored ? reflectPrice(ema50) : ema50, direction: trend },
        updated: current.closeTime + 1,
      };
    };
    const asOfTime = last.closeTime + 1;
    const normal = analyze(makeData(false), "15m", tracker(), null, "not loaded", "balanced", asOfTime, true);
    const inverted = analyze(makeData(true), "15m", tracker(), null, "not loaded", "balanced", asOfTime, true);

    assert.equal(normal.longScore, inverted.shortScore, `LONG/SHORT mismatch for slope ${slope}`);
    assert.equal(normal.shortScore, inverted.longScore, `SHORT/LONG mismatch for slope ${slope}`);
  }
});

test("measures 20-candle compression independently from support/resistance width", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    time: i, closeTime: i + 1, open: 100, high: 101 + (i % 2) * 0.5,
    low: 99 - (i % 2) * 0.5, close: 100, volume: 10,
  }));
  const measured = measureCandleCompression(rows, 4, 20);
  assert.equal(measured.sampleSize, 20);
  assert.equal(measured.windowRange, 3);
  assert.equal(measured.averageCandleRange, 2.5);
  assert.equal(measured.windowRangeAtr, 0.75);
  assert.equal(measured.averageCandleRangeAtr, 0.625);
  assert.equal(measureCandleCompression(rows.slice(0, 5), 0, 20).windowRangeAtr, null);
  assert.equal(measureCandleCompression([], 4, 20).sampleSize, 0);
});


test("reports closed-trade performance separately by side and setup without counting open positions", () => {
  const rows = candles(56, {
    // The entry executes at candle 51 open. Candle 52 reaches TP1;
    // candle 53 then reaches the stop after the partial target.
    52: { high: 101.5, low: 99.5, close: 101.2 },
    53: { high: 101.5, low: 98.5, close: 100 },
    // The SHORT executes at candle 54 open; both boundaries are crossed,
    // and the simulator conservatively prioritizes the stop.
    54: { high: 102.5, low: 98.5, close: 100 },
  });
  let calls = 0;
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    maxHoldingCandles: 3,
    getSignal: () => {
      calls += 1;
      if (calls === 1) return { ...longSignal, setup: "reversal" };
      if (calls === 2) return {
        side: "SHORT", stopLoss: 101, takeProfit1: 99, takeProfit2: 98,
        riskPercent: 0.5, setup: "breakout",
      };
      if (calls === 3) return { ...longSignal, setup: "trend" };
      return null;
    },
  });
  assert.equal(result.openAtEnd, 1);
  assert.equal(result.trades.length, 3);
  assert.equal(result.performanceBySide.LONG.trades, 1);
  assert.equal(result.performanceBySide.SHORT.trades, 1);
  assert.equal(result.performanceBySetup.reversal.trades, 1);
  assert.equal(result.performanceBySetup.breakout.trades, 1);
  assert.equal(result.performanceBySide.LONG.stopRate, 100);
  assert.equal(result.performanceBySide.SHORT.stopRate, 100);
  assert.equal(result.performanceBySide.LONG.tp1Rate, 100);
  assert.equal(result.performanceBySetup.trend.trades, 0);
  assert.equal(result.performanceBySetup.trend.netPnl, 0);
  assert.equal(result.performanceBySetup.trend.averageR, null);

  // The third LONG is still open at the end. Its marked PnL must not leak
  // into the closed-LONG net PnL or average-R subgroup statistics.
  const closedLong = result.trades.find(trade =>
    trade.side === "LONG" && trade.status !== "مفتوحة عند نهاية الاختبار"
  );
  assert.ok(closedLong);
  assert.equal(result.performanceBySide.LONG.netPnl, closedLong.netPnl);
  assert.equal(result.performanceBySide.LONG.averageR, closedLong.returnOnRisk);
});


test("deducts entry/exit fees and applies funding cashflow to an open position", () => {
  const rows = candles(53, {
    52: { high: 102.5, low: 99.5, close: 102.2 },
  });
  const entry = rows[51].open;
  const qty = 50 / (Math.abs(entry - 99) + (entry + 99) * 0.001);
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    fundingEvents: [{ time: rows[52].time, rate: 0.001, markPrice: 100 }],
    getSignal: (() => {
      let emitted = false;
      return () => {
        if (emitted) return null;
        emitted = true;
        return longSignal;
      };
    })(),
  });
  const trade = result.trades[0];
  const expectedFunding = -100 * qty * 0.001;
  const expectedFees = (entry + 101) * (qty * 0.5) * 0.001 +
    (entry + 102) * (qty * 0.5) * 0.001;
  const expectedGross = (101 - entry) * (qty * 0.5) +
    (102 - entry) * (qty * 0.5);

  assert.equal(result.feeRatePerSide, 0.001);
  assert.equal(result.fundingNetPnl, trade.fundingPnl);
  assert.ok(Math.abs(trade.fundingPnl - expectedFunding) < 1e-8);
  assert.ok(Math.abs(trade.netPnl - (expectedGross - expectedFees + expectedFunding)) < 1e-8);
  assert.ok(trade.netPnl < expectedGross);
});


test("charges fees on both partial exits and preserves funding when TP1 is followed by a stop", () => {
  const rows = candles(54, {
    52: { high: 101.5, low: 99.5, close: 101.2 },
    53: { high: 101.5, low: 98.5, close: 100 },
  });
  const entry = rows[51].open;
  const qty = 50 / (Math.abs(entry - 99) + (entry + 99) * 0.001);
  const result = runHistoricalBacktest({
    candles: rows,
    capital: 10_000,
    minWarmupCandles: 50,
    maxHoldingCandles: 10,
    fundingEvents: [{ time: rows[52].time, rate: 0.001, markPrice: 100 }],
    getSignal: (() => {
      let emitted = false;
      return () => {
        if (emitted) return null;
        emitted = true;
        return longSignal;
      };
    })(),
  });

  const trade = result.trades[0];
  const halfQty = qty * 0.5;
  const expectedGross = (101 - entry) * halfQty + (99 - entry) * halfQty;
  const expectedFees = (entry + 101) * halfQty * 0.001 +
    (entry + 99) * halfQty * 0.001;
  const expectedFunding = -100 * qty * 0.001;

  assert.equal(trade.status, "ضرب الوقف SL ❌");
  assert.equal(trade.tp1Hit, true);
  assert.equal(result.closedTrades, 1);
  assert.ok(Math.abs(trade.fundingPnl - expectedFunding) < 1e-8);
  assert.ok(Math.abs(trade.netPnl - (expectedGross - expectedFees + expectedFunding)) < 1e-8);
});
