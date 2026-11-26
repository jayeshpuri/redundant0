---
name: ethereum-access-layer
description: Inventory of the pi-integration Pi harness — built-in Pi tools, the sandboxed bash and access tools, the pi-wallet MCP tools, the read-only Slack demo MCP, user-only slash commands, and the privacy/payment guardrails around them. Use when working in this repo, deciding which tool can perform an action, telling the user which user-only '/' commands they need to run, debugging a blocked or unexpected tool call, or adding/changing tools and commands.
---

# pi-integration harness tools

This repo is one Pi plugin (`index.ts`) plus a wallet MCP server. It replaces
the default bash tool, guards tool traffic for PII, and exposes wallet actions
through MCP. Load this skill before answering "what tools are available" or
before calling a wallet or sandbox tool.

Everything below reflects the source at the time this skill was written. If a
tool name or signature does not match, check the source map in
[`references/source-map.md`](references/source-map.md) and update this skill.

## What functions the harness is performing

The harness bundles six integrated subsystems loaded via `index.ts`:

1. **PII Guard (`pii/`)**: Sanitizes prompt inputs, tool arguments, and tool results using deterministic regex/Luhn/checksum rules. Replaces private data (names, crypto addresses, IBAN, cards, SSN, emails) with placeholders (e.g. `[PERSON_1]`). Restores them *only* into trusted wallet MCP tool calls and read-only Slack tool calls inside `codemode`; blocks generic unvetted payment tools and Slack write tools.
2. **Execution Sandbox (`cybertron/`)**: Replaces the default `bash` tool with `@carderne/sandbox-runtime`. Restricts filesystem reads/writes to project boundaries, forbids access to secret paths (`.ssh`, `.env`, keys), blocks untrusted network calls, and surfaces dynamic access request tools.
3. **Contact Book & Modal Permissions (`contactbook/`)**: Maintains user contacts, manages verification states (`user_confirmed` vs `unverified`), provides UI pickers, and displays audible modal confirmation dialogs for permission requests.
4. **Wallet Approval Bridge (`wallet/approval-bridge.ts`)**: Runs an in-process, authenticated local HTTP bridge between the decoupled MCP server process and Pi's interactive terminal UI so payments trigger TUI modal confirmations.
5. **Native Notifications (`jazz/`)**: Delivers OS-level desktop alerts via `node-notifier` for approvals and transaction results.
6. **Wallet Engine (`wallet/`)**: Houses both a public EVM wallet MCP server (balances, tokens, network switching, policy verification, contact listing, payment drafting) and a shielded Railgun signer using zero-knowledge proofs over Tor.

## Route a task to the right tool

| Goal | Tool |
|---|---|
| Read a file or image | `read` |
| Create or overwrite a file | `write` |
| Replace exact text in a file | `edit` |
| Search file contents | `grep` |
| Find files by glob | `find` |
| List a directory | `ls` |
| Run a shell command | `bash` (sandboxed) |
| Inspect sandbox policy and grants | `sandbox_status` |
| Ask the user for filesystem or network access | `sandbox_request_access` |
| Inspect wallet, chains, tokens, policy | `wallet_status`, `wallet_networks`, `wallet_token_catalog` |
| Look up a recipient or saved contact | `resolve_recipient`, `list_contacts` |
| Switch EVM network | `wallet_switch_network` |
| Send public ETH/ERC-20 | `prepare_payment`, then `draft_status` |
| Send shielded funds | `shield`, `private_transfer`, `unshield`, then `private_draft_status` |
| Inspect shielded signer | `privacy_status` |
| See what the model, RPC, and chain saw | `wallet_disclosure` |
| List or search the Slack demo inbox | `slack_list_emails`, `slack_search_emails` |
| Read or summarize a Slack message | `slack_read_email`, `slack_summarize_inbox` |
| Run several tool calls and filter output | `codemode` |

The model-facing tool names above are not all direct declarations. Wallet tools
come from the `pi-wallet` MCP server and use the default `codemode` exposure:
they are callable as `tools.mcp__pi_wallet__<tool>` inside a `codemode` script.
Use `searchTools("payment")`, `describeTool("mcp__pi-wallet__prepare_payment")`,
or `ALL_TOOLS` inside `codemode` to discover them. `/mcp` in the TUI inspects
and changes exposure for the session.

## Built-in Pi tools

