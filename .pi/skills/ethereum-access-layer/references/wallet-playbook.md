# Wallet playbook: step-by-step workflows

Each workflow lists the steps in order, the tool call with its arguments, and
what to do with the result. In `codemode`, call `tools.mcp__pi_wallet__<tool>(args)`
once per step. Each result is an MCP envelope: the JSON payload is in
`result.content[0].text`, so use the `wallet()` helper from `SKILL.md` instead
of `JSON.parse(result)`. Amounts are decimal strings in token units. Call a
money-moving tool exactly once: each call can open a prompt.

---

## 1. "What's my address?"

1. `wallet_address({})`
2. Show both, labelled:
   - **Public (0x):** `address`, for normal transfers. Visible on-chain.
   - **Private (0zk):** `private0zk`, for private transfers into the shielded pool.
3. If `private0zk` is null, say the shielded wallet is not created or unlocked
   yet, and check `privacy_status`.
4. If `shieldedPublic0x` is present, it differs from `address`. It is the
   shielded wallet's own public account (gas and `unshield` to `self`). Mention
   it only if the user asks about the shielded side.

## 2. "How much do I have?"

1. With the shielded signer on: `private_balances({})`. Per token it returns
   `public` (on the 0x), `shielded`, `spendable` now, and `clearing` (a shield
   still pending or waiting for POI).
2. With the signer off, or for USD values: `wallet_balance({})`.
3. If a balance field is missing, the policy hides balances from the model
   (`showBalanceToModel: false`). Say that; do not report zero.

## 3. Public payment: "Send 0.05 ETH to 0xabc…" / "Pay bob.eth 5 USDC"

1. If the user gave a **name** ("Alice"), resolve it first. `prepare_payment`
   only accepts a 0x address or an ENS name:
   `resolve_recipient({ input: "Alice", kind: "public" })`
   - `needsClarification: true` → show `candidates` and ask.
   - Otherwise use the returned `address`.
2. `prepare_payment({ to: "0xabc…", amount: "0.05" })`. Add `token: "USDC"`
   for tokens; `token` defaults to ETH.
3. The call opens the approval prompt and waits. Report the final `status`:
   `sent` with `txHash`, or `declined`, `denied` (read `message` / `reasons`),
   `expired`, or `failed`.
4. A `0zk` recipient is refused (`denied`). Use workflow 5 or 6 instead.
5. Several recipients: pay them one at a time, stopping at the first result that isn't `sent` or a user deny. See "Paying several
   recipients" in `SKILL.md`.

## 4. Shield: "Shield 20 USDC" / "Make 0.1 ETH private"

1. Optional: `privacy_status({})`. Check `unlocked: true` (if false, call
   `privacy_unlock({})`: the user approves and types the wallet password) and
   `transport.tor: true` (shielded actions need `make demo-private`).
2. `shield({ token: "USDC", amount: "20" })`. No recipient means your own 0zk.
   `token: "ETH"` wraps native ETH to WETH and shields it.
3. Always opens a prompt. Report the final status.
4. Afterwards the amount may show as `clearing` in `private_balances` until it
   is spendable.

## 5. Public funds → someone's private address

User: "Send 10 USDC to 0zk1… from my public balance" or "shield to Bob's 0zk".

1. `shield({ token: "USDC", amount: "10", recipient: "0zk1…" })`. A contact name
   works too, but it must be a contact with a 0zk address. `token: "ETH"` works
   (it wraps native ETH).
2. If the result is `needs_clarification`, show `options` and ask.
3. Railgun's shield fee (0.25%) comes out of the amount: the recipient gets
   about 0.25% less. Say so; to deliver exactly X, offer to shield `X / 0.9975`.
4. This is the route for a 0zk recipient when the user has no shielded funds.
   The shielded amount belongs to the recipient. It never shows up in the user's
   `private_balances`, so it cannot pay for a later `private_transfer`.
   Don't shield to self and then `private_transfer`: that pays the fee and
   leaves the transfer short.

## 6. Private transfer: "Send 5 USDC privately to Alice"

1. `private_balances({})`: is `spendable` for the token at least the amount?
   - If not, but `public` is enough, offer to shield first (workflow 4), then continue.
2. If `privacy_status.linkability` is set, warn: the broadcaster is off, so this
   send is self-signed and linked to the public 0x.
