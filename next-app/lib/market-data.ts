import type { Candle, MarketType, BookLevel } from "./technical-analysis";

export type MarketSnapshot = {
  symbol: "BTCUSDT";
  market: "futures";
  contractType: string | null;
  contractStatus: string | null;
  quoteAsset: "USDT";
  price: number | null;
  changePct: number | null;
  quoteVolume: number | null;
  markPrice: number | null;
  indexPrice: number | null;
  fundingRate: number | null;
  nextFundingTime: number | null;
  fundingIntervalHours: number | null;
  openInterest: number | null;
  basis: number | null;
  priceUpdatedAt: number | null;
  premiumUpdatedAt: number | null;
  openInterestFetchedAt: number | null;
  contractFetchedAt: number | null;
  book: { bids: BookLevel[]; asks: BookLevel[] } | null;
  trades: { price: number; quantity: number; time: number }[] | null;
  updatedAt: number;
  source: string;
  connection: "online" | "partial" | "offline";
  warnings: string[];
  unavailableFields: string[];
};

const BASE = "https://fapi.binance.com";
const SYMBOL = "BTCUSDT";
async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(BASE + path, { cache: "no-store" });
  if (!response.ok) throw new Error("Binance USDⓈ-M Futures HTTP " + response.status);
  return response.json() as Promise<T>;
}
const finiteOrNull = (value: unknown): number | null => {
  const n = Number(value);
  return value !== null && value !== undefined && Number.isFinite(n) ? n : null;
};

export async function fetchCandles(symbol: string, market: MarketType, interval: string, limit: number): Promise<Candle[]> {
  if (symbol !== SYMBOL || market !== "futures") throw new Error("هذه الأداة مخصصة لتحليل عقود Bitcoin Futures ‏(BTCUSDT) فقط.");
  if (interval === "1s") throw new Error("إطار 1 ثانية غير مدعوم في واجهة Binance USDⓈ-M Futures Klines؛ لم يتم استبداله بإطار آخر.");
  if (!Number.isInteger(limit) || limit !== 300) throw new Error("يجب تحميل 300 شمعة Futures فعلية لكل إطار.");
  const rows = await getJson<any[]>("/fapi/v1/klines?symbol=BTCUSDT&interval=" + encodeURIComponent(interval) + "&limit=301");
  const closedRows = rows.filter(r => Number(r[6]) < Date.now()).slice(-300);
  if (closedRows.length !== 300) throw new Error("وصل " + closedRows.length + " شمعة مغلقة فقط؛ المطلوب 300 من Binance Futures. لم تُستكمل البيانات تقديريًا.");
  return closedRows.map(r => ({
    openTime: Number(r[0]), open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
    close: Number(r[4]), volume: Number(r[5]), closeTime: Number(r[6]),
    quoteVolume: Number(r[7]), trades: Number(r[8]),
  }));
}

