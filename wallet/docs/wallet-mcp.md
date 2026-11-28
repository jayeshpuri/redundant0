# wallet MCP (public wallet)

A standalone **normal EVM wallet** exposed as an MCP stdio server.

It is the public signing path. The shielded Railgun signer lives in
`wallet/src/shielded/` and adds its own tools to the same MCP server when
`WALLET_SIGNER_ENABLED=1` (see `wallet/README.md`). The model talks to both
through MCP tools; the private key and the signed policy live only in this
process.

## Threat model

| Party | Trust | Can |
| --- | --- | --- |
| Model | untrusted | read tool results, call tools, propose payments |
| Host process | trusted for this demo | read `~/.pi/wallet/*`; a compromised host can steal the key |
| RPC | semi-trusted | return balances, gas, nonces; chain ID is checked |
| Confirmation window | trusted UI | show full recipient; the model never renders it |
| Chain | public | store the public transfer forever |

The model **cannot** read the key, policy key, ledger, or audit file through the
sandbox. The sandbox deny list includes all of `~/.pi/wallet/*`. The model also
has no tool that writes policy or calldata.

## Trust boundaries

| Boundary | What crosses | Enforced by |
| --- | --- | --- |
| Model ↔ Pi host | user text, tool args, tool results | sandbox, Optimus guard, PII guard (`pii/`: 0x/0zk/ENS/email/phone/IP replaced by placeholders before the model sees them; restored only for wallet tools) |
| Model ↔ wallet | MCP tool calls, draft results, disclosure view | MCP schema, policy, address masking |
| wallet ↔ key material | signing only; the key never leaves the process | separate process, 0600 key file |
| wallet ↔ Pi | full address, amount, fee, payload hash, memo | local token bridge to Pi modal, default deny |
| wallet ↔ RPC | `from`, `to`, `value`, `data`, gas | chain-ID check, simulation, signed-field equality |
| wallet ↔ chain | public transfer | EVM broadcast |
| Pi host ↔ disk | policy, ledger, audit, contact book | sandbox deny list, 0600 files |

The model never enters the wallet process. The host is trusted for this
demo; [`mcp-residual-risk.md`](./mcp-residual-risk.md) states what a compromised host can do.

## What each party sees

| Party | Sees |
| --- | --- |
| Model | draft id, status, token, amount, masked address (if enabled), policy reasons, fee estimate, payload hash, candidates |
| Confirmation window | full address, contact name, amount, fee, hash prefix, memo, warnings |
| RPC | `from`, `to`, `value`, `data`, gas fields |
| Chain | the public transfer: sender, recipient, amount, token |
| Audit/ledger | proposal summary, policy hash, decision reasons, tx hash; **no key, no seed, no full memo** |

## What it does

```text
model tool call: prepare_payment
  -> resolve contact / alias / ENS / raw address
  -> prepare ETH or ERC-20 transfer
  -> evaluate the signed policy (chain, token, caps, fee, session, contact)
  -> ask Pi's extension, which shows the modal Deny/Allow prompt (or send inside a live session)
  -> re-evaluate before broadcast
  -> simulate, sign, verify signed fields, broadcast
  -> append to the ledger and audit log
```

## Setup

```bash
# 1. Wallet key (0600). Never put it in mcp.json.
mkdir -p ~/.pi/wallet
openssl rand -hex 32 > ~/.pi/wallet/key
chmod 600 ~/.pi/wallet/key

# 2. Optional: multiple RPCs/chains, like MetaMask. Do this before init if you
#    want the generated policy to allow every configured chain.
cp wallet/examples/networks.json.example ~/.pi/wallet/networks.json
# Edit the file, then continue.

# 3. Signed policy and policy key.
npm run wallet:mcp:init

# 4. Edit ~/.pi/wallet/policy.json, then run /policy sign inside Pi.
#    The command shows a permission prompt before writing a fresh MAC.
```

The key file takes precedence over `WALLET_PRIVATE_KEY`, and the server refuses
a group/world-readable key file.

The init script writes:

```text
~/.pi/wallet/policy.json   signed policy wrapper { policy, mac }
~/.pi/wallet/policy.key    HMAC-SHA256 key, 32 bytes hex, 0600
```

