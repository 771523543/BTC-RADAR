import { calculateLevels, ema as marketEma, selectStructuralTradeLevels, type TradingMode } from "./market";
import { buildSharedTradeLevels } from "./trade-engine";
import { runHistoricalBacktest, type BacktestResult, type BacktestSignal, type HistoricalSignalProvider } from "./backtest";
import { analyze, measureCandleCompression, type BreakTracker, type C, type Data, type Frame, type TrainedWeights, type Trend4H } from "./strategy-engine";

export type HistoricalFundingPoint = { time: number; rate: number; markPrice?: number };
export type HistoricalOpenInterestPoint = { time: number; value: number };
export type HistoricalOiMode = "none" | "5m" | "15m" | "4h-proxy";
export type HistoricalDecisionDiagnostic = {
  time: number;
  decision: "LONG" | "SHORT" | "NO TRADE";
  longScore: number;
  shortScore: number;
  longEntryTrigger: boolean;
  shortEntryTrigger: boolean;
  candidateLevelReaction: boolean;
  candidateBreakConfirmed: boolean;
  candidateRetestConfirmed: boolean;
  candidatePatternConfirmed: boolean;
  gapPoints: number;
  longRaw: number;
  shortRaw: number;
  longPositive: number;
  shortPositive: number;
  longDeductions: number;
  shortDeductions: number;
  longReasons: string[];
  shortReasons: string[];
  reason: string;
  trend1h: string;
  trend4h: string;
  overallTrend: string;
  lowLiquidity: boolean;
  chop: boolean;
  candidateSide: "LONG" | "SHORT";
  atr: number;
  rangeWidth: number;
  rangeSqueeze: boolean;
  emaCompression: boolean;
  emaGapPct: number;
  chopReason: string;
  candleCompressionSampleSize: number;
  candleWindowRangeAtr: number | null;
  averageCandleRangeAtr: number | null;
  medianCandleRangeAtr: number | null;
  emaDistanceAtr: number;
  support: number | null;
  resistance: number | null;
  tradePlanValid: boolean | null;
  tradePlanReason: string | null;
  candidateRiskDistance: number;
  candidateAvailableReward: number | null;
  candidateRewardRiskRatio: number;
  supportLevelScore: number | null;
  resistanceLevelScore: number | null;
  supportLevelTimeframes: string[];
  resistanceLevelTimeframes: string[];
  strongerOpposingLevel: number | null;
  strongerOpposingLevelStrength: string | null;
  strongerOpposingPlanValid: boolean | null;
  strongerOpposingRewardRiskRatio: number | null;
};

export type InstantHistoricalInput = {
  onDecision?: (diagnostic: HistoricalDecisionDiagnostic) => void;
  marketCandles: Record<Frame, readonly C[]>;
  funding: readonly HistoricalFundingPoint[];
  openInterest?: readonly HistoricalOpenInterestPoint[];
  oiMode?: HistoricalOiMode;
  weights?: TrainedWeights | null;
  mode?: TradingMode;
  frame?: Frame;
  /** Extra historical-only score floor; never changes the live Instant engine. */
  minimumScoreOverride?: number;
  /** Offline-only counterfactual: bypass the S/R-width chop blocker, retaining its score deduction. */
  ignoreRangeSqueezeBlocker?: boolean;
};

/**
 * Adapts the exact Instant decision engine to the walk-forward simulator.
 * Decisions use only candles closed at the signal timestamp. The next candle
 * open is used only to rebase the shared SL/TP geometry for execution.
 */