| Tool | Function |
|---|---|
| `read` | Read text, or attach images (jpg, png, gif, webp, bmp). Supports `offset`/`limit` for large text files and truncates long output. |
| `write` | Write a file, creating parent directories and overwriting existing content. |
| `edit` | Replace exact, unique text in a file. Each `oldText` is matched against the original file; overlapping edits fail. |
| `bash` | Run a shell command and return stdout/stderr. This harness overrides it with the sandboxed implementation (label `bash (sandboxed)`). |
| `grep` | Regex or literal content search with optional glob filter, case-insensitivity, and context lines. |
| `find` | Glob file search, respecting `.gitignore`. |
| `ls` | List directory entries with `/` suffixes for directories. |
| `codemode` | Run JavaScript that calls the session's tools through `tools.<name>(args)` and summarizes output. |

## pi-wallet MCP tools

The server is `wallet/src/mcp/server.ts` (plus `shielded-tools.ts`). The tool
identifier is `mcp__pi-wallet__<name>`, and codemode sees it as
`tools.mcp__pi_wallet__<name>`.

Each tool definition contains explicit cognitive setup (`AGENT THOUGHT PROCESS`) and conversational triggers (`WHEN TO USE`) to prevent confusion when handling implicit user requests. Agents calling these tools should structure their reasoning according to each tool's thought process guidelines. Payment approvals are automatically queued so the agent does not need to repeat requests unless specified.

### Read-only

| Tool | Arguments | Returns / purpose |
|---|---|---|
| `wallet_status` | none | Address, active chain, balance, signed policy caps, live sessions, 24h spend. Works even when the policy is missing or invalid; payments do not. |
| `wallet_networks` | none | Configured chains, active chain, and whether the signed policy allows each. |
| `wallet_token_catalog` | `chainId?` | Common tokens (WETH, USDC, USDT, DAI, WBTC, LINK, WBNB) with address, decimals, policy membership, and per-token caps. |
| `resolve_recipient` | `input` | Resolve a name, alias, ENS name, or raw address against the contact book. Returns candidates plus verification state; never authorizes a payment. |
| `list_contacts` | none | Every saved contact with chain scope and verification state. Addresses may be masked by policy; free-form notes are omitted. |
| `draft_status` | `id` | Poll a public payment draft until it is final. |
| `transfer_status` | `id` | Backward-compatible alias for `draft_status`. |
| `wallet_disclosure` | `limit?` (1–20) | What the model saw, what the RPC saw, and what went onchain for recent drafts. Honors policy disclosure flags. |

### Mutating

| Tool | Arguments | Behavior |
|---|---|---|
| `wallet_switch_network` | `chainId?` or `name?` | Switch to a network in `networks.json` that the signed policy allows. Moves no funds; the next payment uses the new network. |
| `prepare_payment` | `to`, `amount`, `token?` (default ETH), `kind?`, `chainId?`, `sessionId?`, `memo?` | Resolve recipient, build an ETH/ERC-20 payment, evaluate the signed policy, then request local approval or send inside a live session. Waits for the user's decision by default and returns the final status (`waitForFinal: false` returns at once; then poll `draft_status`). `memo` is audit-only and never enters calldata. |
| `prepare_transfer` | `amount`, `recipient`, `chainId?` | Legacy ETH-only alias for `prepare_payment`. Rejects a `chainId` that differs from the active network. Prefer `prepare_payment`. |

### Shielded signer (only when `WALLET_SIGNER_ENABLED` is set)

| Tool | Arguments | Behavior |
|---|---|---|
| `privacy_status` | none | Enabled, locked/unlocked, Tor transport, `broadcastMode`, `linkability` warning, and POI mode/pending balances. Never returns keys, tokens, or approval links. |
| `private_balances` | none | Per token: `public`, `shielded`, `spendable` now, `clearing` (shield pending / waiting on POI). Respects `showBalanceToModel`. |
| `shield` | `token`, `amount`, `recipient?`, `chainId?` | Public `0x` → shielded Railgun pool. `token: "ETH"` wraps native ETH. Always opens the local human confirmation window. |
| `private_transfer` | `token`, `amount`, `recipient?`, `chainId?` | Shielded `0zk` → `0zk`/ENS/contact. While the broadcaster is off (default), it is self-signed, linked to the public `0x`, and always asks. |
| `unshield` | `token`, `amount`, `recipient?`, `chainId?` | Shielded pool → public `0x`. `token: "ETH"` pays native ETH. Always requires approval because the recipient and amount become public. |
| `private_swap` | `tokenIn`, `tokenOut`, `amount`, `slippagePct?` | Swap inside the shielded pool (unshield → Uniswap V2 → reshield in one transaction). ETH is held as WETH. Always asks. |
| `private_draft_status` | `id` (24 lowercase hex chars) | `pending_approval` → `generating_proof` (`proofProgress`) → `sending` → `submitted` → `confirmed`; or `failed`/`declined`/`denied`/`expired`. |