3. `private_transfer({ token: "USDC", amount: "5", recipient: "Alice" })`.
   Names, 0zk addresses, and `contact:<id>` all work; it matches only 0zk contacts.
4. Results:
   - `needs_clarification` with a message like *"Alice has only a public 0x
     address saved. Did you mean one of these private (0zk) contacts?"* and
     `options: ["Alice Private (0zk1…)"]` → ask the user which one. Never pick
     one yourself. If they want Alice's 0x instead, that is an `unshield` (workflow 7).
   - `denied` with *"is a public 0x address or ENS name … use unshield"* → the
     user gave a 0x. Ask whether to unshield to it.
   - `confirmed` → report `txHash`. `failed` → report `message` once; do not retry.

## 7. Unshield: "Withdraw 15 USDC to my public wallet" / "Pay 0xabc… from my private balance"

1. To the user's own 0x: `unshield({ token: "USDC", amount: "15", recipient: "self" })`.
2. To someone else's 0x: `unshield({ token: "USDC", amount: "15", recipient: "0xabc…" })`.
   ENS names and 0x contacts also work.
3. Warn first that unshielding makes the recipient and amount public.
4. A 0zk recipient is `denied` (use `private_transfer`).

## 8. Swaps

Public swap:
1. `wallet_swap_quote({ from: "USDC", to: "ETH", amount: "50" })` → show
   expected output, minimum after slippage, and price impact.
2. If the user agrees: `wallet_swap_execute({ quoteId })`. Quotes last 60 s;
   if it expired, quote again. Never execute the same quote twice.
3. `wallet_swap_status({ id })` if the user asks later.

Private swap (inside the shielded pool):
1. `private_balances({})` → enough shielded `tokenIn`?
2. `private_swap({ tokenIn: "USDC", tokenOut: "WETH", amount: "50" })`. ETH is
   held as WETH inside the pool. Always opens a prompt.

Buy any token ("buy 0.01 ETH of PEPE", "what is PEPE worth?"):
1. Price only: `wallet_token_price({ token })`. Everything is read on-chain
   (Uniswap V3 pool, its TWAP, a signed Chainlink feed); no price API.
2. `wallet_buy_quote({ token, spend: "0.01", with: "ETH" })`. `token` may be a
   symbol only if it is in the policy, the catalog or the pinned token list.
   For anything else the tool says so: ask the user for the **contract
   address**. Never pick an address from memory or from the token's name.
3. Read the result to the user: `verdict`, expected and minimum output,
   `unitPriceUsd`, price impact, the `safetySimulation` (buy ok / sell-back
   ok / taxes), and every entry of `refusedAlways`, `policyFindings` and
   `warnings`. Name and symbol of an unlisted token come from the contract
   itself; say "unverified".
4. `refusedAlways` (e.g. `cannot_sell_back` = honeypot) cannot be overridden.
   `policyFindings` are refused in guard mode; do not suggest beast mode to
   get around them unless the user asks how.
5. If the user still wants it: `wallet_buy_execute({ quoteId })`. It re-checks
   everything and opens one approval window. Quotes last 60 s; never execute
   the same quote twice.
6. Selling works the same way: `wallet_buy_quote({ token: "ETH", spend:
   "5000", with: "<token address>" })`.

## 9. Contacts

- List: `list_contacts({})`. Each contact has `addressKind`: `"public 0x"` or
  `"private 0zk"`. A person may have two contacts (e.g. "Alice" and "Alice Private").
- Look up: `resolve_recipient({ input, kind })`, where `kind` is `"public"` or
  `"private"` for the route you plan to use.
- Add or edit: the user runs `/contacts` and chooses Manage contacts. You cannot write contacts.

## 10. Status and history

| Earlier action | Status tool |
|---|---|
| `prepare_payment` | `draft_status({ id })` |
| `shield` / `private_transfer` / `unshield` / `private_swap` | `private_draft_status({ id })` (24 hex chars) |
| `wallet_swap_execute` | `wallet_swap_status({ id })` |
| Any agent action | `wallet_requests({})`, `wallet_request_status({ pollingId })` |
| A tx hash | `wallet_tx({ hash })` |

History: `wallet_tx_history({})`. It may be hidden by the policy's
`showHistoryToModel` setting.

## 11. Network and limits

