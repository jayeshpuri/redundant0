# apis/ — local x402 paid test APIs

`make demo` / `make demo-private` start one seller process **per endpoint**, each
on its own port, so every API maps cleanly to a subdomain. The devnet prints
each URL; they are also in `.demo/state.json` (`x402.endpoints`) and in
`.demo/env.sh` (`WALLET_X402_DEMO_URL`, `WALLET_X402_BLOGS_URL`,
`WALLET_X402_ENDPOINTS`).

| Endpoint | Port | Serves at | Legacy path | Returns | Price |
|---|---|---|---|---|---|
| Weather | `4021` | `http://127.0.0.1:4021/` | `/weather` | Static demo report | 0.01 USDC (`X402_PRICE`) |
| Hacker News | `4022` | `http://127.0.0.1:4022/` | `/blogs` | Front-page digest, 60s cache | 0.01 USDC (`X402_PRICE_BLOGS`) |

Ports fall back to the next free one in 4021–4120 if the default is busy; override
with `X402_PORT_WEATHER` / `X402_PORT_BLOGS`. A request without `X-PAYMENT`
returns `402`; `wallet_x402_inspect` / `wallet_x402_pay` handle payment. If an
endpoint has no data (upstream down, no cache) it refuses with `503` before
settlement.
