# SMART MONEY RADAR — implementation status

## Deployment and PWA
- The repository's existing deployment workflow publishes `next-app/out` to GitHub Pages at `/BTC-RADAR/`.
- The existing Next.js static-export and base-path settings are preserved.
- PWA manifest, service-worker registration, standalone display and install prompt are retained and rebranded.
- No Vercel-specific deployment configuration is introduced.

## Supported chains
Solana, Ethereum, BNB Chain and Base.

## Signal rule
A signal requires at least three distinct wallets with verified history to buy the same token on the same chain inside the configured time window (default 10 minutes). Repeated buys from one wallet count once. Unverified and unknown wallets are excluded. Buys on different chains are never combined.

## Wallet verification
The core classifier leaves a wallet as `unknown` when its trade count, realized PnL, win rate, drawdown, profit concentration or recent activity is missing. Bot evidence and very short median holding time are separated as `sniper-bot`; they are not silently labelled human-like.

## Live data limitation
The GitHub Pages app is a static frontend. It cannot safely store private indexer/API keys or run a persistent on-chain ingestion worker. The current UI intentionally shows no live wallets or signals until a secure backend/provider adapter is connected. The provider interface is defined in `lib/provider-contracts.ts`; it is not yet connected to live vendors. Do not place secret credentials in `NEXT_PUBLIC_*` variables or commit them to this repository.

To activate live scanning, deploy a small server-side ingestion/API service separately (it does not need to be Vercel), configure RPC and indexer credentials there, and connect its read-only endpoints to this frontend. The service should persist wallet histories and realized PnL calculations, provide token-risk evidence, and report provider health/freshness.

## Safety
- No wallet connection, private-key handling, transaction signing, swaps or automatic trading.
- Missing provider evidence must be shown as unknown, never as a pass.
- Smart-money convergence is not a guarantee of profit.
- Do not label a wallet verified until its full history and performance metrics have been independently checked.

## Tests
Run `npm test` from `next-app/`. Tests cover the three-wallet/ten-minute threshold, distinct-wallet counting, unverified-wallet exclusion and chain filtering.


## Allium free-tier bootstrap
- A server-side GitHub Actions workflow polls Allium's documented token-list endpoint every 30 minutes for the four configured chains.
- The API key is read only from the `ALLIUM_API_KEY` Actions secret. It is never passed to browser code or written into generated JSON.
- The result is a market-activity candidate list (price, volume, trade count, and available liquidity/holder metadata). Missing fields remain null.
- This feed does **not** identify token buyers, calculate wallet PnL, verify smart-money wallets, or generate buy signals. The UI labels it market discovery only.
- The workflow rebuilds and deploys the static GitHub Pages app with the latest snapshot. GitHub Actions scheduling may be delayed, and Allium's free-tier credit budget/rate limits apply.
- To activate this feed, add `ALLIUM_API_KEY` under repository Settings → Secrets and variables → Actions. Never commit or paste the key.
- Wallet discovery and performance verification remain a separate integration phase; no smart-money alerts are enabled by this bootstrap.
- The scheduled workflow deploys the refreshed static snapshot through the repository's existing `github-pages` environment.