`policy.example.json` is the policy body. The wrapper adds the MAC.
`networks.json.example` is the optional network list.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `EVM_RPC_URL` | `http://127.0.0.1:8545` | Fallback RPC when `networks.json` is absent |
| `EVM_CHAIN_ID` | `11155111` | Fallback chain when `networks.json` is absent |
| `WALLET_DIR` | `~/.pi/wallet` | Policy, networks, key, ledger, audit |
| `WALLET_KEY_FILE` | `$WALLET_DIR/key` | 0600 file containing a hex private key |
| `WALLET_PRIVATE_KEY` | unset | Inline key, lower safety |
| `WALLET_NETWORKS_FILE` | `$WALLET_DIR/networks.json` | RPC/chain list |
| `WALLET_POLICY_FILE` | `$WALLET_DIR/policy.json` | Signed policy wrapper |
| `WALLET_POLICY_KEY_FILE` | `$WALLET_DIR/policy.key` | HMAC key |
| `WALLET_LEDGER_FILE` | `$WALLET_DIR/ledger.jsonl` | Append-only spend record |
| `WALLET_AUDIT_FILE` | `$WALLET_DIR/audit.jsonl` | Append-only decision record |
| `CONTACTBOOK_FILE` | `~/.pi/contactbook/contacts.json` | Contact book |
| `WALLET_DRAFT_TTL_MS` | approval timeout + 60s | Draft expiry |
| `WALLET_APPROVAL_TIMEOUT_MS` | `120000` | Window/tty timeout |
| `WALLET_APPROVAL_MODE` | `auto` | `auto` (Pi bridge, then tty) or `tty` |
| `WALLET_NOTIFICATIONS` | `0` | Set `1` for best-effort native notifications on terminal drafts |
| `WALLET_MAX_ETH_PER_TX` | `1` | Factory default only |
| `WALLET_MAX_ETH_PER_DAY` | `5` | Factory default only |
| `WALLET_MAX_FEE_ETH` | `0.01` | Factory default only |

Runtime limits come from the signed policy, not these variables.

### MCP configuration

See [`mcp.json.example`](../examples/mcp.json.example). Add it to `~/.pi/agent/mcp.json`
or project `.pi/mcp.json`. The server writes MCP frames to stdout and logs to
stderr.

### Local devnet

From the repository root:

```bash
make demo          # Sepolia fork + real Railgun ZK + your own new wallet + Pi (no Tor)
make demo-private  # the same demo with Tor (fails closed without Tor)
make demo-stop     # stop the fork, POI node, x402 seller and Tor
```

Advanced commands:
`python3 wallet/scripts/devnet/devnet.py {status|reset|logs|token|accounts}`.

`make demo` writes a disposable wallet to `.demo/`, mints Sepolia's USDC to it on the fork, adds it
to the signed policy with 100 USDC/tx and 1000 USDC/day caps, creates the demo
contact book (Alice, Bob, Carol, and Dave, all scoped to the local Anvil chain),
runs the MCP probe, and starts Pi with the generated `.demo/env.sh`. It sets
`WALLET_SIGNER_ENABLED=1` (`0` with `WALLET=anvil` or `SHIELDED=off`), requires the approval modal for every payment
(`autoApproveBelowWei: "0"`), and gives sessions a two-hour expiry. The Pi
host, `/policy`, the contact book, and the wallet MCP server then use the same
demo files. For a manual start: `source .demo/env.sh && pi -e index.ts`.
Restart Pi after `make demo` if an older session is still open. `.demo/accounts.json`
holds the public Anvil addresses and private keys;
`python3 wallet/scripts/devnet/devnet.py accounts` prints them. They are local
test keys only. A fresh Anvil chain rotates the old ledger and audit files; a
reused chain keeps them. The generated `.demo/` and `.pi/mcp.json` are
gitignored.

## Resource usage

Approximate on the development machine (Node 22, Sepolia RPC):

| Item | Value |
| --- | --- |
| Wallet MCP cold start | ~100–300 ms without RPC round-trips |
| Confirmation window | ~200–500 ms after spawn |
| Attack corpus | ~0.5 s |
| Ledger/audit line | a few hundred bytes each |
| Policy file | ~5–10 KB with the common token catalog |

