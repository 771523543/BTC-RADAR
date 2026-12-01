export type TradeDirection = "LONG" | "SHORT";
export const SIMULATED_FEE_RATE = 0.001;
export type SharedTradeLevels = {
  valid: boolean;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  riskDistance: number;
  rewardRiskRatio: number;
  availableReward: number | null;
  reason: string;
};

/**
 * Single source of truth for stop/target geometry.
 * Targets are constrained by the next opposing S/R level; a setup is rejected
 * when the nearest opposing level does not leave at least 1.5R of room.
 */
export function buildSharedTradeLevels(input: {
  direction: TradeDirection;
  entry: number;
  atr: number;
  support: number | null;
  resistance: number | null;
  minRewardRisk?: number;
  target1R?: number;
  target2R?: number;
}): SharedTradeLevels {
  const { direction, entry, atr, support, resistance } = input;
  const minRewardRisk = input.minRewardRisk ?? 1.5;
  const target1R = input.target1R ?? 1.5;
  const target2R = input.target2R ?? 2.5;
  const invalid = (
    reason: string,
    riskDistance = 0,
    availableReward: number | null = null,
    rewardRiskRatio = 0,
  ): SharedTradeLevels => ({
    valid: false, entry, stopLoss: 0, takeProfit1: 0, takeProfit2: 0,
    riskDistance, rewardRiskRatio, availableReward, reason
  });

  if (![entry, atr].every(Number.isFinite) || entry <= 0 || atr <= 0) {
    return invalid("بيانات الدخول أو ATR غير صالحة.");
  }

  const invalidationLevel = direction === "LONG" ? support : resistance;
  const opposingLevel = direction === "LONG" ? resistance : support;
  // Only use an invalidation level when it is on the correct side of entry.
  const levelDistance = invalidationLevel !== null && Number.isFinite(invalidationLevel)
    ? (direction === "LONG" ? entry - invalidationLevel : invalidationLevel - entry)
    : 0;
  const riskDistance = Math.max(levelDistance > 0 ? levelDistance + atr * 0.25 : 0, atr * 1.2);
  if (!Number.isFinite(riskDistance) || riskDistance <= 0) return invalid("تعذر حساب مسافة وقف الخسارة.");

  const stopLoss = direction === "LONG" ? entry - riskDistance : entry + riskDistance;
  const availableReward = opposingLevel !== null && Number.isFinite(opposingLevel)
    ? (direction === "LONG" ? opposingLevel - entry : entry - opposingLevel)
    : null;
  if (availableReward !== null && availableReward <= 0) {
    return invalid("مستوى المقاومة/الدعم المقابل يقع خلف الدخول؛ لا توجد مساحة هدف صالحة.", riskDistance, availableReward, 0);
  }
  const target2Distance = availableReward === null
    ? riskDistance * target2R
    : Math.min(riskDistance * target2R, availableReward * 0.95);
  const target1Distance = riskDistance * target1R;
  // Check the reward actually assigned to TP2 after leaving clearance before
  // the opposing zone, not the raw distance to that zone.
  const minimumTargetDistance = riskDistance * Math.max(minRewardRisk, target1R);
  if (target2Distance <= target1Distance || target2Distance < minimumTargetDistance || target1Distance <= 0) {
    return invalid(
      "المساحة الصافية حتى قبل المستوى المقابل لا تحقق الحد الأدنى للعائد إلى المخاطرة (" + Math.max(minRewardRisk, target1R).toFixed(1) + "R).",
      riskDistance,
      availableReward,
      target2Distance / riskDistance,
    );
  }

  const takeProfit1 = direction === "LONG" ? entry + target1Distance : entry - target1Distance;
  const takeProfit2 = direction === "LONG" ? entry + target2Distance : entry - target2Distance;
  const rewardRiskRatio = target2Distance / riskDistance;
  if (![stopLoss, takeProfit1, takeProfit2, rewardRiskRatio].every(Number.isFinite)) {
    return invalid("نتجت مستويات غير رقمية؛ تم إلغاء الخطة.");
  }

  return {
    valid: true, entry, stopLoss, takeProfit1, takeProfit2,
    riskDistance, rewardRiskRatio, availableReward,
    reason: "الخطة اجتازت فحص المسافة إلى المستوى المقابل."
  };
}

export type ManagedTrade = {
  side: TradeDirection;
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  qty: number;
  status: string;
  remainingQty?: number;
  tp1Hit?: boolean;
  realizedPnl?: number;
  closePrice?: number;
  pnl?: number;
  closedAt?: number;
};

/**
 * One lifecycle for Instant and Paper Trading.
 * TP1 closes half; the remainder continues to TP2 or the stop.
 * Entry and exit fees are deducted at the same simulated 0.10% rate.
 * If a price update jumps across stop and target together, stop wins.
 */