In `make demo` the shielded tools run on the devnet backend (`privacy_status.poi.note` says DEVNET SIMULATION): token moves are real on the local chain but there are no ZK proofs; say so if the user asks about privacy.

If `privacy_status.linkability` is set, tell the user before a private
transfer that the broadcaster is not active and their public address will be
linked to it.

### Agent wallet (MetaMask Agent Wallet parity)

Full reference: `wallet/docs/agent-wallet.md`. Every signature and transaction
opens the approval window.

| Tool | Arguments | Behavior |
|---|---|---|
| `wallet_doctor` | none | Health check. Run first in a session. |
| `wallet_accounts` / `wallet_address` / `wallet_add_fund` | none | Accounts, active address, EIP-681 funding URI. Read-only. |
| `wallet_account_create` / `wallet_account_select` | `label?` / `address` | HD account from the encrypted keystore; switch signer. Approval. |
| `wallet_balance` | `chainIds?`, `tokens?` | Native + ERC-20 with USD from the signed price table. |
| `wallet_price` / `wallet_token_info` | `symbols` / `token` | Local prices; on-chain token metadata. |
| `wallet_decode` | `payload?` or `typedData?` | Decode calldata/typed data and list risks. Use before any foreign calldata. |
| `wallet_sign_message` / `wallet_sign_typed_data` | `message` / `typedData`, `intent?` | Signatures; typed data for another chain is refused. Approval. |
| `wallet_send_transaction` | `to`, `data?`, `value?`, `intent?` | Raw tx: decode, threat, guard/beast, simulate, approval, send. |
| `wallet_requests` / `wallet_request_status` | `limit?` / `pollingId` | Request queue. |
| `wallet_trading_mode` / `wallet_set_trading_mode` / `wallet_policy` | `mode` | Guard (allowlists + outflow enforced) or beast (warnings; needs approval). |
| `wallet_swap_quote` / `wallet_swap_execute` / `wallet_swap_status` | `from`,`to`,`amount`,`slippagePct?` / `quoteId` | On-chain quote from the signed router; one approval for approve + swap. |
| `wallet_earn_markets` / `_positions` / `_supply` / `_withdraw` | `vault`, `amount` | ERC-4626 vaults from the signed policy. |
| `wallet_x402_inspect` / `wallet_x402_pay` | `url`, `maxAmount?` | Pay-per-request with EIP-3009; never retried automatically. |
| `wallet_tx_history` / `wallet_tx` | `blocks?` / `hash` | History (gated by `showHistoryToModel`) and one tx decoded. |
| `wallet_smart_account_status` / `wallet_smart_account_upgrade` | `action?` | EIP-7702 smart account (enables atomic batches and delegations). Approval. |
| `wallet_delegation_create` / `wallet_delegations` / `wallet_delegation_revoke` / `wallet_delegation_redeem` | see doc | MetaMask Delegation Framework permissions with on-chain caveats. |

