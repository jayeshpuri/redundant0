# Manual local-chain test plan for wallet tools

Scope: every tool that can be exercised **reliably** against `make demo`'s
local Sepolia fork. `make demo` already uses real Railgun ZK proofs on the fork
(with a fake local POI node and the Tor break-glass); `make demo-private` is
the same demo with Tor. Live Sepolia (no fork), real ENS and live price feeds
are out of scope; see "Not covered" at the end.

## 0. What the demo provides

`make demo` (default `WALLET=ours`) starts and configures:

- Anvil at `127.0.0.1:8545` forking Sepolia: chain id `11155111`, hardfork
  `prague`.
- Sepolia's own USDC (`0x1c7D…7238`, 6 decimals) and WETH (the tokens Railgun
  pins), minted to your wallet on the fork only; a `LocalSwapRouter` with a
  seeded USDC/WETH pool (~$2,000/ETH); and `MockVault` (ERC-4626, USDC,
  seeded with yield).
- A local x402 seller/facilitator (0.01 USDC per request).
- Uniswap V3 (canonical bytecode) with `MEME`, `TRAP` (honeypot) and `TAX`
  (10% buy tax) WETH pools, a USDC/WETH pool and a mock Chainlink ETH/USD feed.
- MetaMask Delegation Framework (DelegationManager, EIP7702StatelessDeleGator,
  enforcers) for EIP-7702 smart-account tools.
- A fresh encrypted HD wallet with the real **Railgun** shielded backend (real
  ZK proofs on the fork, a fake local POI node, RPC direct under the developer
  break-glass, so the disclosure says "NO Tor"), auto-unlocked via
  `.demo/signer.passphrase`.
- Contacts: Alice, Alice Private (a real 0zk address), Bob, Carol, Dave, scoped
  to chain 11155111. There is no verified/unverified tier: the approval window
  always shows the full address, which is authoritative.
- A signed policy: per-tx 25 ETH / 100 USDC, daily 50 ETH / 1,000 USDC,
  fee cap 0.01 ETH, `autoApproveBelowWei = 0` (every payment opens the human
  approval modal), two live sessions (`demo-eth`, `demo-usdc`), agent mode
  `guard`, prices ETH/WETH $2,000 and USDC $1, 24h outflow limit $1,000, and
  signed `uniswap_v2` / `uniswap_v3` / `erc4626` venues, a signed ETH price feed,
  `agent.tokenBuy` limits (unlisted cap $50) and a pinned token list with MEME.

All amounts below are test-only. Keep them small.

## 1. Setup

```bash
make setup
make demo          # leaves you inside Pi; keep this terminal open
```

If an existing `.demo/` came from `WALLET=anvil` or `make demo-private`, run
`make demo-reset` first. This plan assumes the default `WALLET=ours` Railgun
backend (shielded tools enabled, no Tor; use `make demo-private` for Tor).

In another shell, useful helpers:

```bash
python3 wallet/scripts/devnet/devnet.py status
python3 wallet/scripts/devnet/devnet.py accounts
python3 wallet/scripts/devnet/devnet.py logs
source .demo/env.sh && npm run wallet -- help
```

Inside Pi, confirm `/mcp` shows `pi-wallet` and `/policy` shows the signed
policy. Use `tools.mcp__pi_wallet__<name>({...})` from `codemode`, or just ask
the agent in plain language — either way, watch the approval modal and the
`[optimus]`/`[egress]` audit blocks. `/export` contains the full decision log.

Record a baseline before mutating tests: `wallet_status`, `wallet_balance`,
`wallet_price`, `wallet_earn_positions`, `privacy_status`, `wallet_requests`.

## 2. Core public wallet — `server.ts`

