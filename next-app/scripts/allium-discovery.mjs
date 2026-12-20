import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const CHAINS = ["solana", "ethereum", "bnb", "base"];
const API_URL = "https://api.allium.so/api/v1/developer/tokens";

export function normalizeTokens(payload, chain, now = new Date().toISOString()) {
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.items) ? payload.items : [];
  return rows.flatMap((row) => {
    if (!row || row.chain !== chain || typeof row.address !== "string" || !row.address) return [];
    const attrs = row.attributes ?? {};
    const amount = (value) => {
      if (typeof value === "number" && Number.isFinite(value)) return value;
      if (value && typeof value.amount === "number" && Number.isFinite(value.amount)) return value.amount;
      return null;
    };
    return [{
      chain,
      address: row.address,
      name: typeof row.info?.name === "string" ? row.info.name : null,
      symbol: typeof row.info?.symbol === "string" ? row.info.symbol : null,
      priceUsd: typeof row.price === "number" && Number.isFinite(row.price) ? row.price : null,
      liquidityUsd: amount(attrs.total_liquidity_usd),
      volume1hUsd: amount(attrs.volume_usd_1h),
      volume24hUsd: amount(attrs.volume_usd_1d ?? attrs.volume_usd_24h),
      trades1h: amount(attrs.trade_count_1h),
      trades24h: amount(attrs.trade_count_1d),
      holders: amount(attrs.holders_count),
      tokenCreatedAt: typeof attrs.token_creation_time === "string" ? attrs.token_creation_time : null,
      observedAt: now,
      evidenceType: "market_activity_only"
    }];
  });
}

export async function fetchChainTokens(chain, apiKey, fetchImpl = fetch) {
  const url = new URL(API_URL);
  url.searchParams.set("chain", chain);
  url.searchParams.set("sort", "trade_count");
  url.searchParams.set("granularity", "1h");
  url.searchParams.set("order", "desc");
  url.searchParams.set("limit", "50");
  const response = await fetchImpl(url, {
    headers: { "X-API-KEY": apiKey, Accept: "application/json" },
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw new Error(`Allium ${chain} request failed: HTTP ${response.status}`);
  return normalizeTokens(await response.json(), chain);
}

export async function buildSnapshot(apiKey, fetchImpl = fetch, now = new Date().toISOString()) {
  if (!apiKey) throw new Error("ALLIUM_API_KEY is not configured");
  const results = await Promise.allSettled(CHAINS.map((chain) => fetchChainTokens(chain, apiKey, fetchImpl)));
  const tokens = [];
  const providers = {};
  results.forEach((result, index) => {
    const chain = CHAINS[index];
    if (result.status === "fulfilled") {
      tokens.push(...result.value);
      providers[chain] = { connected: true, tokenCount: result.value.length, error: null };
    } else {
      providers[chain] = { connected: false, tokenCount: 0, error: result.reason?.message ?? "Unknown provider error" };
    }
  });
  return {
    schemaVersion: 1,
    provider: "Allium Realtime API",
    generatedAt: now,
    mode: "market_discovery_only",
    walletSignalsEnabled: false,
    chains: providers,
    tokens,
    limitations: [
      "Trending token activity is not evidence of profitable or verified smart-money wallets.",
      "No wallet is classified as verified by this feed.",
      "No buy signal is generated from this dataset.",
      "Missing fields remain null and must not be interpreted as zero or as a safety pass."
    ]
  };
}

async function main() {
  const output = resolve(process.env.ALLIUM_OUTPUT ?? "public/data/token-discovery.json");
  const apiKey = process.env.ALLIUM_API_KEY;
  const snapshot = await buildSnapshot(apiKey);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
  const ok = Object.values(snapshot.chains).filter((item) => item.connected).length;
  console.log(`Allium token discovery: ${ok}/${CHAINS.length} chains connected; ${snapshot.tokens.length} market candidates; wallet signals remain disabled.`);
  if (ok === 0) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