Agent rules (from MetaMask's agent wallet): get an explicit "yes" from the user
before any signature, transaction, swap, payment or permission; never retry a
payment automatically; decode calldata you did not build and say what it does;
never switch to beast mode or grant a delegation unless the user asked; amounts
are positive decimal strings.

## Sandbox tools and commands

The sandbox extension registers these model-facing tools:

| Tool | Arguments | Behavior |
|---|---|---|
| `bash` | `command`, `timeout?` | The default bash definition wrapped by the sandbox runtime. Blocked if the sandbox is active but its runtime failed; disable with `--no-sandbox` or `/sandbox-disable` only when intended. |
| `sandbox_status` | none | Runtime availability, effective filesystem/network policy, session-only grants, and warnings. |
| `sandbox_request_access` | `kind` (`read`, `write`, `domain`), `target`, `reason` | Prompt for approval. Already-allowed access does not prompt. Hard-denied secret paths and explicitly denied hosts can never be granted. |

## User-Only Slash Commands (Human TUI Only)

> [!IMPORTANT]
> **The AI model CANNOT execute these commands as tools.** They are registered via `pi.registerCommand()` and can only be triggered by the human user typing `/` directly into the Pi interactive TUI.
> When a user asks the agent to perform any action governed by these commands (e.g., signing a spending policy, adding or verifying contacts, modifying sandbox permissions, or clearing PII cache), the agent **must guide the user to run the appropriate slash command** with the exact syntax.

### Help (`wallet/help-command.ts`)

| Command | Syntax | What It Does & What to Tell the User |
|---|---|---|
| `/help` | `/help [start\|wallet\|money\|pi\|ask\|advanced\|all\|<command>]` | **Every command at every level**: make targets, the `pi-wallet` terminal CLI (create/import wallet, payments), Pi slash commands, and example requests for the agent. `/wallet-help` is an alias. Same text as `npm run wallet -- help`. When the user asks "what can I do?" or "which command?", tell them: *"Run `/help` (or `/help wallet` for creating/importing a wallet)."* |

### Wallet Policy & Security (`policy-command.ts`)

| Command | Syntax | What It Does & What to Tell the User |
|---|---|---|
| `/policy` | `/policy [show]` | **Inspect wallet policy**: Displays the active policy version, SHA-256 hash digest, allowed chain IDs (e.g. `eip155:1`), per-transaction cap in wei, daily spending cap in wei, fee cap, and exact file path (`~/.pi/wallet/policy.json`). |
| `/policy sign` | `/policy sign` | **Re-sign policy with owner key**: Re-computes the policy digest and signs it using the user's owner key (`~/.pi/wallet/policy.key`). Triggers an interactive confirmation modal (`requestPermission`) before signing. **The agent cannot sign policies.** Tell the user: *"Run `/policy sign` in the prompt after editing `~/.pi/wallet/policy.json` to authorize your changes."* |

### Contact Book Management (`contactbook/src/index.ts`)

| Command | Syntax | What It Does & What to Tell the User |
|---|---|---|
| `/contactbook` | `/contactbook` | **Interactive recipient selector**: Opens an interactive TUI picker (`↑`/`↓`, `Enter`, `Esc`) listing saved contacts with their chain and verification state. Inserts a model-safe opaque reference token (`contact:<uuid>`) into the editor prompt. Tell the user: *"Use `/contactbook` to select a recipient without exposing raw addresses in the chat prompt."* |
| `/contact-add` | `/contact-add` | **Add a new contact**: Step-by-step interactive prompts for Contact Name, Address (`0x...`, `0zk1...`, or `.eth`), CAIP-2 Chain (`eip155:1` or `eip155:*`), optional Aliases, and optional Notes. Saves to `~/.pi/contactbook/contacts.json` with strict `0600` permissions. New contacts default to `unverified`. |
| `/contact-edit` | `/contact-edit` | **Edit existing contact**: Opens picker, then prompts to choose which field to modify (`Name`, `Aliases`, `Notes`, `Address`, or `Chain`). Changing `Address` or `Chain` asks for explicit confirmation and automatically resets verification status to `unverified`. |
| `/contact-verify` | `/contact-verify` | **Review & verify contact**: Displays full contact details (creation date, verification timestamp, notes) and lets the human choose to mark the contact as `user_confirmed` (recording that the human verified the destination out-of-band) or reset to `unverified`. Tell the user: *"Run `/contact-verify` to confirm a recipient's address before authorizing high-value transfers."* |

### Sandbox & Access Control (`cybertron/src/commands.ts`)

| Command | Syntax | What It Does & What to Tell the User |
|---|---|---|
| `/sandbox` | `/sandbox` | **Sandbox status report**: Displays detailed report of runtime status (`bwrap` on Linux, `seatbelt` on macOS), active filesystem policy (global and project config paths), network isolation mode, temporary session allowances (domains, read paths, write paths), and active runtime warnings. |
| `/sandbox-enable` | `/sandbox-enable` | **Enable sandbox**: Activates the execution sandbox for the current session. Equivalent to keyboard shortcut `Alt+S` when disabled. |
| `/sandbox-disable` | `/sandbox-disable` | **Disable sandbox**: Disables the sandbox for the current session after requiring human confirmation. Equivalent to `Alt+S` when enabled. |
| `/sandbox-allow` | `/sandbox-allow <domain\|read\|write> <value>` | **Grant access**: Prompts to allow a network domain (e.g. `/sandbox-allow domain api.github.com`) or a filesystem path (e.g. `/sandbox-allow read /var/log`). Prompts the human to choose persistence scope (`session`, `project`, or `global`). |

*Additional sandbox controls*:
- `Alt+S` keyboard shortcut: Quick toggle to enable/disable sandbox.
- `--no-sandbox` startup flag: Launch Pi completely bypassing the sandbox runtime.

### PII Guard & Privacy (`pii/src/index.ts`)

| Command | Syntax | What It Does & What to Tell the User |
|---|---|---|
| `/pii-status` | `/pii-status` | **Inspect PII scanner**: Shows engine status (`ready`, `starting`, `stopped`), active mapping dictionary size (count of active placeholders like `[PERSON_1]`), scan mode (`rules only` vs `degraded regex`), and degradation reasons. |
| `/pii-clear` | `/pii-clear` | **Clear PII mapping**: Resets and clears the in-memory placeholder mapping dictionary for the session and resets regex scrubbers. Tell the user: *"Run `/pii-clear` if you want to flush cached entity placeholders between unrelated tasks."* |

### Diagnostics & Testing (`contactbook/src/index.ts`, `notifications/src/index.ts`)

| Command | Syntax | What It Does & What to Tell the User |
|---|---|---|
| `/permission-test` | `/permission-test` | **Test permission modal**: Displays the audible permission approval dialog box with an audio ping, styled table, and Accept/Deny buttons without performing any action. |
| `/notify-test` | `/notify-test` | **Test desktop notification**: Dispatches a test OS-level desktop alert using `node-notifier` to verify notification delivery. |

### Session & MCP Inspection (Built-in Pi Commands)

| Command | Syntax | What It Does & What to Tell the User |
|---|---|---|
| `/mcp` | `/mcp` | **Inspect MCP servers**: Shows connected MCP servers (including `pi-wallet`), tool counts, health status, and lets the user toggle tool exposure mode (`codemode` vs direct). |
| `/skill:ethereum-access-layer` | `/skill:ethereum-access-layer` | **Force-load skill**: Re-reads and loads this skill document into the active session context. |

---

## Agent Quick Reference: Tool Call vs User Slash Command

When a user asks for an action, check whether you (the agent) can call a tool directly or whether you must instruct the user to run a user-only slash command:

| User Goal | Can Agent Do It? | What Agent Should Call or Tell User |
|---|:---:|---|
| Check wallet balance & address | **YES** | Call `tools.mcp__pi_wallet__wallet_status()` |
| See all available commands | **NO (User-Only)** | Tell user: *"Run `/help` in Pi, or `npm run wallet -- help` in a terminal."* |
| Create a new wallet | **NO (Terminal)** | Tell user: *"`make demo` creates one on first run, or run `npm run wallet -- init` in a terminal."* |
| Import a recovery phrase | **NO (Terminal)** | Tell user: *"Run `npm run wallet -- import` in a terminal and paste the phrase when asked (input is hidden)."* **Never ask for or accept a recovery phrase in chat**; if one is pasted, tell the user to treat it as exposed. |
| Import a private key | **NO (Terminal)** | Tell user: *"Run `npm run wallet -- import-key` in a terminal and paste the key when asked."* A private key gives a public account only; shielded (0zk) needs a recovery phrase. |
| List or switch public accounts | **YES** | Call `wallet_accounts` / `wallet_account_select` (opens approval), or tell user `npm run wallet -- accounts [select <0x>]`. |
| Re-sign wallet spending policy | **NO (User-Only)** | Tell user: *"Run `/policy sign` to re-sign `~/.pi/wallet/policy.json` with your owner key."* |
| Look up saved contacts | **YES** | Call `tools.mcp__pi_wallet__list_contacts()` or `resolve_recipient` |
| Add, edit, or verify a contact | **NO (User-Only)** | Tell user: *"Run `/contact-add`, `/contact-edit`, or `/contact-verify` in your TUI."* |
| Select recipient into prompt | **NO (User-Only)** | Tell user: *"Use `/contactbook` to select a recipient and insert their safe reference token."* |
| Check sandbox status | **YES** | Call `sandbox_status` (or tell user to run `/sandbox`) |
| Request sandbox file/network grant | **YES** | Call `sandbox_request_access({ kind, target, reason })` |
| Manually grant or toggle sandbox | **NO (User-Only)** | Tell user: *"Run `/sandbox-allow <read\|write\|domain> <target>`, `/sandbox-enable`, or `/sandbox-disable`."* |
| Check PII engine state | **NO (User-Only)** | Tell user: *"Run `/pii-status` in the TUI to view PII scanner mode and active placeholders."* |
| Clear PII placeholder cache | **NO (User-Only)** | Tell user: *"Run `/pii-clear` to flush the session's in-memory PII mapping."* |
| Test permission dialog | **NO (User-Only)** | Tell user: *"Run `/permission-test` to test the modal UI."* |
| Test desktop notification | **NO (User-Only)** | Tell user: *"Run `/notify-test` to test system alerts."* |

## Guardrails that change how tools behave

- **PII placeholders.** The PII extension replaces sensitive values with
  placeholders such as `[PERSON_1]`. Inside `codemode`, a placeholder is
  released only inside arguments to wallet MCP tools
  (`tools.mcp__pi_wallet__resolve_recipient({ input: "[PERSON_1]" })`). A
  placeholder anywhere else in the script blocks the whole script.
- **Generic payment tools are blocked.** Once a wallet placeholder is present,
  tools such as `send_money`, `transfer`, and `pay` are blocked. Public payments
  must go through `prepare_payment`/`prepare_transfer`; `resolve_recipient`,
  `list_contacts`, and read-only wallet tools remain allowed.
- **MCP name normalization.** The guard uses the segment after the last `__`,
  so `anything__prepare_payment` normalizes to `prepare_payment`. Only connect
  MCP servers you trust. Set `PI_PII_DEBUG_TOOL_NAMES=1` to log raw and
  normalized names.
- **Audit blocks are chat-only.** The audit extension appends `[egress]`,
  `[pii]`, and `[optimus]` blocks to the session and `/export`. `[egress]`
  flushes once at the end of each prompt, `[pii]` is emitted immediately, and
  `[optimus]` is grouped per assistant turn. By default they are invisible in
  the TUI (`EGRESS_CHAT=hidden`) while `/export` shows the full table;
  `EGRESS_CHAT=collapsed` shows a compact summary and `full` shows the table
  inline. They are custom messages with `triggerTurn: false`, and a `context`
  filter strips them from every LLM request. Do not treat their contents as
  model input.
- **Payment approval.** `prepare_payment` evaluates the signed policy (allowed
  chains, tokens, per-transaction and daily caps, live sessions, contact
  verification). Approval goes through the Pi modal bridge: prompts are
  queued at least 3 seconds apart, five per minute at most. `prepare_payment`,
  `shield`, `private_transfer`, `unshield`, and `private_swap` wait for the
  user's decision by default; report the returned `sent`/`confirmed` or
  `declined` result in the same reply instead of asking whether they approved. Never ask for or return keys,
  passphrases, or approval links.
- **Policy failure degrades safely.** With an invalid or missing policy,
  `wallet_status` still works, but payments do not. If the PII rules engine
  fails, the guard degrades to regex-only mode and withholds tool results
  rather than releasing them unsanitized.
- **Sandbox denies are hard.** Built-in secret paths cannot be granted even by
  approval. Network access can be allowed per session when bash networking is
  off globally.
- **Agent tool naming.** In codemode, any character that is not valid in a
  JavaScript identifier becomes `_`. Use `tools.mcp__pi_wallet__wallet_status`,
  not the hyphenated MCP name.

## Inspect the live inventory

- `/mcp` — servers, connection state, tool counts, exposure, and tools.
- `/skill:ethereum-access-layer` — force-load this skill.
- Inside `codemode`: `ALL_TOOLS`, `searchTools(query)`,
  `describeTool(name)`, and `describeNamespace("mcp__pi-wallet")`.
- `pi.getAllTools()` from an extension context returns annotations and
  `sourceInfo`.

## Keep this skill current

When you add, rename, or remove a tool, command, flag, or MCP server, update the
tables here and the matching entry in `references/source-map.md`. Then run the
affected checks:

```bash
npm test
npm run typecheck
```