export function createInstantHistoricalSignalProvider(input: InstantHistoricalInput): HistoricalSignalProvider {
  const frame = input.frame ?? "15m";
  const mode = input.mode ?? "balanced";
  const tracker: BreakTracker = {
    frame, level: null, type: null, status: null, remaining: 0,
    lastCandleTime: 0, detail: "", impactLong: 0, impactShort: 0,
  };
  const sortedFunding = [...input.funding].filter(x => Number.isFinite(x.time) && Number.isFinite(x.rate))
    .sort((a, b) => a.time - b.time);
  const sortedOi = [...(input.openInterest ?? [])].filter(x => Number.isFinite(x.time) && Number.isFinite(x.value) && x.value > 0)
    .sort((a, b) => a.time - b.time);
  const latestAt = <T extends { time: number }>(rows: readonly T[], time: number): T | null => {
    let found: T | null = null;
    for (const row of rows) {
      if (row.time > time) break;
      found = row;
    }
    return found;
  };
  const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
  const trend = (candles: readonly C[]): Trend4H => {
    const closes = candles.map(x => x.close);
    const e20 = marketEma(closes, 20).at(-1) ?? 0;
    const e50 = marketEma(closes, 50).at(-1) ?? 0;
    return { ema20: e20, ema50: e50, direction: e20 > e50 ? "صاعد" : e20 < e50 ? "هابط" : "محايد" };
  };

  return (closedHistory, executionPrice) => {
    if (!closedHistory.length || !Number.isFinite(executionPrice) || executionPrice <= 0) return null;
    const last = closedHistory[closedHistory.length - 1];
    const asOfTime = last.closeTime + 1;
    const closed = (rows: readonly C[]) => rows.filter(x => x.closeTime < asOfTime).slice(-240);
    const candles = closedHistory.filter(x => x.closeTime < asOfTime).slice(-240) as C[];
    if (candles.length < 60) return null;

    const marketCandles = {
      "5m": closed(input.marketCandles["5m"]),
      "15m": closed(input.marketCandles["15m"]),
      "1h": closed(input.marketCandles["1h"]),
      "4h": closed(input.marketCandles["4h"]),
    };
    if (marketCandles["5m"].length < 25 || marketCandles["15m"].length < 25 ||
        marketCandles["1h"].length < 50 || marketCandles["4h"].length < 50) return null;

    const fundingPoint = latestAt(sortedFunding, last.closeTime);
    const oiPoint = input.oiMode === "5m" || input.oiMode === "15m" || input.oiMode === "4h-proxy" ? latestAt(sortedOi, last.closeTime) : null;
    const oiIndex = oiPoint ? sortedOi.indexOf(oiPoint) : -1;
    const priorOi = oiIndex > 0 ? sortedOi[oiIndex - 1] : null;
    // Apply an OI change only to the first 15m decision after each observation.
    // With 15m history this is a direct interval match; with 4h history it is
    // a sparse proxy, not an interpolation across the intervening candles.
    const oiIsFresh = !!oiPoint && asOfTime - oiPoint.time <= 15 * 60 * 1000;
    const oiDelta = oiIsFresh && priorOi ? oiPoint!.value - priorOi.value : null;
    const oi = oiPoint?.value ?? 0;

    const data: Data = {
      price: last.close,
      mark: last.close,
      funding: fundingPoint?.rate ?? Number.NaN,
      oi,
      oiDelta,
      candles,
      chartCandles: [],
      marketCandles,
      volumeAverage15m: average(marketCandles["15m"].slice(-20).map(x => x.volume)),
      trend1h: trend(marketCandles["1h"]),
      trend4h: trend(marketCandles["4h"]),
      updated: asOfTime,
    };
    const plan = analyze(data, frame, tracker, input.weights ?? null,
      input.weights ? "الأوزان المدرّبة محمّلة · BTCUSDT 15m" : "الأوزان غير متاحة؛ الاختبار بالقواعد الأساسية",
      mode, asOfTime, true, input.ignoreRangeSqueezeBlocker ?? false);
    const candleCompression = measureCandleCompression(candles, plan.atr, 20);
    const scoreFloor = input.minimumScoreOverride;
    if (scoreFloor !== undefined && (!Number.isFinite(scoreFloor) || scoreFloor < 0 || scoreFloor > 100)) {
      throw new Error("عتبة الدرجة الاختبارية يجب أن تكون بين 0 و100.");
    }
    const blockedByScoreOverride = plan.evaluation.decision !== "NO TRADE" &&
      scoreFloor !== undefined && Math.max(plan.longScore, plan.shortScore) < scoreFloor;
    const proposedDecision = blockedByScoreOverride ? "NO TRADE" : plan.evaluation.decision;
    const proposedReason = blockedByScoreOverride
      ? "NO TRADE — الدرجة أقل من العتبة الاختبارية الإضافية " + scoreFloor + "/100."
      : plan.reason;
    const candidateSide = plan.longScore > plan.shortScore ? "LONG" : "SHORT";
    const levelSnapshot = calculateLevels(
      marketCandles["5m"], marketCandles["15m"], marketCandles["1h"], marketCandles["4h"],
      last.close, asOfTime,
    );
    const supportLevel = levelSnapshot.support[0] ?? null;
    const resistanceLevel = levelSnapshot.resistance[0] ?? null;
    // Match Instant's live trade geometry: weak watch-only pivots are context,
    // never the structural invalidation/target levels used to approve a trade.
    const structuralLevels = selectStructuralTradeLevels(levelSnapshot.all, executionPrice);
    // Compare the nearest opposing pivot with the nearest medium/strong
    // opposing pivot. This is an offline sensitivity diagnostic only.
    const strongerOpposingLevel = candidateSide === "LONG"
      ? levelSnapshot.resistance.find(level => level.score >= 6) ?? null
      : levelSnapshot.support.find(level => level.score >= 6) ?? null;
    const strongerOpposingPlan = strongerOpposingLevel ? buildSharedTradeLevels({
      direction: candidateSide,
      entry: executionPrice,
      atr: plan.atr,
      support: structuralLevels.support,
      resistance: structuralLevels.resistance,
    }) : null;
    // Measure SL/TP geometry for the stronger directional candidate even when
    // a separate market blocker (chop, liquidity, score gap) rejects entry.
    // This is diagnostic only; it never overrides the live engine decision.
    const candidateLevels = buildSharedTradeLevels({
      direction: proposedDecision === "NO TRADE" ? candidateSide : proposedDecision,
      entry: executionPrice,
      atr: plan.atr,
      support: structuralLevels.support,
      resistance: structuralLevels.resistance,
    });
    const levels = proposedDecision === "NO TRADE" ? null : candidateLevels;
    const invalidTradePlan = proposedDecision !== "NO TRADE" && !levels?.valid;
    const historicalDecision = invalidTradePlan ? "NO TRADE" : proposedDecision;
    const historicalReason = invalidTradePlan
      ? "NO TRADE — " + (levels?.reason ?? "تعذر تكوين خطة تداول صالحة.")
      : proposedReason;
    input.onDecision?.({
      time: last.closeTime,
      decision: historicalDecision,
      longScore: plan.longScore,
      shortScore: plan.shortScore,
      longEntryTrigger: plan.longEntryTrigger,
      shortEntryTrigger: plan.shortEntryTrigger,
      candidateLevelReaction: plan.candidateLevelReaction,
      candidateBreakConfirmed: plan.candidateBreakConfirmed,
      candidateRetestConfirmed: plan.candidateRetestConfirmed,
      candidatePatternConfirmed: plan.candidatePatternConfirmed,
      gapPoints: plan.evaluation.gapPoints,
      longRaw: plan.longRaw,
      shortRaw: plan.shortRaw,
      longPositive: plan.longPositive,
      shortPositive: plan.shortPositive,
      longDeductions: plan.longDeductions,
      shortDeductions: plan.shortDeductions,
      longReasons: plan.longReasons,
      shortReasons: plan.shortReasons,
      reason: historicalReason,
      trend1h: plan.trend1h,
      trend4h: plan.overallTrend,
      overallTrend: plan.overallTrend,
      lowLiquidity: plan.lowLiquidity,
      chop: plan.chop,
      candidateSide,
      atr: plan.atr,
      rangeWidth: plan.rangeWidth,
      rangeSqueeze: plan.rangeSqueeze,
      emaCompression: plan.emaCompression,
      emaGapPct: plan.emaGapPct,
      chopReason: plan.chopReason,
      candleCompressionSampleSize: candleCompression.sampleSize,
      candleWindowRangeAtr: candleCompression.windowRangeAtr,
      averageCandleRangeAtr: candleCompression.averageCandleRangeAtr,
      medianCandleRangeAtr: candleCompression.medianCandleRangeAtr,
      emaDistanceAtr: plan.emaDistanceAtr,
      support: plan.support,
      resistance: plan.resistance,
      tradePlanValid: candidateLevels.valid,
      tradePlanReason: candidateLevels.reason,
      candidateRiskDistance: candidateLevels.riskDistance,
      candidateAvailableReward: candidateLevels.availableReward,
      candidateRewardRiskRatio: candidateLevels.rewardRiskRatio,
      supportLevelScore: supportLevel?.score ?? null,
      resistanceLevelScore: resistanceLevel?.score ?? null,
      supportLevelTimeframes: supportLevel?.timeframes ?? [],
      resistanceLevelTimeframes: resistanceLevel?.timeframes ?? [],
      strongerOpposingLevel: strongerOpposingLevel?.price ?? null,
      strongerOpposingLevelStrength: strongerOpposingLevel?.strength ?? null,
      strongerOpposingPlanValid: strongerOpposingPlan?.valid ?? null,
      strongerOpposingRewardRiskRatio: strongerOpposingPlan?.rewardRiskRatio ?? null,
    });
    if (historicalDecision === "NO TRADE" || !levels?.valid) return null;

    const direction = historicalDecision;
    const signal: BacktestSignal = {
      side: direction,
      stopLoss: levels.stopLoss,
      takeProfit1: levels.takeProfit1,
      takeProfit2: levels.takeProfit2,
      riskPercent: plan.evaluation.riskPercent,
      setup: plan.postBreakType ? "breakout" : plan.patternKind !== "neutral" ? "reversal" : "trend",
      score: direction === "LONG" ? plan.evaluation.longPct : plan.evaluation.shortPct,
    };
    return signal;
  };
}

/** Complete 15m Instant replay using the same walk-forward execution engine. */
export function runInstantHistoricalBacktest(input: InstantHistoricalInput & {
  capital?: number;
  minWarmupCandles?: number;
  maxHoldingCandles?: number;
  minimumScoreOverride?: number;
}): BacktestResult {
  const frame = input.frame ?? "15m";
  const provider = createInstantHistoricalSignalProvider(input);
  return runHistoricalBacktest({
    candles: input.marketCandles[frame],
    getSignal: provider,
    fundingEvents: input.funding,
    capital: input.capital ?? 10_000,
    minWarmupCandles: input.minWarmupCandles ?? 240,
    maxHoldingCandles: input.maxHoldingCandles ?? 96,
  });
}
