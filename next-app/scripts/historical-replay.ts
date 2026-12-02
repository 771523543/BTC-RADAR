import { readFile } from "node:fs/promises";
import type { HistoricalDataset } from "../lib/historical-data";
import type { HistoricalDecisionDiagnostic } from "../lib/historical-strategy";
import type { BacktestTrade } from "../lib/backtest";
import { runInstantHistoricalBacktest } from "../lib/historical-strategy";
import type { TrainedWeights } from "../lib/strategy-engine";
import type { TradingMode } from "../lib/market";

async function main() {
  const days = Number(process.env.BACKTEST_DAYS ?? 30);
  const capital = Number(process.env.BACKTEST_CAPITAL ?? 10_000);
  const selectedMode = (process.env.BACKTEST_MODE ?? "balanced") as TradingMode;
  const compareModes = process.env.BACKTEST_COMPARE_MODES === "true";
  const modes: TradingMode[] = compareModes
    ? ["conservative", "balanced", "scalper"]
    : [selectedMode];

  if (!["conservative", "balanced", "scalper"].includes(selectedMode)) {
    throw new Error("BACKTEST_MODE must be conservative, balanced, or scalper.");
  }
  if (!Number.isFinite(capital) || capital <= 0) {
    throw new Error("BACKTEST_CAPITAL must be a positive finite number.");
  }

  const weightsText = await readFile(new URL("../../btc-weights.json", import.meta.url), "utf8");
  const weights = JSON.parse(weightsText) as TrainedWeights;
  if (weights.symbol !== "BTCUSDT" || weights.timeframe !== "15m" || !weights.weights || !weights.feature_stats) {
    throw new Error("btc-weights.json does not contain a valid BTCUSDT 15m model.");
  }

  console.log("Loading the downloaded official Binance USDⓈ-M Futures archive dataset...");
  const dataset = JSON.parse(await readFile(new URL("../historical-dataset.json", import.meta.url), "utf8")) as HistoricalDataset;
  const fundingFixtureText = await readFile(new URL("./data/funding-2026-11.json", import.meta.url), "utf8").catch(() => "[]");
  const fundingFixture = JSON.parse(fundingFixtureText) as HistoricalDataset["funding"];
  const inRangeFixture = fundingFixture.filter(event => event.time >= dataset.startTime && event.time < dataset.endTime);
  const fundingByTime = new Map([...dataset.funding, ...inRangeFixture].map(event => [event.time, event]));
  const funding = [...fundingByTime.values()].sort((a, b) => a.time - b.time);
  const warnings = dataset.warnings.filter(warning => !warning.startsWith("No funding events were available"));
  warnings.push(funding.length
    ? "Funding history merged from Binance archive and the dated Binance USD-M REST snapshot."
    : "Funding history unavailable for this window; funding PnL is zero.");
  console.log("Running production Instant engine walk-forward replays...");

  const sideSummary = (trades: BacktestTrade[], side: "LONG" | "SHORT") => {
    const rows = trades.filter(t => t.side === side && t.status !== "مفتوحة عند نهاية الاختبار");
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

  const runs = modes.map(mode => {
    const decisions: HistoricalDecisionDiagnostic[] = [];
    const replay = runInstantHistoricalBacktest({
      marketCandles: dataset.marketCandles,
      funding,
      openInterest: dataset.openInterest,
      oiMode: dataset.openInterest.length ? "5m" : "none",
      weights,
      mode,
      frame: "15m",
      capital,
      minWarmupCandles: 240,
      maxHoldingCandles: 96,
      onDecision: diagnostic => decisions.push(diagnostic),
    });
    const withoutSqueezeBlocker = runInstantHistoricalBacktest({
      marketCandles: dataset.marketCandles,
      funding,
      openInterest: dataset.openInterest,
      oiMode: dataset.openInterest.length ? "5m" : "none",
      weights,
      mode,
      frame: "15m",
      capital,
      minWarmupCandles: 240,
      maxHoldingCandles: 96,
      ignoreRangeSqueezeBlocker: true,
    });
    const withoutSqueezeClosed = withoutSqueezeBlocker.trades.filter(t => t.status !== "مفتوحة عند نهاية الاختبار");
    const closed = replay.trades.filter(t => t.status !== "مفتوحة عند نهاية الاختبار");
    const blockers = new Map<string, number>();
    for (const diagnostic of decisions) {
      if (diagnostic.decision !== "NO TRADE") continue;
      const blocker = diagnostic.reason.replace(/^NO TRADE — /, "").split(" · ")[0].split("؛")[0].trim();
      blockers.set(blocker, (blockers.get(blocker) ?? 0) + 1);
    }
    const activationScore = mode === "conservative" ? 70 : mode === "balanced" ? 60 : 55;
    const activationGap = mode === "conservative" ? 25 : mode === "balanced" ? 15 : 10;
    const eligibleCandidates = decisions.filter(d => {
      const longWins = d.longScore > d.shortScore;
      const shortWins = d.shortScore > d.longScore;
      return (longWins && d.longScore >= activationScore && d.gapPoints >= activationGap) ||
        (shortWins && d.shortScore >= activationScore && d.gapPoints >= activationGap);
    });
    const candidateBlockers = new Map<string, number>();
    for (const diagnostic of eligibleCandidates) {
      if (diagnostic.decision !== "NO TRADE") continue;
      const reason = diagnostic.reason.replace(/^NO TRADE — /, "").split(" · LONG خام ")[0];
      for (const blocker of reason.split("؛").map(x => x.trim()).filter(Boolean)) {
        candidateBlockers.set(blocker, (candidateBlockers.get(blocker) ?? 0) + 1);
      }
    }
    const summarizeCandidateGeometry = (rows: HistoricalDecisionDiagnostic[]) => {
      const ratios = rows.map(d => d.atr > 0 ? d.rangeWidth / d.atr : NaN).filter(Number.isFinite).sort((a, b) => a - b);
      const average = (values: number[]) => values.length
        ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3))
        : null;
      const median = ratios.length
        ? Number(((ratios[Math.floor((ratios.length - 1) / 2)] + ratios[Math.ceil((ratios.length - 1) / 2)]) / 2).toFixed(3))
        : null;
      const planRejections = rows.filter(d => d.tradePlanValid === false);
      const reasons = new Map<string, number>();
      for (const row of planRejections) {
        const reason = row.tradePlanReason ?? "سبب غير محدد";
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      }
      return {
        candidates: rows.length,
        rangeSqueezeCount: rows.filter(d => d.rangeSqueeze).length,
        lowLiquidityCount: rows.filter(d => d.lowLiquidity).length,
        validTradePlans: rows.filter(d => d.tradePlanValid === true).length,
        invalidTradePlans: planRejections.length,
        averageRangeWidthAtr: average(ratios),
        medianRangeWidthAtr: median,
        averageCandleWindowRangeAtr: average(rows.map(d => d.candleWindowRangeAtr ?? NaN).filter(Number.isFinite)),
        medianCandleWindowRangeAtr: (() => {
          const values = rows.map(d => d.candleWindowRangeAtr ?? NaN).filter(Number.isFinite).sort((a, b) => a - b);
          return values.length ? Number(((values[Math.floor((values.length - 1) / 2)] + values[Math.ceil((values.length - 1) / 2)]) / 2).toFixed(3)) : null;
        })(),
        averageSingleCandleRangeAtr: average(rows.map(d => d.averageCandleRangeAtr ?? NaN).filter(Number.isFinite)),
        medianSingleCandleRangeAtr: (() => {
          const values = rows.map(d => d.medianCandleRangeAtr ?? NaN).filter(Number.isFinite).sort((a, b) => a - b);
          return values.length ? Number(((values[Math.floor((values.length - 1) / 2)] + values[Math.ceil((values.length - 1) / 2)]) / 2).toFixed(3)) : null;
        })(),
        squeezeRowsWithCompressionSample: rows.filter(d => d.rangeSqueeze && d.candleCompressionSampleSize >= 20).length,
        averageEmaDistanceAtr: average(rows.map(d => d.emaDistanceAtr).filter(Number.isFinite)),
        averageRiskDistanceAtr: average(rows.filter(d => d.atr > 0).map(d => d.candidateRiskDistance / d.atr)),
        averageAvailableRewardAtr: average(rows.filter(d => d.atr > 0 && d.candidateAvailableReward !== null).map(d => (d.candidateAvailableReward as number) / d.atr)),
        averageCandidateRewardRisk: average(rows.map(d => d.candidateRewardRiskRatio)),
        candidatesBelowMinimumRewardRisk: rows.filter(d => d.candidateRewardRiskRatio > 0 && d.candidateRewardRiskRatio < 1.5).length,
        strongerOpposingPlansEvaluated: rows.filter(d => d.strongerOpposingPlanValid !== null).length,
        strongerOpposingPlansValid: rows.filter(d => d.strongerOpposingPlanValid === true).length,
        averageStrongerOpposingRewardRisk: average(rows.map(d => d.strongerOpposingRewardRiskRatio ?? NaN).filter(Number.isFinite)),
        nearestSupportScoreAverage: average(rows.map(d => d.supportLevelScore ?? NaN).filter(Number.isFinite)),
        nearestResistanceScoreAverage: average(rows.map(d => d.resistanceLevelScore ?? NaN).filter(Number.isFinite)),
        planRejectionReasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })),
      };
    };
    const eligibleCandidateGeometry = {
      LONG: summarizeCandidateGeometry(eligibleCandidates.filter(d => d.candidateSide === "LONG")),
      SHORT: summarizeCandidateGeometry(eligibleCandidates.filter(d => d.candidateSide === "SHORT")),
    };
    const directionalDiagnostics = {
      evaluatedDecisions: decisions.length,
      eligibleCandidatesBeforeNonScoreBlockers: eligibleCandidates.length,
      eligibleCandidatesActivated: eligibleCandidates.filter(d => d.decision !== "NO TRADE").length,
      entryTriggerDiagnostics: {
        candidatesWithAnyTrigger: eligibleCandidates.filter(d => d.candidateLevelReaction || d.candidateBreakConfirmed || d.candidateRetestConfirmed || d.candidatePatternConfirmed).length,
        noConfirmedTrigger: eligibleCandidates.filter(d => !d.candidateLevelReaction && !d.candidateBreakConfirmed && !d.candidateRetestConfirmed && !d.candidatePatternConfirmed).length,
        levelReaction: eligibleCandidates.filter(d => d.candidateLevelReaction).length,
        confirmedBreak: eligibleCandidates.filter(d => d.candidateBreakConfirmed).length,
        confirmedRetest: eligibleCandidates.filter(d => d.candidateRetestConfirmed).length,
        confirmedPattern: eligibleCandidates.filter(d => d.candidatePatternConfirmed).length,
        multiTriggerCandidates: eligibleCandidates.filter(d => [d.candidateLevelReaction, d.candidateBreakConfirmed, d.candidateRetestConfirmed, d.candidatePatternConfirmed].filter(Boolean).length > 1).length,
      },
      chopDiagnostics: {
        rangeSqueeze: eligibleCandidates.filter(d => d.rangeSqueeze).length,
        emaCompression: eligibleCandidates.filter(d => d.emaCompression).length,
        both: eligibleCandidates.filter(d => d.rangeSqueeze && d.emaCompression).length,
        emaOnly: eligibleCandidates.filter(d => !d.rangeSqueeze && d.emaCompression).length,
        rangeOnly: eligibleCandidates.filter(d => d.rangeSqueeze && !d.emaCompression).length,
        neither: eligibleCandidates.filter(d => !d.rangeSqueeze && !d.emaCompression).length,
        averageEmaGapPct: eligibleCandidates.some(d => Number.isFinite(d.emaGapPct))
          ? Number((eligibleCandidates.reduce((sum, d) => sum + (Number.isFinite(d.emaGapPct) ? d.emaGapPct : 0), 0) / eligibleCandidates.filter(d => Number.isFinite(d.emaGapPct)).length).toFixed(4))
          : null,
      },
      eligibleCandidatesBlockedByReason: [...candidateBlockers.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })),
      eligibleCandidateGeometry,
      longHigherScore: decisions.filter(d => d.longScore > d.shortScore).length,
      shortHigherOrTiedScore: decisions.filter(d => d.longScore <= d.shortScore).length,
      longEligible55Gap10: decisions.filter(d => d.longScore > d.shortScore && d.longScore >= 55 && d.gapPoints >= 10).length,
      longEligible60Gap15: decisions.filter(d => d.longScore > d.shortScore && d.longScore >= 60 && d.gapPoints >= 15).length,
      longEligible70Gap25: decisions.filter(d => d.longScore > d.shortScore && d.longScore >= 70 && d.gapPoints >= 25).length,
      shortEligible55Gap10: decisions.filter(d => d.shortScore > d.longScore && d.shortScore >= 55 && d.gapPoints >= 10).length,
      shortEligible60Gap15: decisions.filter(d => d.shortScore > d.longScore && d.shortScore >= 60 && d.gapPoints >= 15).length,
      shortEligible70Gap25: decisions.filter(d => d.shortScore > d.longScore && d.shortScore >= 70 && d.gapPoints >= 25).length,
      activatedLong: decisions.filter(d => d.decision === "LONG").length,
      activatedShort: decisions.filter(d => d.decision === "SHORT").length,
      noTrade: decisions.filter(d => d.decision === "NO TRADE").length,
      averageLongScore: decisions.length ? Number((decisions.reduce((sum, d) => sum + d.longScore, 0) / decisions.length).toFixed(2)) : null,
      averageShortScore: decisions.length ? Number((decisions.reduce((sum, d) => sum + d.shortScore, 0) / decisions.length).toFixed(2)) : null,
      scoreComponents: {
        averageLongPositive: decisions.length ? Number((decisions.reduce((sum, d) => sum + d.longPositive, 0) / decisions.length).toFixed(2)) : null,
        averageShortPositive: decisions.length ? Number((decisions.reduce((sum, d) => sum + d.shortPositive, 0) / decisions.length).toFixed(2)) : null,
        averageLongDeductions: decisions.length ? Number((decisions.reduce((sum, d) => sum + d.longDeductions, 0) / decisions.length).toFixed(2)) : null,
        averageShortDeductions: decisions.length ? Number((decisions.reduce((sum, d) => sum + d.shortDeductions, 0) / decisions.length).toFixed(2)) : null,
      },
      directionalCandidates: {
        longScoreAboveShort: decisions.filter(d => d.longScore > d.shortScore).length,
        shortScoreAboveLong: decisions.filter(d => d.shortScore > d.longScore).length,
        tiedScores: decisions.filter(d => d.shortScore === d.longScore).length,
        longAt60Gap15BeforeOtherBlockers: decisions.filter(d => d.longScore > d.shortScore && d.longScore >= 60 && d.gapPoints >= 15).length,
        shortAt60Gap15BeforeOtherBlockers: decisions.filter(d => d.shortScore > d.longScore && d.shortScore >= 60 && d.gapPoints >= 15).length,
      },
      overallTrend: {
        bullish: decisions.filter(d => d.overallTrend.includes("صاعد")).length,
        bearish: decisions.filter(d => d.overallTrend.includes("هابط")).length,
        neutral: decisions.filter(d => d.overallTrend.includes("محايد")).length,
      },
      trend1h: {
        bullish: decisions.filter(d => d.trend1h === "صاعد").length,
        bearish: decisions.filter(d => d.trend1h === "هابط").length,
        neutral: decisions.filter(d => d.trend1h === "محايد").length,
      },
      trend4h: {
        bullish: decisions.filter(d => d.trend4h === "صاعد").length,
        bearish: decisions.filter(d => d.trend4h === "هابط").length,
        neutral: decisions.filter(d => d.trend4h === "محايد").length,
      },
      byTrend1h: ["صاعد", "هابط", "محايد"].map(direction => {
        const rows = decisions.filter(d => d.trend1h === direction);
        return {
          direction,
          decisions: rows.length,
          longHigherScore: rows.filter(d => d.longScore > d.shortScore).length,
          activatedLong: rows.filter(d => d.decision === "LONG").length,
          activatedShort: rows.filter(d => d.decision === "SHORT").length,
          averageLongScore: rows.length ? Number((rows.reduce((sum, d) => sum + d.longScore, 0) / rows.length).toFixed(2)) : null,
          averageShortScore: rows.length ? Number((rows.reduce((sum, d) => sum + d.shortScore, 0) / rows.length).toFixed(2)) : null,
          averageLongPositive: rows.length ? Number((rows.reduce((sum, d) => sum + d.longPositive, 0) / rows.length).toFixed(2)) : null,
          averageShortPositive: rows.length ? Number((rows.reduce((sum, d) => sum + d.shortPositive, 0) / rows.length).toFixed(2)) : null,
          averageLongDeductions: rows.length ? Number((rows.reduce((sum, d) => sum + d.longDeductions, 0) / rows.length).toFixed(2)) : null,
          averageShortDeductions: rows.length ? Number((rows.reduce((sum, d) => sum + d.shortDeductions, 0) / rows.length).toFixed(2)) : null,
        };
      }),
      topNoTradeBlockers: [...blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([reason, count]) => ({ reason, count })),
    };
    const tradeSegment = (rows: BacktestTrade[]) => {
      const wins = rows.filter(t => t.netPnl > 0);
      const grossProfit = wins.reduce((sum, t) => sum + t.netPnl, 0);
      const grossLoss = Math.abs(rows.filter(t => t.netPnl <= 0).reduce((sum, t) => sum + t.netPnl, 0));
      return {
        trades: rows.length,
        wins: wins.length,
        losses: rows.length - wins.length,
        winRatePercent: rows.length ? Number((wins.length / rows.length * 100).toFixed(2)) : null,
        netPnl: Number(rows.reduce((sum, t) => sum + t.netPnl, 0).toFixed(4)),
        profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(4)) : grossProfit > 0 ? null : 0,
        averageScore: rows.length ? Number((rows.reduce((sum, t) => sum + (t.score ?? 0), 0) / rows.length).toFixed(2)) : null,
      };
    };
    const tradeQualitySegments = {
      bySetup: ["trend", "reversal", "breakout", "other"].map(setup => ({
        setup,
        ...tradeSegment(closed.filter(t => (t.setup ?? "other") === setup)),
      })),
      byScore: [
        { label: "55-64", min: 55, max: 64 },
        { label: "65-74", min: 65, max: 74 },
        { label: "75-84", min: 75, max: 84 },
        { label: "85+", min: 85, max: 100 },
      ].map(bucket => ({
        bucket: bucket.label,
        ...tradeSegment(closed.filter(t => (t.score ?? -1) >= bucket.min && (t.score ?? -1) <= bucket.max)),
      })),
      bySideAndSetup: (["LONG", "SHORT"] as const).flatMap(side =>
        ["trend", "reversal", "breakout", "other"].map(setup => ({
          side,
          setup,
          ...tradeSegment(closed.filter(t => t.side === side && (t.setup ?? "other") === setup)),
        }))
      ),
    };
    return {
      mode,
      counterfactualWithoutSqueezeBlocker: {
        closedTrades: withoutSqueezeBlocker.closedTrades,
        openAtEnd: withoutSqueezeBlocker.openAtEnd,
        netPnlIncludingOpenMark: Number(withoutSqueezeBlocker.netPnl.toFixed(4)),
        winRatePercent: withoutSqueezeBlocker.winRate === null ? null : Number(withoutSqueezeBlocker.winRate.toFixed(2)),
        profitFactor: withoutSqueezeBlocker.profitFactor === null ? null : Number(withoutSqueezeBlocker.profitFactor.toFixed(4)),
        maxDrawdown: Number(withoutSqueezeBlocker.maxDrawdown.toFixed(4)),
        longTrades: withoutSqueezeBlocker.longTrades,
        shortTrades: withoutSqueezeBlocker.shortTrades,
        stopClosures: withoutSqueezeBlocker.stopClosures,
        tp2Closures: withoutSqueezeBlocker.tp2Closures,
      },
      directionalDiagnostics,
      tradeQualitySegments,
      overall: {
        closedTrades: replay.closedTrades,
        openAtEnd: replay.openAtEnd,
        evaluatedSignals: replay.evaluatedSignals,
        skippedSignals: replay.skippedSignals,
        netPnlIncludingOpenMark: Number(replay.netPnl.toFixed(4)),
        winRatePercent: replay.winRate === null ? null : Number(replay.winRate.toFixed(2)),
        profitFactor: replay.profitFactor === null ? null : Number(replay.profitFactor.toFixed(4)),
        maxDrawdown: Number(replay.maxDrawdown.toFixed(4)),
        averageR: replay.averageR === null ? null : Number(replay.averageR.toFixed(4)),
        fundingNetPnl: Number(replay.fundingNetPnl.toFixed(4)),
        feeRatePerSide: replay.feeRatePerSide,
      },
      bySide: {
        LONG: sideSummary(replay.trades, "LONG"),
        SHORT: sideSummary(replay.trades, "SHORT"),
      },
      execution: {
        tp1Partials: replay.tp1Partials,
        tp2Closures: replay.tp2Closures,
        stopClosures: replay.stopClosures,
        timeClosures: replay.timeClosures,
        failedBreakouts: replay.failedBreakouts,
      },
      tradeLog: closed.map(t => ({
        id: t.id,
        side: t.side,
        openedAt: new Date(t.openedAt).toISOString(),
        entry: t.entry,
        stopLoss: t.sl,
        takeProfit1: t.tp1,
        takeProfit2: t.tp2,
        netPnl: Number(t.netPnl.toFixed(4)),
        returnOnRisk: Number(t.returnOnRisk.toFixed(4)),
        setup: t.setup,
        score: t.score ?? null,
        status: t.status,
      })),
    };
  });

  // Experimental only: compare the conservative engine with a stricter
  // score floor without changing the live engine or the production mode table.
  const scoreFloorReplay = runInstantHistoricalBacktest({
    marketCandles: dataset.marketCandles,
    funding,
    openInterest: dataset.openInterest,
    oiMode: dataset.openInterest.length ? "5m" : "none",
    weights,
    mode: "conservative",
    frame: "15m",
    capital,
    minWarmupCandles: 240,
    maxHoldingCandles: 96,
    minimumScoreOverride: 75,
  });
  const scoreFloorClosed = scoreFloorReplay.trades.filter(t => t.status !== "مفتوحة عند نهاية الاختبار");
  const scoreFloorWins = scoreFloorClosed.filter(t => t.netPnl > 0);
  const scoreFloorGrossProfit = scoreFloorWins.reduce((sum, t) => sum + t.netPnl, 0);
  const scoreFloorGrossLoss = Math.abs(scoreFloorClosed.filter(t => t.netPnl <= 0).reduce((sum, t) => sum + t.netPnl, 0));
  const scoreFloorExperiment = {
    mode: "conservative",
    extraMinimumScore: 75,
    closedTrades: scoreFloorReplay.closedTrades,
    openAtEnd: scoreFloorReplay.openAtEnd,
    netPnlIncludingOpenMark: Number(scoreFloorReplay.netPnl.toFixed(4)),
    winRatePercent: scoreFloorReplay.winRate === null ? null : Number(scoreFloorReplay.winRate.toFixed(2)),
    profitFactor: scoreFloorGrossLoss > 0 ? Number((scoreFloorGrossProfit / scoreFloorGrossLoss).toFixed(4)) : scoreFloorGrossProfit > 0 ? null : 0,
    maxDrawdown: Number(scoreFloorReplay.maxDrawdown.toFixed(4)),
    averageR: scoreFloorReplay.averageR === null ? null : Number(scoreFloorReplay.averageR.toFixed(4)),
    longTrades: scoreFloorReplay.longTrades,
    shortTrades: scoreFloorReplay.shortTrades,
    tradeLog: scoreFloorClosed.map(t => ({
      side: t.side,
      score: t.score ?? null,
      setup: t.setup,
      netPnl: Number(t.netPnl.toFixed(4)),
      status: t.status,
    })),
  };

  const report = {
    symbol: "BTCUSDT",
    timeframe: "15m",
    capital,
    period: {
      start: new Date(dataset.startTime).toISOString(),
      end: new Date(dataset.endTime).toISOString(),
      days,
    },
    dataCoverage: {
      candles5m: dataset.marketCandles["5m"].length,
      candles15m: dataset.marketCandles["15m"].length,
      candles1h: dataset.marketCandles["1h"].length,
      candles4hIncludingWarmup: dataset.marketCandles["4h"].length,
      fundingEvents: funding.length,
      openInterestSamples: dataset.openInterest.length,
    },
    model: {
      symbol: weights.symbol,
      timeframe: weights.timeframe,
      weightFeatures: Object.keys(weights.weights).length,
    },
    warnings,
    runs,
    experimentalScoreFloor75: scoreFloorExperiment,
    note: "Historical simulation only. No live orders. Open positions are marked to market and excluded from closed-trade win rate and profit factor.",
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
