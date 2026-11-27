# apis/ — cumulative x402 paid test APIs

This folder accumulates every local paywalled HTTP API used to exercise the
wallet's x402 layer (signed policy → guard/beast checks → human approval
window → EIP-3009 signature → settlement). `make demo` runs one seller that
serves all of them; the client tools (`wallet_x402_inspect`,
`wallet_x402_pay`) are URL-generic, so a new entry needs no client changes.

| Endpoint | Path | Upstream | Price env (base units) |
|---|---|---|---|
| Weather report | `/weather` | none (static demo data) | `X402_PRICE` (10000 = 0.01 USDC) |
| Hacker News digest | `/blogs` | Algolia HN front page, 60s cache | `X402_PRICE_BLOGS` (10000) |

## Payment flow (shared by every entry)

1. `GET <path>` without `X-PAYMENT` → `402` with an `exact` requirement
   (`asset` = USDC, `payTo` = the demo merchant, `network` from `X402_NETWORK`).
2. The wallet signs an EIP-3009 `TransferWithAuthorization` and retries once
   with the base64 `X-PAYMENT` header.
3. The seller prepares the endpoint's data **first**; only then does it
   verify the authorization and settle on-chain via the facilitator key.
   If the endpoint has no data (upstream down, no cache) the request is
   refused with `503` **before** settlement — money never moves for an empty
   response. A stale cached digest is served with `"stale": true`.

## Adding entry N+1 (an AI API, a paid search, …)

1. Create `src/endpoints/<name>.mjs` exporting
   `{ path, description, price: { env, default }, mimeType, async handler(env) }`.
   The handler returns the JSON body to serve; throw `UnavailableError`
   when there is nothing to serve.
2. Import it in `src/registry.mjs` and append it to `endpoints`.
3. Add coverage: offline unit tests in `test/` for the handler/normalizer,
   and the paid flow in `wallet/test/mcp/defi.test.ts` (spawn `apis/src/server.mjs`
   like the weather case; use a fixture env such as `X402_HN_FIXTURE` to stay
   hermetic).

## Layout

```
apis/
├── README.md
├── src/
│   ├── server.mjs         # HTTP dispatch + paywall + settlement ordering
│   ├── facilitator.mjs    # EIP-3009 verify + on-chain settle (shared)
│   ├── registry.mjs       # the cumulative endpoint list
│   └── endpoints/         # one file per paid API
└── test/                  # node --test, offline (fixtures, no RPC)
```

## Devnet env (set by `wallet/scripts/devnet/devnet_lib/contracts.py`)

`X402_RPC_URL`, `X402_USDC`, `X402_PAY_TO`, `X402_FACILITATOR_KEY`,
`X402_PORT`, `X402_NETWORK`, plus per-endpoint prices. Optional:
`X402_HN_TTL_MS` (cache lifetime), `X402_HN_FIXTURE` (serve a JSON file
instead of the network — offline demos and tests).

Devnet only. Never point this seller at real funds; the facilitator key is
a public demo account.