These are not benchmarks; measure on the target host before a demo.

## Approval

The wallet is agent-facing; there is no wallet UI. The MCP server writes a
token-protected request to `~/.pi/wallet/approval.json` (0600, outside the
sandbox-readable project), and the Pi extension shows its modal Deny/Allow
prompt. The model cannot read the token or answer the prompt.

`WALLET_APPROVAL_MODE=auto` uses the Pi bridge and falls back to the terminal
(`/dev/tty`) when Pi is not running. `WALLET_APPROVAL_MODE=tty` skips the
bridge. If neither is available, the payment fails closed.

## Networks

`networks.json` is optional. Without it, the wallet uses `EVM_RPC_URL` and
`EVM_CHAIN_ID` as a single network.

Use `/networks` to add or select a public wallet network. From a terminal,
`pi-wallet networks list` shows the configured networks and
`pi-wallet networks use <chainId>` selects one. The network file looks like this:

```json
{
  "activeChainId": 31337,
  "networks": [
    { "name": "Local Anvil", "chainId": 31337, "rpcUrl": "http://127.0.0.1:8545" },
    { "name": "Sepolia", "chainId": 11155111, "rpcUrl": "https://sepolia.example" },
    { "name": "Ethereum", "chainId": 1, "rpcUrl": "https://mainnet.example" }
  ]
}
```

Rules:

- The model can switch only to a network that is **both** in `networks.json`
  and in the signed policy's `chains[]`.
- The model cannot add a network or an RPC URL. Use `/networks` or edit the
  file yourself. To allow payments on a new chain, add it to `policy.chains`
  and run `/policy sign`.
- RPC URLs are redacted in tool output (credentials and query strings are
  hidden).
- Each network has its own balance and its own 24h/session ledger accounting.
- Chain IDs must be unique, and `activeChainId` must exist.

### Built-in common networks and tokens

The catalog includes:

| Networks | Tokens |
| --- | --- |
| Local Anvil (31337), Sepolia (11155111), Ethereum (1), Base (8453), Arbitrum One (42161), Optimism (10), Polygon (137), BNB Smart Chain (56) | WETH, USDC, USDT, DAI, WBTC, LINK, WBNB |

`networks.json.example` contains the full network list with public RPCs. Replace
those RPCs with your own provider for anything beyond a demo.

`npm run wallet:mcp:init` seeds every common token for the configured chains
with **zero caps**. The token is present but disabled until you raise
`maxPerTx` / `maxDaily` and run `/policy sign`.

`initPolicy` uses the chains in the public wallet's network configuration
when generating a new policy. Adding a network later does not change the
existing signed policy.

Use the `wallet_token_catalog` tool to see the catalog for a chain, including
which tokens are in the signed policy and whether their caps are enabled.

Arbitrum One and Polygon use the USDT0 contract; the catalog labels it `USDT`
so the same symbol works on every chain. The addresses are verified against the
on-chain `symbol()` / `decimals()` at build time.

## Policy

`policy.json` is a wrapper:

```json
{
  "mac": "<hex>",
  "policy": { "version": 1, "...": "..." }
}
```

```json
{
  "version": 1,
  "chains": [11155111],
  "perTxCapWei": "100000000000000000",
  "dailyCapWei": "500000000000000000",
  "feeCapWei": "10000000000000000",
  "tokens": [
    {
      "chainId": 11155111,
      "address": "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      "symbol": "USDC",
      "decimals": 6,
      "maxPerTx": "100000000",
      "maxDaily": "500000000"
    }
  ],
  "autoApproveBelowWei": "0",
  "sessions": [],
  "disclosure": {
    "showBalanceToModel": true,
    "showHistoryToModel": false,
    "maskAddressesInToolOutput": false
  }
}
```

- The MAC is HMAC-SHA256 over canonical JSON (sorted keys, no whitespace).
- A missing field, an extra field, or a bad MAC denies every payment. Only
  `wallet_status` remains available.
- `tokens` has no wildcard and every entry is chain-scoped. ETH uses the global
  caps; an ERC-20 must be listed with its `chainId` and uses its own
  `maxPerTx` / `maxDaily` in token base units.
