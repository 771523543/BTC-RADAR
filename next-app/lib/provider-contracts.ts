export type ChainId = "solana" | "ethereum" | "bnb" | "base";
export type WalletTrade = { chain: ChainId; walletAddress: string; tokenAddress: string; side: "buy" | "sell"; timestamp: number; amountUsd: number | null; txHash: string };
export type WalletPerformance = { tradeCount: number; realizedPnlUsd: number | null; winRate: number | null; maxDrawdownPct: number | null; profitConcentrationPct: number | null; recentActivityAt: number | null; medianHoldSeconds: number | null; botEvidence: boolean | null };
export type ProviderHealth = { chain: ChainId; configured: boolean; connected: boolean; lastUpdatedAt: number | null; coverage: "full" | "partial" | "none"; message: string };
export interface ChainDataProvider {
 readonly chain: ChainId;
 health(): Promise<ProviderHealth>;
 getWalletTrades(address: string, from: number, to: number): Promise<WalletTrade[]>;
 getTokenRisk(address: string): Promise<{ liquidityUsd: number | null; holderConcentrationPct: number | null; creatorHoldingPct: number | null; contractFlags: string[] | null; lpStatus: "locked" | "burned" | "unlocked" | "unknown"; unknownFields: string[] }>;
}
export const REQUIRED_PROVIDER_ENV: Record<ChainId,string[]> = {
 solana:["SOLANA_RPC_URL","SOLANA_INDEXER_API_KEY"],
 ethereum:["ETHEREUM_RPC_URL","EVM_INDEXER_API_KEY"],
 bnb:["BNB_RPC_URL","EVM_INDEXER_API_KEY"],
 base:["BASE_RPC_URL","EVM_INDEXER_API_KEY"]
};
// Provider credentials must be read by server-only adapters. Never expose secret keys via NEXT_PUBLIC_* variables.
