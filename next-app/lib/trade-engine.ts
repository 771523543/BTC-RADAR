export type TradeDirection = "LONG" | "SHORT";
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
  const invalid = (reason: string): SharedTradeLevels => ({
    valid: false, entry, stopLoss: 0, takeProfit1: 0, takeProfit2: 0,
    riskDistance: 0, rewardRiskRatio: 0, availableReward: null, reason
  });

  if (![entry, atr].every(Number.isFinite) || entry <= 0 || atr <= 0) {
    return invalid("بيانات الدخول أو ATR غير صالحة.");
  }

  const invalidationLevel = direction === "LONG" ? support : resistance;
  const opposingLevel = direction === "LONG" ? resistance : support;
  const levelDistance = invalidationLevel !== null && Number.isFinite(invalidationLevel)
    ? Math.abs(entry - invalidationLevel) : 0;
  const riskDistance = Math.max(levelDistance + atr * 0.25, atr * 1.2);
  if (!Number.isFinite(riskDistance) || riskDistance <= 0) return invalid("تعذر حساب مسافة وقف الخسارة.");

  const stopLoss = direction === "LONG" ? entry - riskDistance : entry + riskDistance;
  const availableReward = opposingLevel !== null && Number.isFinite(opposingLevel)
    ? (direction === "LONG" ? opposingLevel - entry : entry - opposingLevel)
    : null;
  if (availableReward !== null && availableReward <= 0) {
    return invalid("مستوى المقاومة/الدعم المقابل يقع خلف الدخول؛ لا توجد مساحة هدف صالحة.");
  }
  if (availableReward !== null && availableReward < riskDistance * minRewardRisk) {
    return invalid("المسافة إلى المستوى المقابل لا تحقق الحد الأدنى للعائد إلى المخاطرة (" + minRewardRisk.toFixed(1) + "R).");
  }

  const target2Distance = availableReward === null
    ? riskDistance * target2R
    : Math.min(riskDistance * target2R, availableReward * 0.95);
  const target1Distance = riskDistance * target1R;
  if (target2Distance < target1Distance || target1Distance <= 0) {
    return invalid("المساحة المتاحة لا تكفي لتحقيق TP1 وTP2 بصورة منطقية.");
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
