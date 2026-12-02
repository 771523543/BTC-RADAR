import { binance, parseCandles, type Candle, type Interval } from "./market";
import type { HistoricalFundingPoint, HistoricalOpenInterestPoint } from "./historical-strategy";

export type HistoricalDataset = {
  marketCandles: Record<"5m" | "15m" | "1h" | "4h", Candle[]>;
  funding: HistoricalFundingPoint[];
  openInterest: HistoricalOpenInterestPoint[];
  warnings: string[];
  startTime: number;
  endTime: number;
};

async function fetchCandles(interval: Interval, startTime: number, endTime: number): Promise<Candle[]> {
  const rows: unknown[][] = [];
  let cursor = startTime;
  let pages = 0;
  while (cursor < endTime && pages < 20) {
    const batch = await binance<unknown[][]>(
      "futures",
      "/fapi/v1/klines?symbol=BTCUSDT&interval=" + interval +
        "&startTime=" + cursor + "&endTime=" + endTime + "&limit=1000",
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    rows.push(...batch);
    pages += 1;
    const lastCloseTime = Number(batch[batch.length - 1]?.[6]);
    if (!Number.isFinite(lastCloseTime) || lastCloseTime < cursor) {
      throw new Error("تسلسل صفحات الشموع غير صالح للفريم " + interval + ".");
    }
    cursor = lastCloseTime + 1;
    if (batch.length < 1000) break;
  }
  if (cursor < endTime && pages >= 20) {
    throw new Error("تجاوز جلب الشموع الحد الآمن للصفحات للفريم " + interval + ".");
  }
  const parsed = parseCandles(rows).filter(c =>
    c.time >= startTime && c.closeTime < endTime &&
    [c.time, c.closeTime, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) &&
    c.open > 0 && c.low > 0 && c.high >= Math.max(c.open, c.close) &&
    c.low <= Math.min(c.open, c.close) && c.volume >= 0
  );
  const unique = new Map<number, Candle>();
  for (const candle of parsed) unique.set(candle.time, candle);
  return [...unique.values()].sort((a, b) => a.time - b.time);
}

async function fetchFunding(startTime: number, endTime: number): Promise<HistoricalFundingPoint[]> {
  const rows = await binance<Array<{ fundingTime: number; fundingRate: string; markPrice?: string }>>(
    "futures",
    "/fapi/v1/fundingRate?symbol=BTCUSDT&startTime=" + startTime + "&endTime=" + endTime + "&limit=1000",
  );
  return rows.filter(x => Number.isFinite(Number(x.fundingTime)) && Number.isFinite(Number(x.fundingRate)))
    .map(x => ({
      time: Number(x.fundingTime),
      rate: Number(x.fundingRate),
      markPrice: Number.isFinite(Number(x.markPrice)) && Number(x.markPrice) > 0 ? Number(x.markPrice) : undefined,
    })).sort((a, b) => a.time - b.time);
}

async function fetchOpenInterest(startTime: number, endTime: number): Promise<HistoricalOpenInterestPoint[]> {
  const rows = await binance<Array<{ timestamp: string | number; sumOpenInterest: string | number }>>(
    "futures",
    "/futures/data/openInterestHist?symbol=BTCUSDT&period=4h&startTime=" + startTime + "&endTime=" + endTime + "&limit=500",
  );
  return rows.filter(x => Number.isFinite(Number(x.timestamp)) && Number(x.sumOpenInterest) > 0)
    .map(x => ({ time: Number(x.timestamp), value: Number(x.sumOpenInterest) }))
    .sort((a, b) => a.time - b.time);
}

export async function loadHistoricalDataset(days = 30): Promise<HistoricalDataset> {
  if (!Number.isInteger(days) || days < 10 || days > 30) {
    throw new Error("اختر مدة تاريخية بين 10 و30 يوماً.");
  }
  const endTime = Date.now();
  const startTime = endTime - days * 24 * 60 * 60 * 1000;
  // Match the live Instant trend context: up to 240 closed candles for each
  // higher timeframe. The 15m replay starts only after its own 240-bar warmup.
  const h1WarmupStart = startTime - 10 * 24 * 60 * 60 * 1000;
  const h4WarmupStart = startTime - 40 * 24 * 60 * 60 * 1000;
  const [m5, m15, h1, h4] = await Promise.all([
    fetchCandles("5m", startTime, endTime),
    fetchCandles("15m", startTime, endTime),
    fetchCandles("1h", h1WarmupStart, endTime),
    fetchCandles("4h", h4WarmupStart, endTime),
  ]);
  if (m15.length < 260 || m5.length < 25 || h1.length < 240 || h4.length < 240) {
    throw new Error("البيانات التاريخية غير كافية لتشغيل محرك Instant دون اختلاق بيانات.");
  }
  const warnings: string[] = [];
  const [funding, openInterest] = await Promise.all([
    fetchFunding(startTime, endTime).catch(() => {
      warnings.push("تعذر تحميل Funding التاريخي؛ تم تعطيل أثر التمويل في هذه الجولة.");
      return [] as HistoricalFundingPoint[];
    }),
    fetchOpenInterest(startTime, endTime).catch(() => {
      warnings.push("تعذر تحميل Open Interest التاريخي؛ تم تشغيل الجولة دون OI.");
      return [] as HistoricalOpenInterestPoint[];
    }),
  ]);
  if (!funding.length) warnings.push("لا توجد نقاط Funding ضمن الفترة المحملة.");
  if (!openInterest.length) warnings.push("لا توجد نقاط Open Interest ضمن الفترة المحملة.");
  return {
    marketCandles: { "5m": m5, "15m": m15, "1h": h1, "4h": h4 },
    funding,
    openInterest,
    warnings,
    startTime,
    endTime,
  };
}