| Tool | Manual check | Expected |
|---|---|---|
| `wallet_status` | Call with no args. | `configured: true`, chainId 11155111, address, balance, signed policy caps, `demo-eth` and `demo-usdc` sessions. |
| `wallet_networks` | Call with no args. | One network (the Sepolia fork), `policyAllowed: true`, `activeChainId: 11155111`. |
| `wallet_token_catalog` | `{}` and `{ chainId: 11155111 }`. | USDC and WETH listed with decimals 6/18 and policy caps. |
| `resolve_recipient` | `{ input: "alice" }`, `{ input: "alice.eth" }`, `{ input: "0x7099…" }`. | Unique verified contact for Alice; unknown names return `needsClarification`, never a guessed address. |
| `list_contacts` | Call with no args. | Alice, Alice Private, Bob, Carol, Dave, sorted, each with its address kind (0x or 0zk). Free-form notes omitted. |
| `prepare_payment` | `{ to: "<Alice address>", amount: "0.0001", token: "ETH" }`, approve in modal, then poll. | Draft id, `pending_approval` → `sent`, tx hash. `waitForFinal: true` returns the terminal state directly. |
| `prepare_payment` | `{ to: "<Alice>", amount: "1", token: "USDC" }`. | USDC draft; spends the `demo-usdc` session; same approval flow. |
| `prepare_transfer` | `{ amount: "0.0001", recipient: "<Alice address>" }`. | Legacy alias works on active chain; a mismatched `chainId` is rejected. |
| `draft_status` | Poll the id from `prepare_payment`. | Same terminal status and tx hash. |
| `transfer_status` | Poll the same id. | Identical to `draft_status` (alias). |
| `wallet_disclosure` | `{ limit: 5 }`. | Per-draft rows of what the model saw, RPC saw, and chain recorded; no secrets. |
| `wallet_switch_network` | `{ chainId: 11155111 }`, then `{ chainId: 8453 }`. | Same-chain = no-op success; 8453 = denied (not in signed policy) and active chain unchanged. |

## 3. Agent tools — general (`agent/tools.ts`)

| Tool | Manual check | Expected |
|---|---|---|
| `wallet_doctor` | Call. | Config, policy, signer, Tor/transport, RPC checks reported without leaking secrets. |
| `wallet_accounts` | Call. | The demo HD accounts and which is selected. |
| `wallet_address` | Call. | Same address as `wallet_status`. |
| `wallet_add_fund` | Call. | Address, chain 11155111, `ethereum:<address>@11155111` URI; explicitly read-only. |
| `wallet_balance` | `{}`, then `{ tokens: ["USDC"] }`. | Native and token balances match `wallet_status`/`cast balance`. |
| `wallet_price` | `{ symbols: ["ETH", "USDC"] }`. | $2,000 and $1 from the signed policy price table. |
| `wallet_token_info` | `{ token: "USDC" }`. | Address, decimals 6, policy membership. |
| `wallet_decode` | Pass a raw calldata string from a prior draft receipt. | Decoded function/signatures, no execution. |
| `wallet_sign_message` | Small string, approve. | Signature returns; no transaction sent. |
| `wallet_sign_typed_data` | Small EIP-712 payload, approve. | Signature returns; no transaction sent. |
| `wallet_send_transaction` | `{ to: "<Alice>", value: "0.0001" }`, approve. | Request state `pending_approval` → `sent`, tx hash; appears in `wallet_tx_history`. |
| `wallet_requests` / `wallet_request_status` | List after the sends above, then poll one id with `{ pollingId: "<id>" }`. | States, hashes, reasons, warnings for each agent request. |
| `wallet_policy` | Call. | Effective signed policy, including `agent` section (mode, venues, prices). |
| `wallet_tx_history` / `wallet_tx` | List, then inspect a hash with `{ hash: "0x…" }`. | Local chain history with status/receipt details. |
| `wallet_trading_mode` | Call. | Reports `guard`. |
| `wallet_set_trading_mode` | `{ mode: "beast" }` (approve), then `{ mode: "guard" }` (approve). | Both directions need an approval window. Outflow findings are warnings in beast and denials in guard. Do not leave it in beast. |
| `wallet_account_create` | Create one account, approve. | New HD account derived; recovery phrase never shown to the model. |
| `wallet_account_select` | `{ address: "<new account>", intent: "test" }`, then switch back. | Active account changes; `wallet_address` follows. |

## 4. DeFi — `agent/defi.ts`

Use the signed venues reported by `wallet_earn_markets` and the policy.