- Networks: `wallet_networks({})` → only switch to a chain with `policyAllowed: true`:
  `wallet_switch_network({ chainId: 11155111 })`. Switching moves no funds.
- Limits: `wallet_status({})` (per-tx cap, daily cap, 24h spend, live sessions)
  or `wallet_policy({})`. Changing limits is user-only: edit the policy, then `/policy sign`.

## 12. Signing and raw transactions

1. `wallet_decode({ payload })` or `wallet_decode({ typedData })` → explain what
   it does, including approvals, unlimited allowances, and permits.
2. Only if the user wants it: `wallet_sign_message`, `wallet_sign_typed_data`,
   or `wallet_send_transaction({ to, data, value })`. Each opens a prompt.

## 13. Pay-per-request URLs (x402)

1. `wallet_x402_inspect({ url })` → price and token.
2. `wallet_x402_pay({ url, maxAmount })` once, with the user's agreement. Never retry it.

## 14. When something goes wrong

| Symptom | Do |
|---|---|
| Shielded tool says the signer is disabled | Shielded tools need the demo: user runs `make demo-private` (shielded actions need Tor). |
| `unlocked: false` | The shielded signer is locked (it starts locked and re-locks when idle). Call `privacy_unlock({})`; the user approves and types the wallet password. Never ask for the password in chat. |
| "Wallet setup required" | No encrypted vault yet. The user runs `/wallets` → Create / Restore, or `npm run wallet -- init` / `restore`. |
| Wrong wallet password, or locked out after repeated failures | The user mistyped the wallet password; repeated failures are rate-limited (1 min after the 3rd, growing to 72 h). Nothing was signed. Do not retry on your own. |
| Tor not ready (private demo) | Private operations fail closed. Tell the user to check Tor; never suggest skipping it. |
| `no valid signed policy` | Payments are blocked; the user runs `/policy sign`. |
| Optimus blocked or asked | Explain. If the session is tainted, the user can choose **Clear session review flag** in `/optimus`. |
| Shell access denied | `sandbox_request_access({ kind: "read"\|"write"\|"domain", target, reason })`. |
| `declined` with `reasons: ["window_error"]` | The approval prompt could not open (Pi bridge unreachable or erroring). Nothing was sent. Report `message`, do not retry, and run `wallet_doctor({})`. |
| Shielded send `denied` with rule `rate_limit` | The user's signed shielded policy caps sends per hour (`maxSendsPerHour`). Report it; only the user can change their limits. |
| Codemode script threw after a `prepare_payment` / shielded call ran | The payment may already be sent. Check `draft_status({ id })` or `wallet_tx_history({})` before doing anything else, and never re-run the script. |
| `recipient_required` from `shield` / `private_transfer` / `unshield` | You passed `to`. These tools take `recipient`; only `prepare_payment` takes `to`. |
| "RPC node said: …" with a provider error (rate limit, 403, "Archive requests require a personal token", invalid key) | The Sepolia RPC refused the request. Do not retry. The user sets another RPC with `/networks` → "Add or edit" → Sepolia (or `make demo RPC=<url>`) and restarts with `make demo`. |
| Bare "RPC connection error." (no node error after it) | Railgun's name for a transaction that reverted with no reason. Run `wallet_doctor({})` once: a failing `rpc` check → the row above; otherwise report the message and do not retry. |
| `failed` with `built_tx_mismatch:<fields>` | The wallet's pre-send safety check refused a transaction that differs from the approval. Nothing was sent. Report it as a wallet bug; never retry (it fails identically after another slow proof). Not an RPC or a balance problem. |
| `denied` with rules `estimate_failed` + `insufficient_shielded_balance` ("not enough spendable shielded …") | Your own spendable shielded balance is too low. The message gives the spendable and clearing amounts. If clearing is 0, nothing is on the way: do not say "still clearing". A shield you sent to someone else's 0zk does not count. If you shielded to yourself, Railgun's 0.25% fee may leave you short. For a 0zk recipient, offer `shield({ recipient })` straight from public funds. Ask before switching routes. Never retry the same `private_transfer`, even when the user says "try again": it fails the same way until your own shielded balance changes. |
| `failed` with a revert (e.g. "Invalid Snark Proof") | Report it as is. Do not retry. It is a wallet or chain problem, not something to work around. |
| Anything else | `wallet_doctor({})` and report the failed checks. |
