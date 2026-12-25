# Wallet tool reference

Every tool the `pi-wallet` MCP server registers, with its arguments (`?` =
optional). Call it as `tools.mcp__pi_wallet__<tool>` in `codemode`.

Effect: **read** = read-only; **prompt** = opens the user's approval window
and waits; **state** = changes wallet state without moving funds.

Taken from the live server (`wallet/src/mcp/server.ts`, `shielded-tools.ts`,
`agent/*.ts`). If a call fails with unknown arguments, check with
`describeTool("mcp__pi-wallet__<tool>")`.

## Addresses, balances, status

| Tool | Arguments | Effect | Use for |
|---|---|---|---|
| `wallet_address` | none | read | Both addresses: `address` (public 0x), `private0zk`, `shieldedPublic0x` (if different), `routes`. |
| `wallet_status` | none | read | Public 0x, `private0zk`, active chain, public balance, policy caps, live sessions, 24h spend. Works without a valid policy. |
| `privacy_status` | none | read | Shielded signer: `addresses`, enabled, unlocked, Tor `transport`, `broadcastMode`, `linkability`, POI. |
| `private_balances` | none | read | Per token: `public`, `shielded`, `spendable`, `clearing`. Needs the signer unlocked. |
| `wallet_balance` | `chainIds?`, `tokens?` | read | Public native + ERC-20 balances with USD from the signed price table. |
| `wallet_accounts` | none | read | Public HD accounts and which one is selected. |
| `wallet_add_fund` | none | read | Public address, network, and EIP-681 payment URI for funding. |
| `wallet_doctor` | none | read | Health check: key, RPC, policy MAC, trading mode, bridge, shielded signer. |

## Sending money

