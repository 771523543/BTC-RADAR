const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { pathToFileURL } = require("node:url");

test("GeckoTerminal discovery normalizes pool data and preserves missing values as null", async () => {
  const source = readFileSync(new URL("../scripts/gecko-discovery.mjs", pathToFileURL(__filename)), "utf8");
  const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const { normalizePools } = await import(moduleUrl);
  const rows = normalizePools({
    data: [{
      id: "solana_pool123",
      attributes: { address: "pool123", name: "TEST / SOL", base_token_price_usd: "0.0004", reserve_in_usd: "12000", volume_usd: { h1: "900" }, transactions: { h1: { buys: 12, sells: 4 } } },
      relationships: { base_token: { data: { id: "solana_token123" } } }
    }],
    included: [{ id: "solana_token123", attributes: { address: "token123", name: "Test Token", symbol: "TEST" } }]
  }, "solana", "2026-12-20T00:00:00.000Z");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].address, "token123");
  assert.equal(rows[0].priceUsd, 0.0004);
  assert.equal(rows[0].liquidityUsd, 12000);
  assert.equal(rows[0].trades1h, 16);
  assert.equal(rows[0].volume24hUsd, null);
  assert.equal(rows[0].evidenceType, "market_activity_only");
});

test("GeckoTerminal snapshot queries four networks and never enables wallet signals", async () => {
  const source = readFileSync(new URL("../scripts/gecko-discovery.mjs", pathToFileURL(__filename)), "utf8");
  const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const { buildSnapshot } = await import(moduleUrl);
  const calls = [];
  const snapshot = await buildSnapshot(async (url) => {
    calls.push(String(url));
    return { ok: true, json: async () => ({ data: [], included: [] }) };
  }, "2026-12-20T00:00:00.000Z");
  assert.equal(calls.length, 8);
  assert.equal(snapshot.walletSignalsEnabled, false);
  assert.equal(snapshot.mode, "market_discovery_only");
  assert.deepEqual(Object.keys(snapshot.chains), ["solana", "ethereum", "bnb", "base"]);
});
