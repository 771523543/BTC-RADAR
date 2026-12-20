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
  assert.equal(calls.length, 4);
  assert.equal(snapshot.walletSignalsEnabled, false);
  assert.equal(snapshot.mode, "market_discovery_only");
  assert.deepEqual(Object.keys(snapshot.chains), ["solana", "ethereum", "bnb", "base"]);
});


test("pool trades produce unverified transaction-sender observations only", async () => {
  const source = readFileSync(new URL("../scripts/gecko-discovery.mjs", pathToFileURL(__filename)), "utf8");
  const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const { normalizePoolTrades } = await import(moduleUrl);
  const rows = normalizePoolTrades({ data: [
    { id: "trade-1", attributes: { tx_from_address: "wallet-A", kind: "buy", block_timestamp: "2026-12-20T00:00:00Z", tx_hash: "hash-1", volume_in_usd: "125.5", is_anomalous: false } },
    { id: "trade-2", attributes: { tx_from_address: "wallet-B", kind: "sell", block_timestamp: "2026-12-20T00:01:00Z", volume_in_usd: "80" } },
    { id: "trade-3", attributes: { tx_from_address: "wallet-C", kind: "buy", block_timestamp: "2026-12-20T00:02:00Z", is_anomalous: true } },
    { id: "trade-4", attributes: { kind: "buy", block_timestamp: "2026-12-20T00:02:00Z" } }
  ] }, { address: "token-X", symbol: "TST", poolAddress: "pool-X" }, "solana");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].txSender, "wallet-A");
  assert.equal(rows[0].side, "buy");
  assert.equal(rows[0].volumeUsd, 125.5);
  assert.equal(rows[0].verifiedWallet, false);
  assert.equal(rows[1].side, "sell");
});

test("observation merge deduplicates records and retains only the last 30 days", async () => {
  const source = readFileSync(new URL("../scripts/gecko-discovery.mjs", pathToFileURL(__filename)), "utf8");
  const moduleUrl = "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  const { mergeObservations } = await import(moduleUrl);
  const now = "2026-12-20T00:00:00Z";
  const rows = mergeObservations([
    { id: "same", timestamp: "2026-12-19T00:00:00Z", volumeUsd: 1 },
    { id: "old", timestamp: "2026-11-01T00:00:00Z" }
  ], [
    { id: "same", timestamp: "2026-12-19T00:00:00Z", volumeUsd: 2 },
    { id: "new", timestamp: "2026-12-20T00:00:00Z" }
  ], now);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.id === "same").volumeUsd, 2);
  assert.equal(rows.some((row) => row.id === "old"), false);
});