- `autoApproveBelowWei` applies **only** inside a live session. Outside a
  session every signature needs the window. The value is wei-denominated
  (18 decimals); for an ERC-20 it is rebased onto the token's `decimals` before
  comparison, so `0.1` means 0.1 tokens rather than 1e17 base units. The demo
  policy sets it to `0`, which requires the approval modal for every payment.
- `sessions[]` entries have `id`, `actions`, required `token`, `chainId`,
  `capWei`, `perTxCapWei`, `startsAt`, `expiresAt`, and optional `revokedAt`.
  `chainId` is required when `chains[]` has more than one chain; with a single
  chain it defaults to that chain. Caps are in the session token's base units. `startsAt` and
  `expiresAt` are Unix **milliseconds**. Session spend is read from the ledger,
  so a restart cannot reset it.
- `chains[]` is the network allowlist. Adding a network to `networks.json` is
  not enough; its chain ID must also be here and signed.
- `initPolicy` only seeds **testnet** chains (Sepolia, Anvil, and known testnets)
  by default. Mainnet chains are excluded even if they are in `networks.json`;
  add one deliberately and run `/policy sign` if you really need it.

## Tools

Each MCP tool provides a detailed prompt description containing explicit triggers (`WHEN TO USE`) and step-by-step cognitive guidance (`AGENT THOUGHT PROCESS`). This ensures the agent does not get confused on conversational or indirect requests and properly executes prerequisites (e.g., resolving contacts, switching chains, polling draft status) before, during, and after calling tools. Furthermore, payment approvals are automatically queued so the agent does not need to repeat requests unless specified.

### `prepare_payment`

```json
{
  "to": "Alice",
  "amount": "0.05",
  "token": "ETH",
  "chainId": 11155111,
  "sessionId": "demo-session",
  "memo": "invoice 42"
}
```

- `to` must be a `0x` address or an ENS name. Use the separate `resolve_recipient` contact-book tool for aliases.
- `amount` accepts a bare decimal (`"0.05"`) or a matching unit (`"0.05 ETH"`,
  `"20 USDC"`). A unit for a different token is rejected.
- `token` is optional when `amount` has a unit: `"20 USDC"` selects USDC without
  a separate `token` field. This lets codemode pay a token without passing a
  redacted symbol or contract address.
- `chainId` is optional. If present it must match the active network; call
  `wallet_switch_network` first instead of silently paying on the wrong chain.
- `memo` is audit-only: it is shown in the window but never enters calldata,
  the ledger, or the audit file.
- Returns immediately with `needs_clarification`, `pending_approval`, `denied`,
  `failed`, or `sent`.
- Poll `draft_status` (or the legacy `transfer_status`) until terminal.

### `draft_status` / `transfer_status`

```json
{ "id": "..." }
```

Statuses: `needs_clarification`, `pending_approval`, `sent`, `denied`,
`declined`, `expired`, `failed`, `superseded`.

### `resolve_recipient`

```json
{ "input": "Alice" }
```

Resolution order: contact selector → exact name → alias → ENS → raw `0x`.
Returns candidates, warnings, and whether the window is required. It never
authorizes a payment.

### `list_contacts`

No arguments. Returns every saved contact sorted by name with `id`, `name`,
`address`, `chain`, and `aliases`. Saving a contact is itself the
confirmation — there is no separate verification tier. Addresses are masked
when `disclosure.maskAddressesInToolOutput` is true; free-form notes are
never returned. Read-only and never authorizes a payment.

### `wallet_networks`

Lists configured networks, the active chain, redacted RPC URLs, and whether the
signed policy allows each chain.

### `wallet_token_catalog`

```json
{ "chainId": 11155111 }
```

Lists common tokens for a chain with addresses, decimals, policy membership,
and whether the per-token caps are enabled. Use it to pick a token before
asking the user to enable it in the policy.

### `wallet_switch_network`

```json
{ "chainId": 31337 }
```

or `{ "name": "Local Anvil" }`.

Switching does not move funds. It fails unless the network is in
`networks.json` and its chain ID is in `policy.chains[]`. The next payment
window shows the new network name.

### `wallet_status`

