const CHAINS = ["solana", "ethereum", "bnb", "base"];
function normalizeChain(chain) { return String(chain || "").toLowerCase(); }
function buildSignals(events, options = {}) {
  const windowMs = (options.windowMinutes ?? 10) * 60_000;
  const minWallets = options.minWallets ?? 3;
  const chains = options.chains ? new Set(options.chains.map(normalizeChain)) : new Set(CHAINS);
  const valid = (events || []).filter(e =>
    e && e.action === "buy" && e.verified === true &&
    e.walletClass !== "unknown" && chains.has(normalizeChain(e.chain)) &&
    typeof e.tokenAddress === "string" && e.tokenAddress.length > 0 &&
    Number.isFinite(e.timestamp) && Number.isFinite(e.walletId)
  ).sort((a,b) => a.timestamp-b.timestamp);
  const groups = new Map();
  for (const event of valid) {
    const key = normalizeChain(event.chain) + ":" + event.tokenAddress;
    const list = groups.get(key) || [];
    list.push(event); groups.set(key,list);
  }
  const signals = [];
  for (const [key, list] of groups) {
    let left = 0;
    for (let right=0; right<list.length; right++) {
      while (list[right].timestamp-list[left].timestamp > windowMs) left++;
      const window = list.slice(left,right+1);
      const unique = new Map();
      for (const e of window) if (!unique.has(e.walletId)) unique.set(e.walletId,e);
      if (unique.size >= minWallets) {
        const eventsInWindow = [...unique.values()];
        signals.push({
          id: key + ":" + list[right].timestamp,
          chain: normalizeChain(list[right].chain),
          tokenAddress: list[right].tokenAddress,
          walletCount: unique.size,
          firstBuyAt: Math.min(...eventsInWindow.map(e=>e.timestamp)),
          lastBuyAt: Math.max(...eventsInWindow.map(e=>e.timestamp)),
          wallets: eventsInWindow.map(e=>e.walletId),
          events: eventsInWindow
        });
        break;
      }
    }
  }
  return signals.sort((a,b)=>b.lastBuyAt-a.lastBuyAt);
}
function classifyWallet(stats = {}) {
  const trades = Number(stats.tradeCount || 0);
  if (!Number.isFinite(trades) || trades < 20 || stats.realizedPnl == null ||
      stats.winRate == null || stats.maxDrawdown == null || stats.recentActivityAt == null) return "unknown";
  if (stats.botEvidence === true || (stats.medianHoldSeconds != null && stats.medianHoldSeconds < 25 && trades >= 100)) return "sniper-bot";
  return "human-like";
}
module.exports = { CHAINS, buildSignals, classifyWallet };
