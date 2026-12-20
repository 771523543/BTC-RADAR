import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export const NETWORKS = [
  { chain: "solana", network: "solana" },
  { chain: "ethereum", network: "eth" },
  { chain: "bnb", network: "bsc" },
  { chain: "base", network: "base" }
];
const API = "https://api.geckoterminal.com/api/v2";

const numberOrNull = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const nestedNumber = (obj, key) => numberOrNull(obj?.[key]);

export function normalizePools(payload, chain, now = new Date().toISOString(), source = "new_pools") {
  const included = new Map((payload?.included ?? []).map((item) => [item.id, item]));
  return (Array.isArray(payload?.data) ? payload.data : []).flatMap((pool) => {
    const attrs = pool?.attributes ?? {};
    const tokenId = pool?.relationships?.base_token?.data?.id;
    const token = tokenId ? included.get(tokenId) : null;
    const tokenAttrs = token?.attributes ?? {};
    const address = tokenAttrs.address ?? (typeof tokenId === "string" ? tokenId.replace(/^[^_]+_/, "") : null);
    if (!address) return [];
    const volume = attrs.volume_usd ?? {};
    const tx = attrs.transactions ?? {};
    const h1 = tx.h1 ?? {};
    const h24 = tx.h24 ?? {};
    return [{
      chain,
      address,
      poolAddress: attrs.address ?? (typeof pool.id === "string" ? pool.id.replace(/^[^_]+_/, "") : null),
      name: tokenAttrs.name ?? attrs.name?.split(" / ")?.[0] ?? null,
      symbol: tokenAttrs.symbol ?? null,
      priceUsd: numberOrNull(attrs.base_token_price_usd),
      liquidityUsd: numberOrNull(attrs.reserve_in_usd),
      volume1hUsd: nestedNumber(volume, "h1"),
      volume24hUsd: nestedNumber(volume, "h24"),
      buys1h: nestedNumber(h1, "buys"),
      sells1h: nestedNumber(h1, "sells"),
      trades1h: h1.buys == null && h1.sells == null ? null : (numberOrNull(h1.buys) ?? 0) + (numberOrNull(h1.sells) ?? 0),
      trades24h: h24.buys == null && h24.sells == null ? null : (numberOrNull(h24.buys) ?? 0) + (numberOrNull(h24.sells) ?? 0),
      priceChange1hPct: numberOrNull(attrs.price_change_percentage?.h1),
      poolCreatedAt: attrs.pool_created_at ?? null,
      observedAt: now,
      source,
      evidenceType: "market_activity_only",
      explorerUrl: null
    }];
  });
}

async function fetchPools(chain, network, kind, fetchImpl) {
  const url = new URL(`${API}/networks/${network}/${kind}`);
  url.searchParams.set("include", "base_token");
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json;version=20230302" },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`GeckoTerminal ${chain} ${kind}: HTTP ${response.status}`);
  return response.json();
}

export async function buildSnapshot(fetchImpl = fetch, now = new Date().toISOString()) {
  const results = await Promise.allSettled(NETWORKS.map(async ({ chain, network }) => {
    const [fresh, trending] = await Promise.all([
      fetchPools(chain, network, "new_pools", fetchImpl),
      fetchPools(chain, network, "trending_pools", fetchImpl)
    ]);
    const tokens = [
      ...normalizePools(fresh, chain, now, "new_pools"),
      ...normalizePools(trending, chain, now, "trending_pools")
    ];
    const unique = new Map();
    for (const token of tokens) {
      const key = `${token.chain}:${token.address}:${token.poolAddress}`;
      unique.set(key, token);
    }
    return [...unique.values()];
  }));
  const tokens = [];
  const chains = {};
  results.forEach((result, index) => {
    const { chain } = NETWORKS[index];
    if (result.status === "fulfilled") {
      tokens.push(...result.value);
      chains[chain] = { connected: true, candidateCount: result.value.length, error: null };
    } else {
      chains[chain] = { connected: false, candidateCount: 0, error: result.reason?.message ?? "Unknown provider error" };
    }
  });
  return {
    schemaVersion: 1,
    provider: "GeckoTerminal Public API",
    generatedAt: now,
    mode: "market_discovery_only",
    walletSignalsEnabled: false,
    chains,
    tokens,
    limitations: [
      "Public API data is rate-limited and cached; refresh cadence is best-effort.",
      "New or trending liquidity pools are market candidates, not verified smart-money buys.",
      "This feed does not identify profitable wallets or calculate wallet realized PnL.",
      "Missing fields remain null and must not be interpreted as zero or as a safety pass.",
      "A pool listing does not prove that a token is safe, liquid enough to exit, or free of malicious permissions."
    ]
  };
}

async function main() {
  const output = resolve(process.env.DISCOVERY_OUTPUT ?? "public/data/token-discovery.json");
  const snapshot = await buildSnapshot();
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
  const connected = Object.values(snapshot.chains).filter((item) => item.connected).length;
  console.log(`GeckoTerminal discovery: ${connected}/${NETWORKS.length} networks connected; ${snapshot.tokens.length} pool candidates; wallet signals remain disabled.`);
  if (connected === 0) process.exitCode = 1;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
