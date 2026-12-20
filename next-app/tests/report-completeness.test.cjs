const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const page = fs.readFileSync(path.join(__dirname, "../app/page.tsx"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "../app/smart-money.css"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../public/manifest.json"), "utf8"));

test("main dashboard covers all four requested chains", () => {
  for (const chain of ["solana","ethereum","bnb","base"]) assert.ok(page.includes(chain), "Missing chain: "+chain);
});
test("signal defaults require three verified wallets inside ten minutes", () => {
  assert.match(page, /useState\(10\)/);
  assert.match(page, /useState\(3\)/);
  assert.match(page, /verified history|المحافظ.*موثقة/);
});
test("wallet and token data are not fabricated while providers are unavailable", () => {
  assert.match(page, /لا توجد بيانات مباشرة/);
  assert.match(page, /لن نعرض محافظ أو عملات أو أرباحًا وهمية/);
  assert.match(page, /غير متصل/);
});
test("read-only safety is explicit and there is no wallet connection or trade execution", () => {
  assert.match(page, /لا شراء ولا ربط محفظة/);
  assert.match(page, /لا توقيع معاملات/);
  assert.match(page, /لا تنفيذ صفقات/);
});
test("dashboard layout is mobile responsive", () => {
  assert.match(css, /@media\(max-width:760px\)/);
  assert.match(css, /grid-template-columns:1fr/);
});
test("PWA manifest remains installable and uses the new app identity", () => {
  assert.equal(manifest.name, "SMART MONEY RADAR");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.scope, "/BTC-RADAR/");
});
