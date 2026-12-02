import {
  advanceManagedTrade,
  calculatePositionSize,
  SIMULATED_FEE_RATE,
  type ManagedTrade,
  type TradeDirection,
} from "./trade-engine";

export type BacktestCandle = {
  time: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type BacktestFundingEvent = { time: number; rate: number; markPrice?: number };

export type BacktestSignal = {
  side: TradeDirection;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  riskPercent: number;
  setup?: "breakout" | "reversal" | "trend" | "other";
  score?: number;
};

export type BacktestTrade = {
  id: string;
  side: TradeDirection;
  signalTime: number;
  openedAt: number;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  qty: number;
  notional: number;
  riskAmount: number;
  setup: BacktestSignal["setup"];
  score?: number;
  tp1Hit: boolean;
  barsHeld: number;
  status: string;
  exitPrice?: number;
  closedAt?: number;
  netPnl: number;
  fundingPnl: number;
  returnOnRisk: number;
};

type ManagedBacktestTrade = ManagedTrade & {
  id: string;
  signalTime: number;
  openedAt: number;
  notional: number;
  riskAmount: number;
  setup: BacktestSignal["setup"];
  score?: number;
  barsHeld: number;
  fundingPnl: number;
};


export type BacktestPerformanceSlice = {
  trades: number;
  wins: number;
  losses: number;
  winRate: number | null;
  profitFactor: number | null;
  netPnl: number;
  averageR: number | null;
  stopRate: number | null;
  tp1Rate: number | null;
};

export type BacktestResult = {
  candleCount: number;
  evaluatedSignals: number;
  skippedSignals: number;
  closedTrades: number;
  openAtEnd: number;
  wins: number;
  losses: number;
  winRate: number | null;
  profitFactor: number | null;
  netPnl: number;
  closedNetPnl: number;
  openPnl: number;
  grossProfit: number;
  grossLoss: number;
  averagePnl: number | null;
  averageR: number | null;
  maxDrawdown: number;
  maxConsecutiveLosses: number;
  longTrades: number;
  shortTrades: number;
  tp1Partials: number;
  tp2Closures: number;
  stopClosures: number;
  timeClosures: number;
  failedBreakouts: number;
  feeRatePerSide: number;
  fundingNetPnl: number;
  performanceBySide: Record<TradeDirection, BacktestPerformanceSlice>;
  performanceBySetup: Record<"breakout" | "reversal" | "trend" | "other", BacktestPerformanceSlice>;
  trades: BacktestTrade[];
};

export type HistoricalSignalProvider = (
  closedHistory: readonly BacktestCandle[],
  executionPrice: number,
) => BacktestSignal | null;

function summarizePerformance(trades: readonly BacktestTrade[]): BacktestPerformanceSlice {
  const closed = trades.filter(trade => trade.status !== "مفتوحة عند نهاية الاختبار");
  const wins = closed.filter(trade => trade.netPnl > 0);
  const losses = closed.filter(trade => trade.netPnl <= 0);
  const grossProfit = wins.reduce((sum, trade) => sum + trade.netPnl, 0);
  const grossLoss = Math.abs(losses.reduce((sum, trade) => sum + trade.netPnl, 0));
  return {
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? wins.length / closed.length * 100 : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    netPnl: closed.reduce((sum, trade) => sum + trade.netPnl, 0),
    averageR: closed.length ? closed.reduce((sum, trade) => sum + trade.returnOnRisk, 0) / closed.length : null,
    stopRate: closed.length ? closed.filter(trade => trade.status === "ضرب الوقف SL ❌").length / closed.length * 100 : null,
    tp1Rate: closed.length ? closed.filter(trade => trade.tp1Hit).length / closed.length * 100 : null,
  };
}

/**
 * Walk-forward trade simulator.
 *
 * The signal provider receives only candles closed at the decision timestamp.
 * Execution is at the next candle's open, never at the signal candle's close.
 * OHLC ambiguity is resolved conservatively: SL wins if SL and a target are
 * both touched in the same candle. Position sizing and trade lifecycle reuse
 * the production shared engine and its fee model.
 */
export function runHistoricalBacktest(input: {
  candles: readonly BacktestCandle[];
  getSignal: HistoricalSignalProvider;
  capital: number;
  minWarmupCandles?: number;
  maxHoldingCandles?: number;
  fundingEvents?: readonly BacktestFundingEvent[];
}): BacktestResult {
  const {
    candles,
    getSignal,
    capital,
    minWarmupCandles = 240,
    maxHoldingCandles = 96,
    fundingEvents = [],
  } = input;

  if (!Array.isArray(candles) || candles.length < minWarmupCandles + 2) {
    throw new Error("لا توجد شموع تاريخية كافية للاختبار.");
  }
  if (!Number.isFinite(capital) || capital <= 0) {
    throw new Error("رأس المال المحدد للاختبار غير صالح.");
  }
  if (!Number.isInteger(minWarmupCandles) || minWarmupCandles < 50 ||
      !Number.isInteger(maxHoldingCandles) || maxHoldingCandles < 1) {
    throw new Error("إعدادات نافذة الاختبار غير صالحة.");
  }

  const ordered = [...candles].sort((a, b) => a.time - b.time);
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i];
    if (![c.time, c.closeTime, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) ||
        c.time < 0 || c.closeTime <= c.time || c.open <= 0 || c.low <= 0 ||
        c.high < c.low || c.high < Math.max(c.open, c.close) ||
        c.low > Math.min(c.open, c.close) || c.volume < 0 ||
        (i > 0 && (c.time <= ordered[i - 1].time || c.closeTime <= ordered[i - 1].closeTime))) {
      throw new Error("تحتوي بيانات الاختبار على شموع غير صالحة أو مكررة.");
    }
  }

  const orderedFunding = [...fundingEvents].filter(x => Number.isFinite(x.time) && Number.isFinite(x.rate) && (x.markPrice === undefined || (Number.isFinite(x.markPrice) && x.markPrice > 0))).sort((a, b) => a.time - b.time);
  const trades: BacktestTrade[] = [];
  let fundingIndex = 0;
  let active: ManagedBacktestTrade | null = null;
  let evaluatedSignals = 0;
  let skippedSignals = 0;
  let sequence = 0;
  let realizedEquity = 0;
  let peakEquity = 0;
  let maxDrawdown = 0;

  const pnlFor = (trade: ManagedBacktestTrade, exitPrice: number, quantity: number) => {
    const gross = (trade.side === "LONG" ? exitPrice - trade.entry : trade.entry - exitPrice) * quantity;
    const fees = (trade.entry + exitPrice) * quantity * SIMULATED_FEE_RATE;
    return gross - fees;
  };

  const saveClosed = (trade: ManagedBacktestTrade) => {
    const netPnl = Number.isFinite(trade.pnl) ? trade.pnl as number : trade.realizedPnl ?? 0;
    trades.push({
      id: trade.id,
      side: trade.side,
      signalTime: trade.signalTime,
      openedAt: trade.openedAt,
      entry: trade.entry,
      sl: trade.sl,
      tp1: trade.tp1,
      tp2: trade.tp2,
      qty: trade.qty,
      notional: trade.notional,
      riskAmount: trade.riskAmount,
      setup: trade.setup,
      score: trade.score,
      tp1Hit: Boolean(trade.tp1Hit),
      barsHeld: trade.barsHeld,
      status: trade.status,
      exitPrice: trade.closePrice,
      closedAt: trade.closedAt,
      netPnl,
      fundingPnl: trade.fundingPnl ?? 0,
      returnOnRisk: trade.riskAmount > 0 ? netPnl / trade.riskAmount : 0,
    });
    realizedEquity += netPnl;
  };

  for (let i = minWarmupCandles; i < ordered.length; i++) {
    const candle = ordered[i];

    // Funding timestamps align with candle opens; charge only positions already open at settlement.
    while (fundingIndex < orderedFunding.length && orderedFunding[fundingIndex].time <= candle.time) {
      const event = orderedFunding[fundingIndex++];
      if (active && event.time > active.openedAt) {
        const remaining = Number.isFinite(active.remainingQty) ? Math.max(0, active.remainingQty as number) : active.qty;
        const mark = event.markPrice && event.markPrice > 0 ? event.markPrice : candle.open;
        const cashflow = (active.side === "LONG" ? -1 : 1) * mark * remaining * event.rate;
        active.fundingPnl += cashflow;
        active.realizedPnl = (active.realizedPnl ?? 0) + cashflow;
      }
    }

    if (active) {
      active.barsHeld += 1;
      const hitStop = active.side === "LONG" ? candle.low <= active.sl : candle.high >= active.sl;
      const hitTp2 = active.side === "LONG" ? candle.high >= active.tp2 : candle.low <= active.tp2;
      const hitTp1 = active.side === "LONG" ? candle.high >= active.tp1 : candle.low <= active.tp1;

      if (hitStop) {
        active = advanceManagedTrade(active, active.sl, candle.closeTime) as ManagedBacktestTrade;
      } else if (hitTp2) {
        active = advanceManagedTrade(active, active.tp2, candle.closeTime) as ManagedBacktestTrade;
      } else if (hitTp1 && !active.tp1Hit) {
        active = advanceManagedTrade(active, active.tp1, candle.closeTime) as ManagedBacktestTrade;
      }

      if ((active.status !== "مفتوحة" && active.status !== "حقق TP1 جزئياً")) {
        saveClosed(active);
        active = null;
      } else if (active.barsHeld >= maxHoldingCandles) {
        const remaining = Number.isFinite(active.remainingQty)
          ? Math.max(0, active.remainingQty as number)
          : active.qty;
        const totalPnl = (active.realizedPnl ?? 0) + pnlFor(active, candle.close, remaining);
        active = {
          ...active,
          remainingQty: 0,
          realizedPnl: totalPnl,
          pnl: totalPnl,
          status: "انتهت مدة الاحتفاظ",
          closePrice: candle.close,
          closedAt: candle.closeTime,
        };
        saveClosed(active);
        active = null;
      }
    }

    // Mark the portfolio to market only after the position's actual entry time.
    // Include realized partial exits, funding, and the remaining floating PnL.
    let markedEquity = realizedEquity;
    if (active && active.openedAt <= candle.time) {
      const remaining = Number.isFinite(active.remainingQty)
        ? Math.max(0, active.remainingQty as number)
        : active.qty;
      markedEquity += (active.realizedPnl ?? 0) + pnlFor(active, candle.close, remaining);
    }
    peakEquity = Math.max(peakEquity, markedEquity);
    maxDrawdown = Math.max(maxDrawdown, peakEquity - markedEquity);

    if (!active && i < ordered.length - 1) {
      evaluatedSignals += 1;
      const history = ordered.slice(0, i + 1);
      const executionCandle = ordered[i + 1];
      const signal = getSignal(history, executionCandle.open);
      if (!signal) continue;

      const validGeometry = signal.side === "LONG"
        ? signal.stopLoss < executionCandle.open &&
          signal.takeProfit1 > executionCandle.open &&
          signal.takeProfit2 > signal.takeProfit1
        : signal.stopLoss > executionCandle.open &&
          signal.takeProfit1 < executionCandle.open &&
          signal.takeProfit2 < signal.takeProfit1;
      if (!validGeometry) {
        skippedSignals += 1;
        continue;
      }

      const sizing = calculatePositionSize({
        capital,
        riskPercent: signal.riskPercent,
        entry: executionCandle.open,
        stopLoss: signal.stopLoss,
      });
      if (!sizing.valid || sizing.quantity <= 0) {
        skippedSignals += 1;
        continue;
      }

      sequence += 1;
      active = {
        id: "BT-" + sequence,
        side: signal.side,
        entry: executionCandle.open,
        sl: signal.stopLoss,
        tp1: signal.takeProfit1,
        tp2: signal.takeProfit2,
        qty: sizing.quantity,
        remainingQty: sizing.quantity,
        tp1Hit: false,
        realizedPnl: 0,
        status: "مفتوحة",
        signalTime: candle.closeTime,
        openedAt: executionCandle.time,
        notional: sizing.notional,
        riskAmount: sizing.actualRisk,
        setup: signal.setup,
        score: signal.score,
        barsHeld: 0,
        fundingPnl: 0,
      };
    }

  }

  const openAtEnd = active ? 1 : 0;
  if (active) {
    const mark = ordered[ordered.length - 1].close;
    const remaining = Number.isFinite(active.remainingQty)
      ? Math.max(0, active.remainingQty as number)
      : active.qty;
    const unrealized = (active.realizedPnl ?? 0) + pnlFor(active, mark, remaining);
    trades.push({
      id: active.id,
      side: active.side,
      signalTime: active.signalTime,
      openedAt: active.openedAt,
      entry: active.entry,
      sl: active.sl,
      tp1: active.tp1,
      tp2: active.tp2,
      qty: active.qty,
      notional: active.notional,
      riskAmount: active.riskAmount,
      setup: active.setup,
      score: active.score,
      tp1Hit: Boolean(active.tp1Hit),
      barsHeld: active.barsHeld,
      status: "مفتوحة عند نهاية الاختبار",
      exitPrice: mark,
      netPnl: unrealized,
      fundingPnl: active.fundingPnl,
      returnOnRisk: active.riskAmount > 0 ? unrealized / active.riskAmount : 0,
    });
  }

  const closed = trades.filter(t => t.status !== "مفتوحة عند نهاية الاختبار");
  const wins = closed.filter(t => t.netPnl > 0);
  const losses = closed.filter(t => t.netPnl <= 0);
  const grossProfit = wins.reduce((sum, t) => sum + t.netPnl, 0);
  const grossLoss = Math.abs(losses.reduce((sum, t) => sum + t.netPnl, 0));
  const closedNetPnl = closed.reduce((sum, t) => sum + t.netPnl, 0);
  const openPnl = trades.filter(t => t.status === "مفتوحة عند نهاية الاختبار")
    .reduce((sum, t) => sum + t.netPnl, 0);
  const netPnl = closedNetPnl + openPnl;
  let lossStreak = 0;
  let maxConsecutiveLosses = 0;
  for (const trade of trades) {
    if (trade.status !== "مفتوحة عند نهاية الاختبار") {
      lossStreak = trade.netPnl <= 0 ? lossStreak + 1 : 0;
      maxConsecutiveLosses = Math.max(maxConsecutiveLosses, lossStreak);
    }
  }

  return {
    candleCount: ordered.length,
    evaluatedSignals,
    skippedSignals,
    closedTrades: closed.length,
    openAtEnd,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? wins.length / closed.length * 100 : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    netPnl,
    closedNetPnl,
    openPnl,
    grossProfit,
    grossLoss,
    averagePnl: trades.length ? netPnl / trades.length : null,
    averageR: closed.length ? closed.reduce((sum, t) => sum + t.returnOnRisk, 0) / closed.length : null,
    maxDrawdown,
    maxConsecutiveLosses,
    longTrades: trades.filter(t => t.side === "LONG").length,
    shortTrades: trades.filter(t => t.side === "SHORT").length,
    tp1Partials: trades.filter(t => t.tp1Hit).length,
    tp2Closures: closed.filter(t => t.status === "حقق TP2 كاملاً").length,
    stopClosures: closed.filter(t => t.status === "ضرب الوقف SL ❌").length,
    timeClosures: closed.filter(t => t.status === "انتهت مدة الاحتفاظ").length,
    failedBreakouts: closed.filter(t => t.setup === "breakout" && t.status === "ضرب الوقف SL ❌").length,
    feeRatePerSide: SIMULATED_FEE_RATE,
    fundingNetPnl: trades.reduce((sum, trade) => sum + trade.fundingPnl, 0),
    performanceBySide: {
      LONG: summarizePerformance(trades.filter(trade => trade.side === "LONG")),
      SHORT: summarizePerformance(trades.filter(trade => trade.side === "SHORT")),
    },
    performanceBySetup: {
      breakout: summarizePerformance(trades.filter(trade => trade.setup === "breakout")),
      reversal: summarizePerformance(trades.filter(trade => trade.setup === "reversal")),
      trend: summarizePerformance(trades.filter(trade => trade.setup === "trend")),
      other: summarizePerformance(trades.filter(trade => !trade.setup || trade.setup === "other")),
    },
    trades,
  };
}
