const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { pathToFileURL } = require("node:url");

test("Allium discovery normalizes only matching chain token records and keeps missing data null", async () => {
  const source = readFileSync(new URL("../scripts/allium-discovery.mjs", pathToFileURL(__filename)), "utf8");
  const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const { normalizeTokens } = await import(moduleUrl);
  const rows = normalizeTokens([
    { chain: "solana", address: "So111", info: { name: "Wrapped SOL", symbol: "SOL" }, price: 10, attributes: { volume_usd_1h: 1200 } },
    { chain: "ethereum", address: "0xabc", info: { symbol: "ABC" }, attributes: {} },
    { chain: "solana", info: { symbol: "INVALID" } }
  ], "solana", "2026-12-20T00:00:00.000Z");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].address, "So111");
  assert.equal(rows[0].volume1hUsd, 1200);
  assert.equal(rows[0].liquidityUsd, null);
  assert.equal(rows[0].evidenceType, "market_activity_only");
});

test("Allium discovery requires a key and never enables wallet signals", async () => {
  const source = readFileSync(new URL("../scripts/allium-discovery.mjs", pathToFileURL(__filename)), "utf8");
  const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const { buildSnapshot } = await import(moduleUrl);
  await assert.rejects(() => buildSnapshot(""), /ALLIUM_API_KEY/);
  const snapshot = await buildSnapshot("secret-is-not-logged", async () => ({
    ok: true,
    json: async () => [{ chain: "solana", address: "So111", attributes: {} }]
  }), "2026-12-20T00:00:00.000Z");
  assert.equal(snapshot.walletSignalsEnabled, false);
  assert.equal(snapshot.mode, "market_discovery_only");
  assert.equal(snapshot.tokens.length, 1);
});
