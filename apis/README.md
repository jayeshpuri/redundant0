# apis/ — local x402 paid test APIs

`make demo` / `make demo-private` start one seller process **per endpoint**
(`wallet/scripts/live/x402.ts`), each on its own port, settling real Sepolia
USDC through the wallet's "x402 merchant" account (it needs a little Sepolia ETH
for gas). The setup prints each URL; they are also in
`~/.pi/wallet-sepolia/x402-<endpoint>.json` and in
`~/.pi/wallet-sepolia/env.sh` (`WALLET_X402_DEMO_URL`, `WALLET_X402_BLOGS_URL`,
`WALLET_X402_ENDPOINTS`). `make demo-stop` stops them.

| Endpoint | Port | Serves at | Legacy path | Returns | Price |
|---|---|---|---|---|---|
| Weather | `4021` | `http://127.0.0.1:4021/` | `/weather` | Static demo report | 0.01 USDC (`X402_PRICE`) |
| Hacker News | `4022` | `http://127.0.0.1:4022/` | `/blogs` | Front-page digest, 60s cache | 0.01 USDC (`X402_PRICE_BLOGS`) |

The launcher takes the first free port from 4021 upward (4021–4120) for each
seller. A request without `X-PAYMENT`
returns `402`; `wallet_x402_inspect` / `wallet_x402_pay` handle payment. If an
endpoint has no data (upstream down, no cache) it refuses with `503` before
settlement.
