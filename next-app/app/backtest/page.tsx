"use client";

import { useState } from "react";
import { loadHistoricalDataset } from "@/lib/historical-data";
import { runInstantHistoricalBacktest, type HistoricalOiMode } from "@/lib/historical-strategy";
import { fmt, type TrainedWeights } from "@/lib/strategy-engine";
import type { TradingMode } from "@/lib/market";
import type { BacktestResult } from "@/lib/backtest";

const money = (value: number) => (value >= 0 ? "+" : "") + fmt(value, 2) + " USDT";
const pct = (value: number | null) => value === null ? "—" : fmt(value, 2) + "%";

export default function HistoricalBacktestPage() {
  const [days, setDays] = useState(30);
  const [mode, setMode] = useState<TradingMode>("balanced");
  const [capital, setCapital] = useState("10000");
  const [oiMode, setOiMode] = useState<HistoricalOiMode>("none");
  const [loading, setLoading] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [coverage, setCoverage] = useState<{ m5: number; m15: number; h1: number; h4: number; funding: number; oi: number } | null>(null);

  const run = async () => {
    const startingCapital = Number(capital);
    if (!Number.isFinite(startingCapital) || startingCapital <= 0) {
      setError("أدخل رأس مال موجباً وصالحاً.");
      return;
    }
    setLoading(true);
    setError("");
    setWarnings([]);
    setResult(null);
    try {
      setStage("تحميل شموع Binance Futures التاريخية للفريمات الأربعة...");
      const dataset = await loadHistoricalDataset(days);
      setStage("تحميل الأوزان المدرّبة ثم تشغيل محرك Instant على الشموع المغلقة...");
      let weights: TrainedWeights | null = null;
      try {
        const response = await fetch("/BTC-RADAR/btc-weights.json", { cache: "no-store" });
        if (response.ok) {
          const candidate = await response.json() as TrainedWeights;
          if (candidate.symbol === "BTCUSDT" && candidate.timeframe === "15m" && candidate.weights && candidate.feature_stats) {
            weights = candidate;
          }
        }
      } catch {
        // A missing model is an explicit rules-only scenario, not a fabricated model.
      }
      const selectedOiMode: HistoricalOiMode = oiMode !== "none" && dataset.openInterest.length ? "4h-proxy" : "none";
      const replay = runInstantHistoricalBacktest({
        marketCandles: dataset.marketCandles,
        funding: dataset.funding,
        openInterest: dataset.openInterest,
        oiMode: selectedOiMode,
        weights,
        mode,
        frame: "15m",
        capital: startingCapital,
        minWarmupCandles: 240,
        maxHoldingCandles: 96,
      });
      setCoverage({
        m5: dataset.marketCandles["5m"].length,
        m15: dataset.marketCandles["15m"].length,
        h1: dataset.marketCandles["1h"].length,
        h4: dataset.marketCandles["4h"].length,
        funding: dataset.funding.length,
        oi: dataset.openInterest.length,
      });
      setWarnings([
        ...dataset.warnings,
        weights ? "تم استخدام ملف BTCUSDT 15m المدرّب." : "الأوزان المدرّبة غير متاحة؛ هذه جولة بالقواعد الأساسية فقط.",
        selectedOiMode === "4h-proxy" ? "OI يستخدم عينات 4H كوكيل تقريبي، وليس تغير OI لكل شمعة 15m." : "لم يُستخدم OI في حساب القرار.",
        "النتائج محاكاة تاريخية وليست ضماناً للأداء المستقبلي. المخاطرة محسوبة على رأس مال ثابت لكل صفقة.",
      ]);
      setResult(replay);
      setStage("اكتملت إعادة التشغيل التاريخية.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر تشغيل الاختبار التاريخي.");
      setStage("");
    } finally {
      setLoading(false);
    }
  };

  const sideStats = (side: "LONG" | "SHORT") => {
    const rows = (result?.trades ?? []).filter(t => t.side === side && t.status !== "مفتوحة عند نهاية الاختبار");
    const wins = rows.filter(t => t.netPnl > 0);
    const grossProfit = wins.reduce((sum, t) => sum + t.netPnl, 0);
    const grossLoss = Math.abs(rows.filter(t => t.netPnl <= 0).reduce((sum, t) => sum + t.netPnl, 0));
    const net = rows.reduce((sum, t) => sum + t.netPnl, 0);
    return {
      count: rows.length,
      net,
      winRate: rows.length ? wins.length / rows.length * 100 : null,
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : 0,
    };
  };
  const longStats = sideStats("LONG");
  const shortStats = sideStats("SHORT");

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-6 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <header className="space-y-2">
          <p className="text-xs font-semibold tracking-[0.2em] text-cyan-300">BTC RADAR · QUANT VALIDATION</p>
          <h1 className="text-2xl font-bold sm:text-3xl">الاختبار التاريخي لمحرك LONG / SHORT</h1>
          <p className="max-w-3xl text-sm leading-7 text-slate-400">
            يعيد تشغيل محرك Instant نفسه على شموع BTCUSDT Futures المغلقة، مع دخول الشمعة التالية ورسوم المحاكاة وإدارة TP1 / TP2 / SL المشتركة.
          </p>
        </header>

        <section className="grid gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-2 text-sm text-slate-300">
            الفترة التاريخية
            <select value={days} onChange={e => setDays(Number(e.target.value))} disabled={loading} className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-white">
              <option value={10}>10 أيام</option>
              <option value={14}>14 يوماً</option>
              <option value={30}>30 يوماً</option>
            </select>
          </label>
          <label className="space-y-2 text-sm text-slate-300">
            نمط المحرك
            <select value={mode} onChange={e => setMode(e.target.value as TradingMode)} disabled={loading} className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-white">
              <option value="conservative">حذر</option>
              <option value="balanced">متوازن</option>
              <option value="scalper">مضارب</option>
            </select>
          </label>
          <label className="space-y-2 text-sm text-slate-300">
            رأس المال USDT
            <input value={capital} onChange={e => setCapital(e.target.value)} inputMode="decimal" disabled={loading} className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-white" />
          </label>
          <label className="space-y-2 text-sm text-slate-300">
            Open Interest
            <select value={oiMode} onChange={e => setOiMode(e.target.value as HistoricalOiMode)} disabled={loading} className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 text-white">
              <option value="none">بدون OI</option>
              <option value="4h-proxy">إضافة OI التاريخي 4H (تقريبي)</option>
            </select>
          </label>
          <div className="flex items-end lg:col-span-4">
            <button onClick={run} disabled={loading} className="w-full rounded-xl bg-cyan-300 px-5 py-3 font-bold text-slate-950 transition hover:bg-cyan-200 disabled:cursor-wait disabled:opacity-60">
              {loading ? "جارٍ الاختبار..." : "تشغيل الاختبار التاريخي"}
            </button>
          </div>
          {stage && <p className="text-sm text-cyan-200 lg:col-span-4">{stage}</p>}
          {error && <p role="alert" className="text-sm text-rose-300 lg:col-span-4">{error}</p>}
        </section>

        {result && (
          <>
            <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {[
                ["صافي النتيجة", money(result.netPnl)],
                ["Win Rate", pct(result.winRate)],
                ["Profit Factor", result.profitFactor === null ? "∞" : fmt(result.profitFactor, 2)],
                ["Max Drawdown", fmt(result.maxDrawdown, 2) + " USDT"],
                ["الصفقات المغلقة", String(result.closedTrades)],
                ["LONG / SHORT", result.longTrades + " / " + result.shortTrades],
                ["متوسط R", result.averageR === null ? "—" : fmt(result.averageR, 2) + "R"],
                ["أقصى خسائر متتالية", String(result.maxConsecutiveLosses)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl border border-slate-800 bg-slate-900 p-4">
                  <p className="text-xs text-slate-400">{label}</p>
                  <p className="mt-2 break-words text-lg font-bold tabular-nums">{value}</p>
                </div>
              ))}
            </section>

            <section className="grid gap-3 md:grid-cols-2">
              {([
                { side: "LONG", stats: longStats },
                { side: "SHORT", stats: shortStats },
              ] as const).map(({ side, stats }) => (
                <div key={side} className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
                  <h2 className="font-bold">{side} · نتائج الصفقات المغلقة</h2>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
                    <div><p className="text-xs text-slate-400">عدد الصفقات</p><p className="mt-1 text-lg font-bold tabular-nums">{stats.count}</p></div>
                    <div><p className="text-xs text-slate-400">صافي الربح</p><p className={"mt-1 text-lg font-bold tabular-nums " + (stats.net >= 0 ? "text-emerald-300" : "text-rose-300")}>{money(stats.net)}</p></div>
                    <div><p className="text-xs text-slate-400">Win Rate</p><p className="mt-1 font-semibold tabular-nums">{pct(stats.winRate)}</p></div>
                    <div><p className="text-xs text-slate-400">Profit Factor</p><p className="mt-1 font-semibold tabular-nums">{stats.profitFactor === null ? "∞" : fmt(stats.profitFactor, 2)}</p></div>
                  </div>
                </div>
              ))}
            </section>

            <section className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-3">
              <div><p className="text-xs text-slate-400">الشموع 5m / 15m</p><p className="font-semibold tabular-nums">{coverage?.m5} / {coverage?.m15}</p></div>
              <div><p className="text-xs text-slate-400">الشموع 1h / 4h</p><p className="font-semibold tabular-nums">{coverage?.h1} / {coverage?.h4}</p></div>
              <div><p className="text-xs text-slate-400">Funding / OI</p><p className="font-semibold tabular-nums">{coverage?.funding} / {coverage?.oi}</p></div>
              <div><p className="text-xs text-slate-400">إشارات جرى تقييمها</p><p className="font-semibold tabular-nums">{result.evaluatedSignals}</p></div>
              <div><p className="text-xs text-slate-400">إشارات مرفوضة هندسياً</p><p className="font-semibold tabular-nums">{result.skippedSignals}</p></div>
              <div><p className="text-xs text-slate-400">صفقات مفتوحة عند النهاية</p><p className="font-semibold tabular-nums">{result.openAtEnd}</p></div>
            </section>

            <section className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
              <div className="border-b border-slate-800 p-4">
                <h2 className="font-bold">تفصيل نتائج الصفقات · آخر 40</h2>
                <p className="mt-1 text-xs text-slate-400">تظهر الصفقات المفتوحة عند نهاية الفترة منفصلة عن إحصاءات Win Rate وProfit Factor.</p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[850px] text-right text-sm">
                  <thead className="bg-slate-950 text-xs text-slate-400">
                    <tr>{["الاتجاه","الدخول","SL","TP1 / TP2","النتيجة الصافية","R","الحالة"].map(x => <th key={x} className="p-3 font-medium">{x}</th>)}</tr>
                  </thead>
                  <tbody>
                    {result.trades.slice(-40).reverse().map(trade => (
                      <tr key={trade.id} className="border-t border-slate-800">
                        <td className="p-3 font-semibold">{trade.side}</td>
                        <td className="p-3 tabular-nums">{fmt(trade.entry, 2)}</td>
                        <td className="p-3 tabular-nums">{fmt(trade.sl, 2)}</td>
                        <td className="p-3 tabular-nums">{fmt(trade.tp1, 2)} / {fmt(trade.tp2, 2)}</td>
                        <td className={"p-3 tabular-nums " + (trade.netPnl >= 0 ? "text-emerald-300" : "text-rose-300")}>{money(trade.netPnl)}</td>
                        <td className="p-3 tabular-nums">{fmt(trade.returnOnRisk, 2)}R</td>
                        <td className="p-3">{trade.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="rounded-2xl border border-amber-900/60 bg-amber-950/20 p-4">
              <h2 className="font-bold text-amber-200">تنبيهات منهجية</h2>
              <ul className="mt-2 list-disc space-y-1 pr-5 text-sm leading-6 text-amber-100/80">
                {warnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
              <p className="mt-3 text-xs leading-6 text-slate-400">
                رسوم المحاكاة 0.10% لكل جانب. عند لمس الوقف والهدف في الشمعة نفسها يُحتسب الوقف أولاً. رأس المال ثابت بين الصفقات ولا توجد رافعة أو أوامر حقيقية.
              </p>
            </section>
          </>
        )}
      </div>
    </main>
  );
}