export async function fetchSnapshot(symbol: string, market: MarketType, _quantity: number | null): Promise<MarketSnapshot> {
  if (symbol !== SYMBOL || market !== "futures") throw new Error("هذه الأداة مخصصة لتحليل عقود Bitcoin Futures (BTCUSDT) فقط.");
  const warnings: string[] = [];
  const unavailableFields: string[] = [];
  const [ticker, premium, oi, exchange, fundingInfo, bookRaw, tradesRaw] = await Promise.all([
    getJson<any>("/fapi/v1/ticker/24hr?symbol=BTCUSDT").catch(e => { warnings.push("ملخص Futures غير متاح: " + e.message); return null; }),
    getJson<any>("/fapi/v1/premiumIndex?symbol=BTCUSDT").catch(e => { warnings.push("Mark/Index/Funding غير متاح: " + e.message); return null; }),
    getJson<any>("/fapi/v1/openInterest?symbol=BTCUSDT").catch(e => { warnings.push("الفائدة المفتوحة غير متاحة: " + e.message); return null; }),
    getJson<any>("/fapi/v1/exchangeInfo").catch(e => { warnings.push("بيانات مواصفات العقد غير متاحة: " + e.message); return null; }),
    getJson<any[]>("/fapi/v1/fundingInfo").catch(e => { warnings.push("فترة التمويل غير متاحة: " + e.message); return null; }),
    getJson<any>("/fapi/v1/depth?symbol=BTCUSDT&limit=100").catch(e => { warnings.push("دفتر Futures غير متاح: " + e.message); return null; }),
    getJson<any[]>("/fapi/v1/trades?symbol=BTCUSDT&limit=100").catch(e => { warnings.push("صفقات Futures الأخيرة غير متاحة: " + e.message); return null; }),
  ]);
  const contract = exchange?.symbols?.find((x: any) => x.symbol === SYMBOL) ?? null;
  const fundingConfig = fundingInfo?.find((x: any) => x.symbol === SYMBOL) ?? null;
  const price = finiteOrNull(ticker?.lastPrice);
  const markPrice = finiteOrNull(premium?.markPrice);
  const indexPrice = finiteOrNull(premium?.indexPrice);
  const fundingRate = finiteOrNull(premium?.lastFundingRate);
  const openInterest = finiteOrNull(oi?.openInterest);
  const unavailableMap: [string, unknown][] = [
    ["السعر الحالي للعقد", price], ["التغير خلال 24 ساعة", finiteOrNull(ticker?.priceChangePercent)],
    ["حجم تداول العقود الآجلة خلال 24 ساعة", finiteOrNull(ticker?.quoteVolume)],
    ["Mark Price", markPrice], ["Index Price", indexPrice], ["Funding Rate", fundingRate], ["Basis", markPrice !== null && indexPrice !== null ? markPrice-indexPrice : null],
    ["وقت التمويل القادم", finiteOrNull(premium?.nextFundingTime)], ["فترة التمويل", finiteOrNull(fundingConfig?.fundingIntervalHours)], ["Open Interest", openInterest],
    ["نوع العقد", contract?.contractType], ["حالة العقد", contract?.status], ["دفتر أوامر Futures", bookRaw?.bids?.length && bookRaw?.asks?.length ? "available" : null], ["صفقات Futures الأخيرة", tradesRaw?.length ? "available" : null],
  ];
  unavailableMap.forEach(([name, value]) => { if (value === null || value === undefined || value === "") unavailableFields.push(name); });
  const bids = (bookRaw?.bids ?? []).map((x: any[]) => ({ price: Number(x[0]), quantity: Number(x[1]) })).filter((x: BookLevel) => Number.isFinite(x.price) && Number.isFinite(x.quantity));
  const asks = (bookRaw?.asks ?? []).map((x: any[]) => ({ price: Number(x[0]), quantity: Number(x[1]) })).filter((x: BookLevel) => Number.isFinite(x.price) && Number.isFinite(x.quantity));
  const trades = tradesRaw?.map((x: any) => ({ price: Number(x.price), quantity: Number(x.qty), time: Number(x.time) })) ?? null;
  const basis = markPrice !== null && indexPrice !== null ? markPrice - indexPrice : null;
  return {
    symbol: SYMBOL, market: "futures", contractType: contract?.contractType ?? null, contractStatus: contract?.status ?? null,
    quoteAsset: "USDT", price, changePct: finiteOrNull(ticker?.priceChangePercent), quoteVolume: finiteOrNull(ticker?.quoteVolume),
    markPrice, indexPrice, fundingRate, nextFundingTime: finiteOrNull(premium?.nextFundingTime), fundingIntervalHours: finiteOrNull(fundingConfig?.fundingIntervalHours), openInterest, basis,
    priceUpdatedAt: ticker ? finiteOrNull(ticker.closeTime) ?? Date.now() : null, premiumUpdatedAt: premium?.time ? Number(premium.time) : premium ? Date.now() : null,
    openInterestFetchedAt: oi ? Date.now() : null, contractFetchedAt: contract ? Date.now() : null,
    book: bids.length && asks.length ? { bids, asks } : null, trades,
    updatedAt: Date.now(), source: "Binance USDⓈ-M Futures REST · fapi.binance.com",
    connection: price !== null ? (unavailableFields.length ? "partial" : "online") : "offline",
    warnings, unavailableFields,
  };
}