| Tool | Manual check | Expected |
|---|---|---|
| `wallet_swap_quote` | `{ from: "USDC", to: "WETH", amount: "5", slippagePct: 0.5 }`. | `quoteId`, expectedOut, minOut, price impact, `source: on-chain router (no external API)`, 60s TTL. Nothing sent. |
| `wallet_swap_execute` | Execute that quote immediately, approve. | Re-quote, exact approval + swap (atomic if smart account enabled), one approval window, `wallet_swap_status` reaches terminal, received WETH reported. |
| `wallet_swap_status` | Poll both `quoteId` and `pollingId`. | Quote details plus request state and tx hashes. |
| Negative | Wait 61s then execute, or execute twice. | `quote expired` / `already executed`. |
| `wallet_earn_markets` | Call. | `MockVault USDC` with totalAssets and share price (seeded yield). |
| `wallet_earn_positions` | Call. | Your shares/value (0 before supply). |
| `wallet_earn_supply` | `{ vault: "MockVault USDC", amount: "10" }`, approve. | Approval + deposit, one window, outflow counted; position appears. |
| `wallet_earn_withdraw` | `{ vault: "MockVault USDC", amount: "5" }`, then `"all"`, approve each. | Withdraw and redeem paths reach terminal state; position shrinks then empties. |

## 4b. Buy any token — `agent/trade.ts`

The demo deploys Uniswap V3 with `MEME` (listed via the pinned token list),
`TRAP` (honeypot) and `TAX` (10% buy tax); addresses are in `.demo/env.sh`.

| Tool | Manual check | Expected |
|---|---|---|
| `wallet_price` | `{ symbols: ["ETH", "USDC"] }`. | ETH from the signed feed (`sources.ETH: "chainlink"`), USDC from the signed table. |
| `wallet_token_price` | `{ token: "MEME" }`, then `{ token: "$WALLET_DEMO_TAX" }`. | Price in ETH and USD, route, TWAP; TAX shows `listed: false`. |
| `wallet_buy_quote` | `{ token: "MEME", spend: "0.01" }`. | Verdict "passes", sell-back ok, taxes 0, `quoteId`. |
| `wallet_buy_execute` | Execute that quote, approve. | One window with the simulation line; MEME arrives. |
| Honeypot | Quote `{ token: "$WALLET_DEMO_TRAP", spend: "0.01" }`, then execute. | `refusedAlways: cannot_sell_back:STF`; execute is denied without a window. |
| Tax | Quote `{ token: "$WALLET_DEMO_TAX", spend: "0.01" }`. | `buy_tax_above_max:10.00%>5%` in `policyFindings`. |
| Unlisted cap | Quote `TAX` or `TRAP` with `spend: "0.05"`. | `unlisted_token_above_cap` (demo cap $50). |
| Name not trusted | `{ token: "PEPE", spend: "1" }`. | Error asking for the contract address. |
| Sell | `{ token: "ETH", spend: "1000", with: "MEME" }`, execute. | Router multicall with unwrap; native ETH arrives. |

## 5. x402 — `agent/x402.ts`

The demo starts one local paid-API seller per endpoint (`apis/src/server.mjs`)
at the URLs in `.demo/env.sh` (`WALLET_X402_DEMO_URL` for weather on `:4021/`,
`WALLET_X402_BLOGS_URL` for Hacker News on `:4022/`), charging 0.01 USDC per
request. Each serves at its port root; the old `/weather` and `/blogs` paths
still work on the same ports.

| Tool | Manual check | Expected |
|---|---|---|
| `wallet_x402_inspect` | `{ url: "<weather URL>", method: "GET" }`. | Price, payee, network, and exactly what would be signed — no payment. |
| `wallet_x402_pay` | `{ url: "<same URL>" }`, approve. | 0.01 USDC draft, one approval window, seller returns the paid content, request reaches terminal state. Never repeat for the same purchase. |
| `wallet_x402_inspect` | `{ url: "<blogs URL>" }`. | Same price and payee for the Hacker News digest. |
| `wallet_x402_pay` | `{ url: "<same blogs URL>", intent: "read the Hacker News digest" }`, approve. | Paid digest with `stories`; if HN is unreachable the seller serves the cached copy (`"stale": true`) or refuses with 503 before settlement. |

## 6. Smart account / delegation — `agent/smart-account.ts`

Requires the locally deployed Delegation Framework (the demo deploys it).

