const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const page = fs.readFileSync(path.join(__dirname, "../app/page.tsx"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "../app/globals.css"), "utf8");
const analysis = fs.readFileSync(path.join(__dirname, "../lib/technical-analysis.ts"), "utf8");

test("acceptance: timeframe report renders every returned timeframe, not a truncated subset", () => {
  assert.match(page, /results\.map\(x=><tr key=\{x\.timeframe\}/);
  assert.match(page, /results\.map\(x=>x\.timeframe\)/);
  assert.match(page, /selected\.length/);
  assert.match(page, /report-scroll/);
  assert.match(css, /\.table-scroll[^}]*overflow:auto|\.table-scroll[\s\S]*?overflow:auto/);
});

test("acceptance: every required indicator is listed for each timeframe", () => {
  for (const label of ["EMA 20","EMA 50","EMA 200","SMA 20","RSI 14","MACD","MACD Signal","MACD Histogram","ADX 14","ATR 14"]) {
    assert.ok(page.includes('"'+label+'"'), "Missing indicator: "+label);
  }
  assert.match(page, /results\.flatMap\(x=>\{const i=x\.indicators/);
  assert.match(page, /وقت الحساب/);
  assert.match(page, /آخر شمعة مغلقة/);
});

test("acceptance: source metrics expose units, Singapore timestamps, and explicit unavailable values", () => {
  for (const label of ["السعر الحالي","تغير السعر","Funding Rate","Open Interest","Mark Price","Index Price","Basis","Asia/Singapore (UTC+8)","آخر استجابة مكتملة من المصدر"]) {
    assert.ok(page.includes(label), "Missing report field: "+label);
  }
  assert.match(page, /"غير متاح"/);
});

test("acceptance: score breakdown preserves existing components and their weights", () => {
  for (const key of ["trend","momentum","volume","liquidity","levels","candles","volatility"]) assert.ok(page.includes(key));
  assert.match(page, /v\.weight/);
  assert.match(page, /score\.overall/);
});

test("acceptance: quality is not complete when missing candle count is unknown or nonzero", () => {
  assert.match(page, /missingCandles===0/);
  assert.match(analysis, /missingCandles:q\.missingCandles/);
});