Address, active network, balance (if `showBalanceToModel` allows), policy hash
and caps, live sessions, available networks, and reserved drafts. 24h spend and
per-session remaining caps are included only when `showHistoryToModel` is true;
otherwise the response carries `spendDisclosure: "hidden by policy ..."`.
Works even when the policy is missing or invalid.

`draft_status` returns only the draft id the model already holds; it is not a
history surface. `wallet_disclosure` is the history surface and is gated by
`showHistoryToModel`.

### `wallet_disclosure`

For recent drafts: what the model saw, what the RPC saw, what went onchain, and
whether the window contacted an avatar service. Disabled when
`disclosure.showHistoryToModel` is false. Masked when
`disclosure.maskAddressesInToolOutput` is true.

`wallet_status` always returns current caps, live sessions, and 24h spend: the
model needs them to avoid policy denies. It never returns historical drafts.
`draft_status` only returns the draft id the model already holds. Historical
draft detail is gated by `showHistoryToModel`.

The approval prompt makes no outbound call. Avatar fetching was removed with
the browser window.

## Files

```text
~/.pi/wallet/
  key            wallet private key (0600)
  networks.json  optional RPC/chain list (0600)
  policy.json    signed policy wrapper (0600)
  policy.key     HMAC key (0600)
  ledger.jsonl   append-only successful spends, chain-scoped
  audit.jsonl    append-only prepare/decision/approval/network records
```

- `ledger.jsonl` is the daily-cap and session-cap source of truth.
- `audit.jsonl` records the proposal, policy hash, decision reasons, approval
  result, signed-field check, elapsed ms, and tx hash.
- Neither file contains the key, seed, or full memo.
- Ledger and audit files grow append-only. For a long-running deployment, rotate
  them outside the wallet process and keep the signed policy key separate.

## Safety

- The private key never leaves this process or appears in tool output. The
  key file must be `0600`; a group/world-readable file is refused.
- Daily and session caps count principal, not network fees. Fees are capped
  separately by `feeCapWei`.
- The model can switch only to networks preconfigured in `networks.json` and
  allowed by the signed policy; it cannot add an RPC URL.
- The sandbox denies `~/.pi/wallet` and `~/.pi/contactbook` by default. A key
  relocated with `WALLET_KEY_FILE` outside `~/.pi/wallet` must be added to the
  sandbox deny list separately.
- A draft prepared on one chain cannot be broadcast after a network switch.
- The window shows full addresses and the network; the model gets masked ones
  when policy says so.
- A transaction is simulated before signing.
- The signed transaction is checked against the approved `to`, `value`, `data`,
  and `chainId` before broadcast. Any drift aborts.
- A declined, expired, failed, or sent draft cannot be re-approved.
- A new, ambiguous, or lookalike recipient forces the window even inside a
  session.
- ENS resolves through the active network's RPC. If an L2 does not expose ENS,
  use a saved contact instead.
- If the window, RPC, policy, or ledger is unavailable, the payment fails
  closed.
- Normal EVM transfers are public on-chain. Use the shielded tools
  (`shield`, `private_transfer`, `unshield`) for Railgun privacy.

## Attack corpus

```bash
npm run test:wallet
```

The corpus has 14 cases, A01–A12 plus A02b and A07b (amount injection, TOCTOU
mutation, ERC-20 signed target, replay, tampered policy, restart, token
allowlist, lookalike, vanity lookalike, ENS injection, unattended spend,
sandbox policy access, log leakage, fee spike), and writes
`wallet/test/test-results/attacks.json` (git-ignored). `node
wallet/scripts/results.mjs` copies the latest run to
[`results/attacks.json`](./results/attacks.json) and renders
[`results/RESULTS.md`](./results/RESULTS.md), which are committed.

Each entry contains `input`, `expected`, `observed`, `layer`, `fix`, `costMs`,
and `residual`.

## Residual risk

See [`mcp-residual-risk.md`](./mcp-residual-risk.md). The important boundary:
a compromised host can read the key and re-sign the policy; local policy is not
an on-chain mandate. Terminal-state notifications are opt-in with
`WALLET_NOTIFICATIONS=1` and are best-effort; the window and `draft_status` are
always the authoritative surfaces.