export function advanceManagedTrade<T extends ManagedTrade>(
  trade: T,
  price: number,
  now = Date.now(),
): T {
  const active = trade.status === "مفتوحة" || trade.status === "حقق TP1 جزئياً";
  if (!active || !Number.isFinite(price) || price <= 0 || !Number.isFinite(trade.qty) || trade.qty <= 0) return trade;

  const remaining = Number.isFinite(trade.remainingQty)
    ? Math.max(0, trade.remainingQty as number)
    : trade.qty;
  const realized = Number.isFinite(trade.realizedPnl) ? trade.realizedPnl as number : 0;
  if (remaining <= 1e-12) return trade;

  const hitStop = trade.side === "LONG" ? price <= trade.sl : price >= trade.sl;
  const hitTarget1 = !trade.tp1Hit && (trade.side === "LONG" ? price >= trade.tp1 : price <= trade.tp1);
  const hitTarget2 = trade.side === "LONG" ? price >= trade.tp2 : price <= trade.tp2;
  const pnlFor = (exitPrice: number, quantity: number) => {
    const gross = (trade.side === "LONG" ? exitPrice - trade.entry : trade.entry - exitPrice) * quantity;
    const fees = (trade.entry + exitPrice) * quantity * SIMULATED_FEE_RATE;
    return gross - fees;
  };

  // Conservative ordering when the feed jumps over both stop and target.
  if (hitStop) {
    const pnl = realized + pnlFor(trade.sl, remaining);
    return { ...trade, remainingQty: 0, realizedPnl: pnl, status: "ضرب الوقف SL ❌", closePrice: trade.sl, pnl, closedAt: now } as T;
  }

  let next: T = trade;
  let currentRemaining = remaining;
  let currentRealized = realized;
  if (hitTarget1) {
    const closeQty = Math.min(currentRemaining, trade.qty * 0.5);
    currentRealized += pnlFor(trade.tp1, closeQty);
    currentRemaining = Math.max(0, currentRemaining - closeQty);
    next = {
      ...trade,
      tp1Hit: true,
      remainingQty: currentRemaining,
      realizedPnl: currentRealized,
      status: "حقق TP1 جزئياً",
    } as T;
  }

  if (hitTarget2 && currentRemaining > 1e-12) {
    const pnl = currentRealized + pnlFor(trade.tp2, currentRemaining);
    return { ...next, remainingQty: 0, realizedPnl: pnl, status: "حقق TP2 كاملاً", closePrice: trade.tp2, pnl, closedAt: now } as T;
  }
  return next;
}

export type PositionSize = {
  valid: boolean;
  riskBudget: number;
  quantity: number;
  notional: number;
  actualRisk: number;
  reason: string;
};

/** One position-sizing formula for the signal log and POSITION SIZER UI. */
export function calculatePositionSize(input: {
  capital: number;
  riskPercent: number;
  entry: number;
  stopLoss: number;
}): PositionSize {
  const { capital, riskPercent, entry, stopLoss } = input;
  const invalid = (reason: string, riskBudget = 0): PositionSize => ({
    valid: false, riskBudget, quantity: 0, notional: 0, actualRisk: 0, reason,
  });
  if (![capital, riskPercent].every(Number.isFinite) ||
      capital <= 0 || riskPercent <= 0 || riskPercent > 2) {
    return invalid("رأس المال أو نسبة المخاطرة غير صالحين.");
  }
  const riskBudget = capital * riskPercent / 100;
  if (![entry, stopLoss].every(Number.isFinite) || entry <= 0 || stopLoss <= 0) {
    return invalid("مستويات الدخول والوقف غير صالحة.", riskBudget);
  }
  const distance = Math.abs(entry - stopLoss);
  if (distance <= 0) return invalid("مسافة وقف الخسارة تساوي صفراً.", riskBudget);
  // Include estimated entry and stop-exit fees in the risk budget.
  const riskPerUnit = distance + (entry + stopLoss) * SIMULATED_FEE_RATE;
  const quantity = Math.min(riskBudget / riskPerUnit, capital / (entry * (1 + SIMULATED_FEE_RATE)));
  const notional = quantity * entry;
  const actualRisk = quantity * riskPerUnit;
  if (![riskBudget, quantity, notional, actualRisk].every(Number.isFinite) ||
      quantity <= 0 || notional <= 0 || actualRisk <= 0) {
    return invalid("تعذر حساب حجم مركز صالح.", riskBudget);
  }
  return { valid: true, riskBudget, quantity, notional, actualRisk, reason: "تم حساب الحجم وفق حد المخاطرة ورأس المال المتاح." };
}
