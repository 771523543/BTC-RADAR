import test from "node:test";
import assert from "node:assert/strict";
import { runHistoricalBacktest, type BacktestCandle, type BacktestSignal } from "./backtest";
import { resolveLevelEvidence } from "./strategy-engine";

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

test("blocks resistance rejection and resistance sweep evidence below support", () => {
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
  assert.equal(evidence.resistance, false);
  assert.equal(evidence.resistanceSweep, false);
});

test("allows only a support sweep as directional level evidence below support", () => {
  const evidence = resolveLevelEvidence({
    priceBelowSupport: true,
    priceAboveResistance: false,
    nearSupport: true,
    nearResistance: true,
    supportBounce: true,
    resistanceRejection: true,
    supportSweep: true,
    resistanceSweep: true,
  });
  assert.equal(evidence.support, true);
  assert.equal(evidence.resistance, false);
  assert.equal(evidence.supportSweep, true);
  assert.equal(evidence.resistanceSweep, false);
});

test("blocks support-side evidence above resistance except a resistance sweep", () => {
  const evidence = resolveLevelEvidence({
    priceBelowSupport: false,
    priceAboveResistance: true,
    nearSupport: true,
    nearResistance: true,
    supportBounce: true,
    resistanceRejection: true,
    supportSweep: true,
    resistanceSweep: true,
  });
  assert.equal(evidence.support, false);
  assert.equal(evidence.resistance, true);
  assert.equal(evidence.supportSweep, false);
  assert.equal(evidence.resistanceSweep, true);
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