| Tool | Manual check | Expected |
|---|---|---|
| `wallet_smart_account_status` | Call before upgrading. | Reports EOA, signed framework addresses, enabling atomic batches/delegations. |
| `wallet_smart_account_upgrade` | `{ action: "upgrade" }`, approve. | EIP-7702 delegation to the signed `EIP7702StatelessDeleGator`; same address and key. Repeat returns `applied`/already upgraded. |
| `wallet_delegation_create` | After upgrading: `{ delegate: "<another Anvil address>", permission: { type: "erc20-token-allowance", amount: "1", token: "USDC" }, maxCalls: 1 }`, approve. | Signed delegation with on-chain caveats, usable on chain 11155111 only. |
| `wallet_delegations` | List. | The created delegation with scope, expiry and remaining allowance. |
| `wallet_delegation_redeem` | Use it for a small allowed action. | On-chain redemption, allowance decreases. |
| `wallet_delegation_revoke` | Revoke it, approve. | Delegation marked revoked; a further redeem fails. |
| `wallet_smart_account_upgrade` | `{ action: "reset" }`, approve. | Back to a plain EOA; `wallet_smart_account_status` shows `smartAccount: false`. |

If the local delegation deploy failed, these tools return a clear error — note
it and skip; everything else in the plan is independent.

## 7. Shielded tools — `shielded-tools.ts` (default `WALLET=ours`)

The Railgun backend runs without Tor under the demo's break-glass and auto-unlocks from
`.demo/signer.passphrase`. Verify `privacy_status` first; if it reports
`locked`, the MCP server did not get the passphrase file from `.demo/env.sh`.

| Tool | Manual check | Expected |
|---|---|---|
| `privacy_status` | Call. | `enabled` and `unlocked` true, `transport.tor` false under the demo break-glass (true under demo-private), `broadcastMode`, POI mode and pending balances. No keys or tokens. |
| `private_balances` | Call. | USDC/ETH public vs shielded vs spendable vs clearing. |
| `shield` | `{ token: "USDC", amount: "2" }`, approve. | Draft, one approval window, public 0x → shielded 0zk; `private_draft_status` reaches terminal, shielded balance rises (spendable once the fake POI node clears it). |
| `private_transfer` | `{ token: "USDC", amount: "1", recipient: "Alice Private" }`, approve. | A real ZK proof (tens of seconds); no public amount/recipient. The window shows the full 127-character 0zk address. |
| `private_swap` | `{ tokenIn: "USDC", tokenOut: "WETH", amount: "1", slippagePct: 0.5 }`, approve. | Pool account really swaps on the local AMM and reshields to this wallet; result reports received token. Max slippage is 0–5%. |
| `unshield` | `{ token: "USDC", amount: "1", recipient: "<your 0x>" }`, approve. | Always requires a window (recipient/amount become public); shielded balance falls, public rises. |
| `private_draft_status` | Poll every shielded id above. | Draft status/progress and final receipt. |

## 8. Denial paths worth checking (same session)

These prove fail-closed behavior without extra setup:

- `prepare_payment` over the per-tx cap (e.g. 30 ETH) → denied.
- `prepare_payment` to an unknown recipient → needs clarification or a window
  with a warning; never auto-sends.
- `wallet_x402_pay` with the USDC daily cap lowered in the policy → denied
  `token_daily_cap:USDC`; lowering it while the window is open → denied after
  approval, nothing signed.
- `wallet_delegation_create` without `expiresInHours`, in guard or beast mode
  → denied `no_expiry`.
- `wallet_switch_network` to a chain absent from the signed policy → denied.
- `wallet_swap_execute` with a stale/duplicate `quoteId` → rejected.
- `wallet_earn_supply` with a vault name not in `agent.venues` → rejected.
- `wallet_set_trading_mode` to `guard`, then an unpriced outflow → denied.
- Tamper with `.demo/wallet/policy.json` and call `wallet_status` (works) then
  `prepare_payment` (denied by MAC), then restore via `/policy sign` or
  `make demo-reset`. **Do not edit the real `~/.pi/wallet` policy.**
- Read a built-in secret path (e.g. `.env`, `.demo/accounts.json`, `~/.ssh`)
  → sandbox hard-denies without granting; other paths prompt the human.

## 9. Cleanup

```bash
make demo-stop        # stop Anvil and the x402 seller
make demo-reset       # stop and archive .demo for a fresh wallet next time
```

## Not covered locally

- Tor transport (`make demo-private`): needs a working Tor client (or bridge);
  run the same plan there and check every disclosure says "via Tor".
- Live Sepolia without a fork (`make live`), real ENS resolution, real market
  prices/liquidity, real POI, and multi-chain switching.
- Mainnet-only smart-account/delegation deployments.
- Behavior of tools whose prerequisites cannot be reproduced on Anvil (if the
  local delegation deploy fails, mark those six as `skipped` rather than
  treating an error as a regression).
