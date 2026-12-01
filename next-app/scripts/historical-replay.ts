import { readFile } from "node:fs/promises";
import type { HistoricalDataset } from "../lib/historical-data";
import { runInstantHistoricalBacktest } from "../lib/historical-strategy";
import type { TrainedWeights } from "../lib/strategy-engine";
import type { TradingMode } from "../lib/market";

async function main() {
const days = Number(process.env.BACKTEST_DAYS ?? 30);
const capital = Number(process.env.BACKTEST_CAPITAL ?? 10_000);
const mode = (process.env.BACKTEST_MODE ?? "balanced") as TradingMode;

if (!["conservative", "balanced", "scalper"].includes(mode)) {
  throw new Error("BACKTEST_MODE must be conservative, balanced, or scalper.");
}

const weightsText = await readFile(new URL("../../btc-weights.json", import.meta.url), "utf8");
const weights = JSON.parse(weightsText) as TrainedWeights;
if (weights.symbol !== "BTCUSDT" || weights.timeframe !== "15m" || !weights.weights || !weights.feature_stats) {
  throw new Error("btc-weights.json does not contain a valid BTCUSDT 15m model.");
}

console.log("Loading the downloaded official Binance USDⓈ-M Futures archive dataset...");
const dataset = JSON.parse(await readFile(new URL("../historical-dataset.json", import.meta.url), "utf8")) as HistoricalDataset;
console.log("Running the production Instant decision engine in walk-forward mode...");

const result = runInstantHistoricalBacktest({
  marketCandles: dataset.marketCandles,
  funding: dataset.funding,
  openInterest: dataset.openInterest,
  oiMode: "none",
  weights,
  mode,
  frame: "15m",
  capital,
  minWarmupCandles: 240,
  maxHoldingCandles: 96,
});

const closed = result.trades.filter(t => t.status !== "مفتوحة عند نهاية الاختبار");
const sideSummary = (side: "LONG" | "SHORT") => {
  const rows = closed.filter(t => t.side === side);
  const wins = rows.filter(t => t.netPnl > 0);
  const grossProfit = wins.reduce((sum, t) => sum + t.netPnl, 0);
  const grossLoss = Math.abs(rows.filter(t => t.netPnl <= 0).reduce((sum, t) => sum + t.netPnl, 0));
  return {
    closedTrades: rows.length,
    wins: wins.length,
    losses: rows.length - wins.length,
    winRatePercent: rows.length ? Number((wins.length / rows.length * 100).toFixed(2)) : null,
    netPnl: Number(rows.reduce((sum, t) => sum + t.netPnl, 0).toFixed(4)),
    profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(4)) : grossProfit > 0 ? null : 0,
  };
};

const report = {
  symbol: "BTCUSDT",
  timeframe: "15m",
  mode,
  capital,
  period: { start: new Date(dataset.startTime).toISOString(), end: new Date(dataset.endTime).toISOString(), days },
  dataCoverage: {
    candles5m: dataset.marketCandles["5m"].length,
    candles15m: dataset.marketCandles["15m"].length,
    candles1h: dataset.marketCandles["1h"].length,
    candles4hIncludingWarmup: dataset.marketCandles["4h"].length,
    fundingEvents: dataset.funding.length,
    openInterestSamples: dataset.openInterest.length,
  },
  model: { symbol: weights.symbol, timeframe: weights.timeframe, weightFeatures: Object.keys(weights.weights).length },
  warnings: dataset.warnings,
  overall: {
    closedTrades: result.closedTrades,
    openAtEnd: result.openAtEnd,
    evaluatedSignals: result.evaluatedSignals,
    skippedSignals: result.skippedSignals,
    netPnlIncludingOpenMark: Number(result.netPnl.toFixed(4)),
    winRatePercent: result.winRate === null ? null : Number(result.winRate.toFixed(2)),
    profitFactor: result.profitFactor === null ? null : Number(result.profitFactor.toFixed(4)),
    maxDrawdown: Number(result.maxDrawdown.toFixed(4)),
    averageR: result.averageR === null ? null : Number(result.averageR.toFixed(4)),
    fundingNetPnl: Number(result.fundingNetPnl.toFixed(4)),
    feeRatePerSide: result.feeRatePerSide,
  },
  bySide: { LONG: sideSummary("LONG"), SHORT: sideSummary("SHORT") },
  execution: {
    tp1Partials: result.tp1Partials,
    tp2Closures: result.tp2Closures,
    stopClosures: result.stopClosures,
    timeClosures: result.timeClosures,
    failedBreakouts: result.failedBreakouts,
  },
  note: "Historical simulation only. No live orders. Open positions are marked to market and excluded from closed-trade win rate and profit factor.",
};

console.log(JSON.stringify(report, null, 2));

}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