| Tool | Arguments | Effect | Route |
|---|---|---|---|
| `prepare_payment` | `to`, `amount`, `token?` (required unless `amount` has a suffix like `20 USDC`; none → `needs_clarification`), `kind?` (`transfer_eth`\|`transfer_erc20`), `chainId?`, `sessionId?`, `memo?`, `waitForFinal?` | prompt | Public 0x → 0x/ENS. `to` must be a 0x or ENS name, not a contact name. `memo` is audit-only. |
| `prepare_transfer` | `amount`, `recipient`, `chainId?` | prompt | Legacy ETH-only alias of `prepare_payment`. Prefer `prepare_payment`. |
| `shield` | `token`, `amount`, `recipient?` (default own 0zk), `chainId?`, `waitForFinal?` | prompt | Public 0x → a 0zk (own or someone's). `token: "ETH"` wraps native ETH. |
| `private_transfer` | `token`, `amount`, `recipient`, `chainId?`, `waitForFinal?` | prompt (new or over-limit recipients) | Shielded → 0zk address or 0zk contact. Refuses 0x/ENS. |
| `unshield` | `token`, `amount`, `recipient` (`"self"` = own 0x), `chainId?`, `waitForFinal?` | prompt | Shielded → 0x/ENS/0x contact. Refuses 0zk. Makes the amount and recipient public. |
| `private_swap` | `tokenIn`, `tokenOut`, `amount`, `slippagePct?`, `chainId?`, `waitForFinal?` | prompt | Swap inside the shielded pool; output goes back to your 0zk. ETH is held as WETH. |
| `wallet_swap_quote` | `from`, `to`, `amount`, `slippagePct?` | read | Public swap quote from the signed router; `quoteId` valid 60 s. |
| `wallet_swap_execute` | `quoteId`, `intent?` | prompt | Execute a quote once (approval + swap in one window). |
| `wallet_buy_quote` | `token`, `spend`, `with?` (default ETH), `slippagePct?` (default 1) | read | Buy (or sell) any ERC-20 on the signed Uniswap V3 venue. Best route (all fee tiers, direct or via WETH), price impact, TWAP check, and a buy-then-sell-back simulation as this account. Returns `verdict`, `refusedAlways` (honeypot etc.), `policyFindings` (refused in guard), `warnings`; `quoteId` valid 60 s. Unlisted tokens only by contract address. |
| `wallet_buy_execute` | `quoteId`, `intent?` | prompt | Re-quotes and re-runs every check, then approval + swap in one window. Once per quote. |
| `wallet_x402_inspect` | `url`, `method?` | read | Does a URL need an x402 payment, and how much. |
| `wallet_x402_pay` | `url`, `method?`, `body?`, `maxAmount?`, `intent?` | prompt | Pay an x402 URL once (EIP-3009). Never retried automatically. |

`waitForFinal` defaults to true: the call waits for the user's decision and
returns the final status. Set it to false only to get the draft id at once,
then poll the matching status tool.

## Recipients and contacts

| Tool | Arguments | Effect | Use for |
|---|---|---|---|
| `resolve_recipient` | `input`, `kind?` (`public`\|`private`) | read | Name, alias, ENS, 0x, or 0zk → address and candidates. `kind` restricts matching to 0x or 0zk contacts. |
| `list_contacts` | none | read | Saved contacts with `addressKind` (`public 0x` / `private 0zk`), chain, and aliases. Notes are omitted. |

## Status and history

| Tool | Arguments | Effect | For |
|---|---|---|---|
| `draft_status` | `id` | read | A `prepare_payment` draft. |
| `transfer_status` | `id` | read | Alias of `draft_status`. |
| `private_draft_status` | `id` (24 hex chars) | read | A shielded draft: `pending_approval` → `generating_proof` (`proofProgress`) → `sending` → `submitted` → `confirmed`. |
| `wallet_swap_status` | `id` | read | A public swap by `quoteId` or `pollingId`. |
| `wallet_requests` | `limit?`, `pendingOnly?` | read | Recent agent actions and payment drafts. |
| `wallet_request_status` | `pollingId` | read | One request. |
| `wallet_tx_history` | `blocks?`, `limit?` | read | Payments and ERC-20 transfers. Gated by `showHistoryToModel`. |
| `wallet_tx` | `hash` | read | One transaction, decoded. |
| `wallet_disclosure` | `limit?` (1–20) | read | What the model, the RPC, and the chain saw for recent drafts. |

## Networks, tokens, prices, policy

| Tool | Arguments | Effect | Use for |
|---|---|---|---|
| `wallet_networks` | none | read | Configured chains, active chain, `policyAllowed`. |
| `wallet_switch_network` | `chainId?` or `name?` | state | Switch to a policy-allowed chain. Moves no funds. |
| `wallet_token_catalog` | `chainId?` | read | Common tokens with addresses, decimals, and caps. |
| `wallet_token_info` | `token` | read | On-chain token metadata. |
| `wallet_price` | `symbols` | read | USD prices: signed Chainlink feed read on-chain when configured, else the signed local table (`sources` says which). |
| `wallet_token_price` | `token` (symbol or address) | read | Live price of any token: Uniswap V3 quote vs ETH (or a priced policy token) + pool TWAP + Chainlink USD. No price API. |
| `wallet_policy` | none | read | The signed policy. Changing it is user-only (`/policy edit`, or `/policy sign` after editing the file); a denial can offer a narrow human-approved update. |
| `wallet_trading_mode` | none | read | Guard or beast, allowlists, rolling outflow. |
| `wallet_set_trading_mode` | `mode`, `intent?` | prompt (both directions) | Never switch to beast unless the user asked. |

## Accounts, signing, raw transactions

| Tool | Arguments | Effect | Use for |
|---|---|---|---|
| `wallet_account_create` | `label?`, `intent?` | prompt | New HD account. After Accept, Pi asks the user for their wallet password (never the model). |
| `wallet_account_select` | `address`, `intent?` | prompt | Switch the signing account. |
| `wallet_decode` | `payload?` or `typedData?` | read | Decode calldata or EIP-712 data and list risks. Use before signing foreign data. |
| `wallet_sign_message` | `message`, `chainId?`, `intent?` | prompt | EIP-191 signature. Refused if the full message does not fit the window (~6,000 chars). |
| `wallet_sign_typed_data` | `typedData`, `intent?` | prompt | EIP-712 signature; another chain's data, or data too large to show in full, is refused. |
| `wallet_send_transaction` | `to`, `data?`, `value?`, `chainId?`, `intent?` | prompt | Raw tx: decoded (nested batches included), threat-checked, held to the signed per-token caps and allowlists, simulated, then approved. Every calldata byte is shown (max ~2,800 bytes). Delegation-framework and self calls are refused: use the delegation/smart-account tools. |

## Yield vaults, smart account, delegations

| Tool | Arguments | Effect | Use for |
|---|---|---|---|
| `wallet_earn_markets` | none | read | Vaults signed into the policy. |
| `wallet_earn_positions` | none | read | Your vault shares and value. |
| `wallet_earn_supply` | `vault`, `amount`, `intent?` | prompt | Deposit (approval + deposit, one window). |
| `wallet_earn_withdraw` | `vault`, `amount` (or `"all"`), `intent?` | prompt | Withdraw. |
| `wallet_smart_account_status` | none | read | EIP-7702 status. |
| `wallet_smart_account_upgrade` | `action?` (`reset` to undo), `intent?` | prompt | Make the account a smart account (enables batching and delegations). |
| `wallet_delegation_create` | `delegate`, `permission`, `allowedTargets?`, `allowedMethods?`, `expiresInHours?`, `maxCalls?`, `intent?` | prompt | Let another account spend within caveats. Only when the user asks. Guard mode needs `expiresInHours` and room in the remaining outflow budget; the grant's exposure is recorded as outflow. |
| `wallet_delegations` | none | read | Delegations this wallet signed. |
| `wallet_delegation_revoke` | `hash`, `intent?` | prompt | Revoke one. |
| `wallet_delegation_redeem` | `delegation`, `to`, `value?`, `data?`, `intent?` | prompt | Use a delegation granted to this wallet. Signature and revocation are verified; the inner call gets threat and allowlist checks. |

`intent` is a short plain-language reason shown in the approval window. Fill
it with what the user asked for.

## Harness tools (not wallet)

| Tool | Use for |
|---|---|
| `read`, `write`, `edit`, `grep`, `find`, `ls` | Files in the repo. |
| `bash` | Shell commands, sandboxed: secret paths are hard denies and network is limited to allowed domains. Use it for what the user asks, e.g. `curl -s <url>` to open a link they pasted. |
| `sandbox_status` | Effective sandbox policy and session grants. |
| `sandbox_request_access` | `kind` (`read`\|`write`\|`domain`), `target`, `reason`: ask the user for a grant. |
| `codemode` | Run JavaScript that calls tools (`tools.<name>(args)`), including every wallet tool. |
| `automation_create`, `automation_list`, `automation_pause`, `automation_resume`, `automation_delete` | Manage durable automations (`at` / `every` / `cron` / `event` / `condition` triggers; `prompt` / `shell` / `code` / `payment` actions). Call inside codemode as `tools.automation_create({...})`. Payments need `condition`, `lifetime?`, `maxUses?`; a payment or shell automation opens a human popup at scheduling time that covers every run. |
| `automation_update` | `{ id, state?, name? }` — merge JSON state for the **next run** of a recurring task (each run receives run number, previous outcome and saved state). Trigger, action and authorization cannot be changed. |
| `automation_emit` | Push an `event` trigger: `{ server, event, args?, data? }`; use `server: "*"` to match any server. |
| `automation_fulfill` | `{ id, reason? }` — mark a `condition` automation met **only after verifying the condition from real data**; may release a human-signed payment. |
