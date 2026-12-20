import { mkdir, readFile, writeFile } from "node:fs/promises";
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


export function normalizePoolTrades(payload, pool, chain) {
  return (Array.isArray(payload?.data) ? payload.data : []).flatMap((trade) => {
    const attrs = trade?.attributes ?? {};
    const txSender = attrs.tx_from_address;
    const side = String(attrs.kind ?? "").toLowerCase();
    const timestamp = attrs.block_timestamp;
    if (!txSender || !["buy", "sell"].includes(side) || !timestamp || attrs.is_anomalous === true) return [];
    if (!Number.isFinite(Date.parse(timestamp))) return [];
    return [{
      id: trade.id ?? `${chain}:${attrs.tx_hash ?? ""}:${pool.poolAddress}:${txSender}:${timestamp}`,
      chain, tokenAddress: pool.address, tokenSymbol: pool.symbol ?? null,
      poolAddress: pool.poolAddress, txSender, side, timestamp,
      txHash: attrs.tx_hash ?? null, volumeUsd: numberOrNull(attrs.volume_in_usd),
      source: "GeckoTerminal pool trades",
      evidenceType: "transaction_sender_observation", verifiedWallet: false
    }];
  });
}
export function mergeObservations(previous = [], incoming = [], now = new Date().toISOString()) {
  const cutoff = Date.parse(now) - 30 * 24 * 60 * 60 * 1000;
  const byId = new Map();
  for (const item of [...(Array.isArray(previous) ? previous : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const time = Date.parse(item?.timestamp ?? "");
    if (!item?.id || !Number.isFinite(time) || time < cutoff || time > Date.parse(now) + 60_000) continue;
    byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 50000);
}
async function fetchPoolTrades(chain, network, pool, fetchImpl) {
  const url = new URL(`${API}/networks/${network}/pools/${pool.poolAddress}/trades`);
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json;version=20230203" },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`GeckoTerminal ${chain} pool trades: HTTP ${response.status}`);
  return normalizePoolTrades(await response.json(), pool, chain);
}

async function fetchPools(chain, network, kind, fetchImpl) {
  const url = new URL(`${API}/networks/${network}/${kind}`);
  url.searchParams.set("include", "base_token");
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json;version=20230203" },
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`GeckoTerminal ${chain} ${kind}: HTTP ${response.status}`);
  return response.json();
}

export async function buildSnapshot(fetchImpl = fetch, now = new Date().toISOString()) {
  let nextRequestAt = 0;
  let requestQueue = Promise.resolve();
  const pacedFetch = (...args) => {
    const run = requestQueue.then(async () => {
      if (fetchImpl !== fetch) return fetchImpl(...args);
      let response;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const wait = Math.max(0, nextRequestAt - Date.now());
        if (wait) await new Promise((resolveWait) => setTimeout(resolveWait, wait));
        nextRequestAt = Date.now() + 8500;
        response = await fetchImpl(args[0], { ...(args[1] ?? {}), signal: AbortSignal.timeout(20000) });
        if (response.status !== 429 || attempt === 2) return response;
        const backoffMs = 65000 * (attempt + 1);
        console.warn(`GeckoTerminal rate limited request; retrying after ${Math.round(backoffMs / 1000)}s.`);
        await new Promise((resolveWait) => setTimeout(resolveWait, backoffMs));
      }
      return response;
    });
    requestQueue = run.then(() => undefined, () => undefined);
    return run;
  };
  const results = await Promise.allSettled(NETWORKS.map(async ({ chain, network }) => {
    const [fresh, trending] = await Promise.all([
      fetchPools(chain, network, "new_pools", pacedFetch),
      fetchPools(chain, network, "trending_pools", pacedFetch)
    ]);
    const tokens = [
      ...normalizePools(fresh, chain, now, "new_pools"),
      ...normalizePools(trending, chain, now, "trending_pools")
    ];
    const unique = new Map();
    for (const token of tokens) unique.set(`${token.chain}:${token.address}:${token.poolAddress}`, token);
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
  const tradeTargets = [];
  results.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    const { chain, network } = NETWORKS[index];
    const freshPool = result.value.find((item) => item.source === "new_pools" && item.poolAddress);
    const trendingPool = result.value.find((item) => item.source === "trending_pools" && item.poolAddress);
    for (const pool of [freshPool, trendingPool]) {
      if (pool && !tradeTargets.some((item) => item.chain === chain && item.poolAddress === pool.poolAddress)) {
        tradeTargets.push({ ...pool, chain, network });
      }
    }
  });
  const tradeResults = await Promise.allSettled(tradeTargets.map(async (pool) => ({
    chain: pool.chain,
    observations: await fetchPoolTrades(pool.chain, pool.network, pool, pacedFetch)
  })));
  const observedTrades = [];
  const tradeCoverage = Object.fromEntries(NETWORKS.map(({ chain }) => [chain, { poolsChecked: 0, tradesObserved: 0, error: null }]));
  tradeResults.forEach((result, index) => {
    const chain = tradeTargets[index].chain;
    if (result.status === "fulfilled") {
      tradeCoverage[chain].poolsChecked += 1;
      tradeCoverage[chain].tradesObserved += result.value.observations.length;
      observedTrades.push(...result.value.observations);
    } else {
      tradeCoverage[chain].error = result.reason?.message ?? "Unknown trade provider error";
    }
  });
  return {
    schemaVersion: 1, provider: "GeckoTerminal Public API", generatedAt: now,
    mode: "market_discovery_only", walletSignalsEnabled: false,
    chains, tokens, observedTrades, tradeCoverage,
    limitations: [
      "Public API data is rate-limited and cached; refresh cadence is best-effort.",
      "Pool trade records identify the transaction sender, which is only a candidate address and may not be the beneficial trader.",
      "Only up to two pools per chain are sampled per run; this is not full-chain transaction coverage.",
      "Observed buy/sell activity is not a verified wallet history and cannot establish realized PnL.",
      "Missing fields remain null and must not be interpreted as zero or as a safety pass.",
      "A pool listing does not prove that a token is safe, liquid enough to exit, or free of malicious permissions."
    ]
  };
}

async function main() {
  const output = resolve(process.env.DISCOVERY_OUTPUT ?? "public/data/token-discovery.json");
  const observationsOutput = resolve(process.env.WALLET_OBSERVATIONS_OUTPUT ?? "public/data/wallet-observations.json");
  const snapshot = await buildSnapshot();
  const { observedTrades = [], tradeCoverage = {}, ...marketSnapshot } = snapshot;
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(marketSnapshot, null, 2) + "\n", "utf8");
  let previous = [];
  try {
    const existing = JSON.parse(await readFile(observationsOutput, "utf8"));
    previous = Array.isArray(existing?.observations) ? existing.observations : [];
  } catch {}
  const completedAt = new Date().toISOString();
  const observations = mergeObservations(previous, observedTrades, completedAt);
  await mkdir(dirname(observationsOutput), { recursive: true });
  await writeFile(observationsOutput, JSON.stringify({
    schemaVersion: 1, generatedAt: completedAt,
    provider: "GeckoTerminal Public API",
    mode: "unverified_transaction_sender_observations",
    verifiedWalletsEnabled: false, realizedPnlEnabled: false,
    retentionDays: 30, tradeCoverage, observations
  }, null, 2) + "\n", "utf8");
  const connected = Object.values(snapshot.chains).filter((item) => item.connected).length;
  console.log(`GeckoTerminal discovery: ${connected}/${NETWORKS.length} networks connected; ${snapshot.tokens.length} pool candidates; ${observations.length} unverified transaction observations; wallet signals remain disabled.`);
  if (connected === 0) process.exitCode = 1;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
