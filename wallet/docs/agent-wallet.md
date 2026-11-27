# Agent wallet: MetaMask Agent Wallet parity

This wallet has the functions of MetaMask's **Agent Wallet** (the `mm` CLI and
its agent skill), self-hosted and testable on a local chain.

The rules are the same as for payments:

- The model can propose, but only a human approves.
- Every signature and every transaction opens the approval window.

## What maps to what

| MetaMask `mm` | Our MCP tool | Notes |
|---|---|---|
| `doctor` | `wallet_doctor` | Account, RPC/chain, policy MAC, mode, approval bridge, keystore, shielded signer. |
| `wallet list / create / select` | `wallet_accounts`, `wallet_account_create`, `wallet_account_select` | HD accounts in an encrypted keystore. See [Accounts](#accounts). |
| `wallet address / add-fund` | `wallet_address`, `wallet_add_fund` | `add-fund` returns an EIP-681 URI (turn it into a QR code). |
| `wallet balance` | `wallet_balance` | Native and ERC-20 balances, on several configured chains, in USD from the signed price table. |
| `wallet sign-message` | `wallet_sign_message` | EIP-191. Shows the full message, or refuses it if it does not fit the window. Does not count toward the outflow limit. |
| `wallet sign-typed-data` | `wallet_sign_typed_data` | EIP-712. Permits, Permit2, EIP-3009 and delegations are decoded and flagged. Typed data for another chain is refused. The full domain and message are shown, or the request is refused. |
| `wallet send-transaction` | `wallet_send_transaction` | Decode, threat check, guard/beast policy, simulation with balance changes, approval, send, receipt. |
| `wallet requests list / watch` | `wallet_requests`, `wallet_request_status` | Persisted queue with a `pollingId`. Approvals left pending by a restart expire; they are never resumed. |
| `wallet trading-mode get / set` | `wallet_trading_mode`, `wallet_set_trading_mode` | Either direction needs approval: it re-signs `agent.mode` in the policy. |
| `wallet policy get / template` | `wallet_policy` | Read-only for the agent. People edit the policy and sign it with `/policy sign`. |
| `transfer` | `prepare_payment` | Unchanged payment flow. |
| `swap quote / execute / status` | `wallet_swap_quote`, `wallet_swap_execute`, `wallet_swap_status` | Uses the Uniswap-V2-style router signed into the policy. See [Local swaps](#how-a-swap-works-locally). |
| `earn markets / positions / supply / withdraw` | `wallet_earn_*` | ERC-4626 vaults signed into the policy. |
| `decode` | `wallet_decode` | Calldata and typed data, with risks listed. |
| `price spot` | `wallet_price`, `wallet_token_price` | Signed Chainlink feeds read on-chain (fallback: the signed price table); any token by address through its Uniswap V3 pool. No external API. See [Buying any token](#buying-any-token). |
| (MetaMask swap/trending APIs) | `wallet_buy_quote`, `wallet_buy_execute` | Buy or sell any ERC-20 on the signed Uniswap V3 venue, with a honeypot/tax simulation, TWAP check and an unlisted-token cap. |
| `token assets` | `wallet_token_info` | On-chain name, symbol, decimals and code, plus catalog and policy membership. |
| `tx history`, `tx --hash` | `wallet_tx_history`, `wallet_tx` | Wallet requests plus on-chain ERC-20 transfers. Gated by `showHistoryToModel`. |
| x402 skill `inspect / pay` | `wallet_x402_inspect`, `wallet_x402_pay` | EIP-3009 `exact` scheme. Never retried automatically. |
| Smart Accounts Kit (delegations, ERC-7715 permissions) | `wallet_smart_account_status/upgrade`, `wallet_delegation_create/redeem/revoke`, `wallet_delegations` | EIP-7702 plus MetaMask's Delegation Framework, deployed from `@metamask/delegation-abis`. |
| ERC-7821 batching | automatic | With a smart account, approve + action is sent as one atomic transaction. |

**Not supported, because they need MetaMask's hosted services:**

- Hyperliquid perps and Polymarket;
- MetaMask's swap, bridge, price and trending APIs;
- Blockaid scanning (local heuristics stand in for it);
- mobile and email 2FA (the approval window stands in for it);
- Smart Transactions / MEV protection;
- Transaction Protection;
- `mm plugins`;
- cross-chain bridging.

From the terminal, every tool works through the CLI:

```bash
pi-wallet agent list
pi-wallet agent wallet_balance
pi-wallet agent wallet_swap_quote from=USDC to=ETH amount=50
```

In the CLI, approvals prompt on the same terminal.

## Guard and Beast

The signed policy can carry an `agent` section. A policy without one keeps
working and behaves as guard mode with a $0 outflow budget.

```json
"agent": {
  "mode": "guard",
  "allowlists": { "addresses": ["0x…"], "tokenRecipients": ["0x…"] },
  "outflow": { "windowHours": 24, "limitUsd": "1000" },
  "prices": { "ETH": "2000", "WETH": "2000", "USDC": "1" },
  "denylist": [],
  "venues": [
    { "chainId": 31337, "kind": "uniswap_v2", "name": "LocalSwap", "address": "0x…" },
    { "chainId": 31337, "kind": "erc4626", "name": "MockVault USDC", "address": "0x…" }
  ],
  "delegation": { "chainId": 31337, "delegationManager": "0x…", "statelessDeleGator": "0x…", "enforcers": { "…": "0x…" } }
}
```

| Finding | Guard | Beast |
|---|---|---|
| Malicious (threat check), denylisted address | refused | refused |
| Network, address or token recipient not allowlisted | refused | warning in the window |
| Rolling USD outflow above `limitUsd` (transfers, swaps, deposits, x402; every hop counts) | refused | warning |
| Unpriced outflow | refused | warning |
| Flagged (unlimited approval, permit, unknown function, batch, delegation change) | approval window shows why | same |

The allowlist rules:

- Verified contacts, policy tokens, signed venues and the signed
  DelegationManager are always allowlisted.
- To go beyond guard, the user edits the policy (`/policy sign`) or switches to
  beast, which itself needs an approval.

**Threat checks are local heuristics.**

Refused as malicious:

- calldata sent to an address without code;
- unlimited approvals, or `setApprovalForAll`, to an EOA;
- denylisted targets;
- typed data for another chain.

Flagged:

- unlimited approvals;
- permits;
- approval spenders that are not allowlisted;
- unknown functions;
- value sent to unknown functions;
- batches;
- delegation changes.

## How a swap works locally

`make demo` deploys `wallet/contracts/src/LocalSwap.sol`, a small AMM with the
Uniswap V2 Router02 interface (constant product, 0.3% fee). It seeds a
USDC/WETH pool with 200,000 USDC and 100 ETH, which is about $2,000 per ETH.
The router's address is signed into the policy as a `uniswap_v2` venue.

"Swap 50 USDC to ETH" then works like this:

1. **Quote.** `wallet_swap_quote` calls `router.getAmountsOut(50e6, [USDC, WETH])` on-chain.
   - It computes `minOut = out × (1 − slippage)` and the price impact against a tiny probe trade.
   - It returns a `quoteId` that is valid for 60 seconds.
2. **Re-quote.** `wallet_swap_execute` re-quotes and refuses if the output has dropped below `minOut`.
3. **Build.** It builds an exact-amount `approve(router, 50e6)` plus `swapExactTokensForETH(50e6, minOut, path, you, deadline)`.
4. **Check and approve.** Both calls go through decode, threat check, policy (the outflow counts $50) and simulation, then **one** approval window.
5. **Send.** With a smart account, both calls go out as one atomic transaction. Otherwise they are sent one after the other.
6. **Report.** The amount received is reported in the request.

No external API is involved; the price comes only from the pool. Because only
the Router02 interface is used, pointing the venue at a real Uniswap V2 router
on a fork or testnet works unchanged.

## Buying any token

`wallet_buy_quote` / `wallet_buy_execute` buy (or sell) any ERC-20 through a
Uniswap V3 router signed into the policy (`kind: "uniswap_v3"` with its
QuoterV2; `routerVersion: "02"` for SwapRouter02 on Sepolia/mainnet, `"v1"` for
the original SwapRouter the demo deploys). SwapRouter02 has no deadline in its
swap parameters, so the wallet always sends it `multicall(deadline, [swap, unwrap?])`
with a 20-minute deadline by chain time; native ETH in is sent as value to that
payable call and wrapped by the router. Every number comes from `eth_call`
on the wallet's own RPC; no price, token or aggregator API is contacted.

1. **Which token.** A symbol resolves only from trusted local sources: policy
   tokens, the built-in catalog, or a token list file pinned by SHA-256 in the
   policy (`agent.tokenList`, file `WALLET_TOKEN_LIST_FILE`, default
   `<WALLET_DIR>/tokenlist.json`). Anything else must be given by contract
   address. Its name and symbol are read from the contract, stripped of control
   and bidi characters, marked unverified, and flagged if the symbol copies a
   listed token (`symbol_impersonates_listed_token`). Ambiguous symbols are refused.
2. **Route and price.** QuoterV2 over every fee tier, direct or via WETH; the
   best output wins. Price impact is measured against a 1/1000 probe.
3. **Manipulation check.** Spot tick vs the pool's own TWAP (`pool.observe`)
   over `agent.tokenBuy.twapSeconds` (default 1800), or the pool's whole history
   when it is younger (minimum 60 s, with a `young_pool` warning).
4. **Safety simulation.** The runtime code of `contracts/src/TradeProbe.sol` is
   placed at your own address in an `eth_call` state override. In one call it
   buys through the router, measures what arrived, sells it all back and
   measures again, with your real balance and address. Nothing is broadcast.
   This catches honeypots (cannot sell back), buy and sell taxes, and buys that
   would revert.
   **Limits.** It is one `eth_call` at the latest block: the buy and the
   sell-back run in the same block, from the same caller, with no other
   transactions in between. Traps that only fire later pass it: sells blocked
   after a delay or a number of blocks, sell limits that start after N holders,
   an owner who blacklists or pauses after your buy, or logic keyed to
   `tx.origin`/a specific caller. That is why unlisted tokens are refused unless
   the signed policy sets `agent.tokenBuy.unlistedMaxUsd` (default `0`; the
   demo and live policies sign `$50` so the flow can be tried), and why owner
   powers stay a warning. A multi-block fork simulation from a fresh address would
   catch more; see [`mcp-residual-risk.md`](./mcp-residual-risk.md).
   The embedded bytecode is checked against a fresh build by
   `test/mcp/trade-unit.test.ts`; regenerate it with
   `node wallet/scripts/gen-trade-probe.mjs`.
5. **USD value.** Signed Chainlink feeds (`agent.priceFeeds`) are read
   on-chain and must be younger than `maxAgeSeconds` by block time; otherwise
   the signed `agent.prices` entry is used with a warning. The same live prices
   feed the outflow limit for every agent action.
6. **Execute.** `wallet_buy_execute` re-quotes and re-runs steps 2-5, reading
   the feeds again (a token owner can flip a switch, or the price can move,
   within the 60 s quote), then sends an exact approval plus the swap through
   the shared pipeline: one approval window, atomic with a smart account. When
   the human approves, the feeds are read a third time: the outflow limit and
   the unlisted-token cap are re-checked at those prices before anything is
   sent, and the outflow ledger records the value at send time.

| Finding | Guard | Beast |
|---|---|---|
| Simulation cannot buy, receives nothing, or `cannot_sell_back` (honeypot) | refused | refused |
| Unlisted token above `agent.tokenBuy.unlistedMaxUsd` (default `0`: unlisted refused) | refused | warning |
| Buy/sell tax above `maxTaxPct` (5), price impact above `maxPriceImpactPct` (10), TWAP deviation above `maxTwapDeviationPct` (5), symbol impersonation | refused | warning |
| No TWAP history or no simulation (RPC without state overrides) | refused for unlisted tokens, warning otherwise | warning |
| Unverified metadata; owner powers (mint, pause, blacklist) simulation cannot see | warning | warning |

Privacy: the RPC sees the `eth_call`s (which token you looked at, from which
IP); `make demo-private` sends them over Tor. The buy itself is a public
transaction from your 0x address. `make demo` deploys the canonical Uniswap V3
bytecode (from `@uniswap/v3-core` and `@uniswap/v3-periphery`) plus three demo
tokens with 0.3% WETH pools: `MEME` (normal, in the pinned demo token list),
`TRAP` (honeypot) and `TAX` (10% buy tax); their addresses are in
`.demo/env.sh` as `WALLET_DEMO_MEME/TRAP/TAX`.

## x402

`make demo` also runs `apis/src/server.mjs`, the local seller plus
facilitator for the cumulative paid-APIs folder (`apis/`; see
[`apis/README.md`](../../apis/README.md)). Each API has its own port and serves
at `/`: weather on `:4021/` and the Hacker News digest on `:4022/` (Algolia
front page, cached 60s), 0.01 USDC each. The URLs are in
`WALLET_X402_DEMO_URL`, `WALLET_X402_BLOGS_URL`, and `WALLET_X402_ENDPOINTS`.

`wallet_x402_pay` works like this:

1. It reads the 402 response and picks an `exact` requirement on the active chain whose asset is a policy token.
2. It checks `maxAmount`, the token's per-transaction cap, guard/beast and the outflow limit.
3. It takes the EIP-712 domain name and version from the token contract (`eip712Domain()` or `name()`/`version()`) and checks them against its `DOMAIN_SEPARATOR`. The seller's `extra` is only a fallback, and a mismatch is refused.
4. It asks once, showing every signed field (domain, from, to, value, validity window, nonce), then signs an EIP-3009 `TransferWithAuthorization` (MockUSDC implements EIP-3009 and EIP-2612).
5. It retries the request once with `X-PAYMENT`.
6. The facilitator settles on-chain and returns `X-PAYMENT-RESPONSE`.

Only https URLs are allowed, plus http on localhost. A failed payment is
reported, never retried.

## Smart account and delegations

`wallet_smart_account_upgrade` sends one self-sponsored EIP-7702 transaction
that points your EOA at MetaMask's `EIP7702StatelessDeleGator`. Your address
and key stay the same.

Because ethers stays at 6.13.1 (the Railgun SDK and the Tor gateway share that
copy), type-4 transactions are encoded in `agent/eip7702.ts`. The signed raw
transaction is decoded and compared with what you approved before it is sent.

Once upgraded:

- **Batching.** Multi-call actions (approve + swap, approve + deposit) go out as one atomic `execute(batchMode, calls)` self-call.
- **Delegations.** `wallet_delegation_create` signs a delegation (EIP-712, domain `DelegationManager`) with caveats enforced on-chain. The permission types follow ERC-7715:
  - `native-token-allowance`, `native-token-periodic`;
  - `erc20-token-allowance`, `erc20-token-periodic`;
  - optional `allowedTargets`, `allowedMethods`, expiry (`TimestampEnforcer`) and `maxCalls` (`LimitedCallsEnforcer`).

  In guard mode the delegate must be allowlisted, the grant must have an expiry, and its worst-case spend in one outflow window must fit the *remaining* rolling budget. For a periodic grant that is one cap per period that starts in the window. Because on-chain redemptions never reach the ledger, that exposure is recorded as outflow when the grant is signed.
- **Redeeming.** `wallet_delegation_redeem` lets this wallet act as the delegate: it calls `redeemDelegations`, and the delegator's caveats revert anything over the cap. The supplied delegation must be a root delegation whose EIP-712 signature recovers to its delegator and that is not revoked on-chain. The inner call is threat-checked and allowlist-checked like a direct call, and it counts toward the outflow limit when the delegator is one of this wallet's accounts. The delegate pays the gas, which is the "gasless for the delegator" relayer pattern.
- **Revoking.** `wallet_delegation_revoke` calls `disableDelegation`.

## Accounts

| Store | What it holds |
|---|---|
| `key` (0600) | The original account, shown as "imported". |
| `keystore.json` | An encrypted HD mnemonic (ethers JSON keystore), created by the first `wallet_account_create`. Accounts use `m/44'/60'/0'/0/i`. Its password comes from `WALLET_PASSWORD_FILE` (0600), never from a tool argument. |
| `wallets.json` | The account list and which account is selected. No secrets. |

## Files

`WALLET_DIR` holds the following:

| File | What it is |
|---|---|
| `requests.jsonl` | The request queue (no signatures). |
| `outflow.jsonl` | The rolling USD outflow. |
| `delegations.jsonl` | Delegations this wallet signed. |
| `tokenlist.json` | Optional Uniswap-format token list; used only when its SHA-256 matches `agent.tokenList`. |
| `wallets.json`, `keystore.json` | Accounts. |

## Tests

| Test | Covers |
|---|---|
| `wallet/test/mcp/agent-unit.test.ts` | Decoder, policy rules, request store, EIP-7702 encoding, caveat layouts, x402 helpers. |
| `wallet/test/mcp/agent.test.ts` | Signatures, raw transactions, guard/beast, outflow, accounts and requests, on Anvil with a fake approval bridge. |
| `wallet/test/mcp/defi.test.ts` | Swap, earn and x402 against the real devnet contracts and seller. |
| `wallet/test/mcp/smart-account.test.ts` | 7702 upgrade, atomic batch, delegation create/redeem/over-cap/revoke, with two wallets. |
| `wallet/test/mcp/trade.test.ts` | Buy any token on real Uniswap V3 bytecode: live price, normal buy, honeypot, buy tax, unlisted cap, USDC multi-hop, sell for native ETH, feed moves between quote and execute and while the window is open, send-time ledger value, stale feed, TWAP manipulation, malformed input. |
| `wallet/test/mcp/trade-router02.test.ts` | The same on canonical SwapRouter02 bytecode (`routerVersion: "02"`, as live Sepolia pins): native ETH in and out, USDC multi-hop, honeypot, and the multicall deadline actually enforced. |
| `wallet/test/mcp/trade-unit.test.ts` | Buy decisions, V3 paths, router selectors, sanitization, schema, pinned token list, embedded probe vs fresh build. |
| `wallet/contracts/test/Devnet.t.sol` (`forge test`) | AMM math, slippage, EIP-3009 single use, vault yield. |
| `wallet/contracts/test/Trading.t.sol` (`forge test`) | Demo token behaviours (normal, honeypot, buy tax), liquidity callback guard, mock feed. |
