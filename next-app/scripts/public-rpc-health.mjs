import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const CHAINS = [
  { chain: "solana", url: "https://api.mainnet.solana.com", method: "getHealth", expected: "ok" },
  { chain: "ethereum", url: "https://cloudflare-eth.com", method: "eth_chainId", expected: "0x1" },
  { chain: "bnb", url: "https://bsc-dataseed.binance.org", method: "eth_chainId", expected: "0x38" },
  { chain: "base", url: "https://mainnet.base.org", method: "eth_chainId", expected: "0x2105" }
];

async function check(item) {
  try {
    const response = await fetch(item.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: item.method, params: [] }),
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.error) throw new Error(payload.error.message || "RPC error");
    if (payload.result !== item.expected) throw new Error(`Unexpected chain response: ${String(payload.result)}`);
    return [item.chain, { status: "healthy", last_success_at: new Date().toISOString(), last_error: null, check_type: "rpc_connectivity_only", endpoint: item.url }];
  } catch (error) {
    return [item.chain, { status: "error", last_success_at: null, last_error: error instanceof Error ? error.message : "RPC check failed", check_type: "rpc_connectivity_only", endpoint: item.url }];
  }
}

const results = await Promise.all(CHAINS.map(check));
const output = resolve(process.env.RPC_HEALTH_OUTPUT ?? "public/data/public-rpc-health.json");
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify({
  generatedAt: new Date().toISOString(),
  note: "Connectivity only. This does not index wallet transactions or verify wallet PnL.",
  chains: Object.fromEntries(results)
}, null, 2) + "\n", "utf8");
for (const [chain, result] of results) console.log(`${chain}: ${result.status}${result.last_error ? ` — ${result.last_error}` : ""}`);
