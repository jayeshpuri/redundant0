# Source map and configuration

Use this when a tool, command, or signature in `SKILL.md` does not match the
code, or when changing one.

Project skills are separate: `.pi/skills/ethereum-access-layer/` covers wallet
work, and `.pi/skills/automations/` covers scheduling, recurring prompts and
deferred payments. Load whichever matches the request; the automations skill
is the fast path to the `automation_*` tool signatures and the fire-message
protocol.

## Composition

`index.ts` loads the extensions in this order:

1. `audit/index.ts` — `[egress]`/`[optimus]` audit blocks and the context filter
2. `optimus/src/index.ts` — Jev guardrail
3. `cybertron/index.ts` — replaces bash and registers sandbox tools
4. `contactbook/src/index.ts` — permission prompts and contact commands
5. `wallet/approval-bridge.ts` — exposes the wallet approval prompt to the MCP server (with `wallet/status-footer.ts`, the compact wallet/security footer)
6. `notifications/src/index.ts` — desktop notifications
7. `policy-command.ts` — `/policy`
8. `wallet/networks-wallets-commands.ts` — `/networks` and `/wallets`
9. `automations/src/index.ts` — `/automations` and the codemode automation tools

## Where each surface is defined

| Surface | File |
|---|---|
| Built-in Pi tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `codemode`) | `node_modules/@earendil-works/pi-coding-agent/dist/core/tools/` and the host's codemode extension |
| Sandboxed `bash`, `sandbox_status` | `cybertron/src/tools.ts` |
| `sandbox_request_access` | `cybertron/src/tools.ts` (`registerAccessTool`) |
| Sandbox slash commands (`/sandbox`, `/sandbox-enable`, `/sandbox-disable`, `/sandbox-allow`), shortcut `Alt+S`, flag `--no-sandbox` | `cybertron/src/commands.ts`, `cybertron/src/tools.ts` |
| Public wallet MCP tools | `wallet/src/mcp/server.ts` |
| Shielded MCP tools | `wallet/src/mcp/shielded-tools.ts` |
| Both addresses (`private0zk`, `walletType`, `routes`) in `wallet_address` / `wallet_status` | `wallet/src/mcp/addresses.ts` (reads the signer store via `shieldedAddresses()` in `shielded-tools.ts`) |
| Agent-wallet tools (`wallet_address`, `wallet_balance`, swaps, x402, earn, delegations, …) | `wallet/src/mcp/agent/tools.ts`, `defi.ts`, `trade.ts` + `market.ts` + `prices.ts` (buy any token, live prices), `x402.ts`, `smart-account.ts` |
| `prepare_payment` / `prepare_transfer` handling | `wallet/src/mcp/server.ts`, `wallet/src/mcp/draft.ts`, `wallet/src/mcp/payment.ts` |
| Policy schema and evaluation | `wallet/src/mcp/policy.schema.ts`, `wallet/src/mcp/policy.ts` |
| Nested TUI for `/policy edit` (sections → fields, no raw JSON) | `policy-editor.ts` |
| Narrow, human-confirmed policy updates (denial → change list → diff → re-sign) | `wallet/src/mcp/policy-update.ts`, `wallet/src/mcp/policy-update-client.ts`, `policy-ui.ts`, `wallet/approval-bridge.ts` (`POST /policy-update`) |
| Contacts resolution and masking; `addressKind` (0x vs 0zk) matching | `wallet/src/mcp/contacts.ts` |
| Wallet help in `/wallets` (also `npm run wallet -- help`) | `wallet/src/help.ts`, `wallet/networks-wallets-commands.ts` |
| Optimus menu (`/optimus`) | `optimus/src/index.ts` |
| Approval bridge (3 s prompt gap) | `wallet/approval-bridge.ts`, `wallet/src/mcp/approval.ts` |
| `[egress]` / `[optimus]` audit blocks, context filter, wallet JSONL tail | `audit/index.ts`, `audit/format.ts`, `audit/tail.ts`, `wallet/src/mcp/egress.ts` |
| Jev decision subscription and outbound fetch egress | `optimus/src/state.ts` (`onDecision`), `optimus/src/client.ts` (`setOptimusEgressSink`) |
| Contact book command (`/contacts` with Manage → add/edit), `/permission-test`, permission UI | `contactbook/src/index.ts` |
| Notification command (`/notify-test`) | `notifications/src/index.ts` |
| Policy command (`/policy`, `/policy edit`, `/policy sign`) | `policy-command.ts` |
| Automation command (`/automations`) and codemode tools (`automation_create`, `_list`, `_pause`, `_resume`, `_delete`, `_emit`, `_fulfill`) | `automations/src/index.ts` |
| Automation triggers, persistence and HMAC-signed payment authorizations | `automations/src/schedule.ts`, `automations/src/store.ts`, `automations/src/types.ts` |

## MCP server registration

Project config: `.pi/mcp.json` (gitignored). It defines the `pi-wallet` server
with `WALLET_DIR`, `WALLET_POLICY_FILE`, `WALLET_POLICY_KEY_FILE`,
`WALLET_NETWORKS_FILE`, `WALLET_LEDGER_FILE`, `WALLET_AUDIT_FILE`,
`CONTACTBOOK_FILE`, `EVM_RPC_URL`, `EVM_CHAIN_ID`, `WALLET_APPROVAL_MODE`,
`WALLET_NOTIFICATIONS`, and `WALLET_SIGNER_ENABLED`.

Default MCP exposure is `codemode`. For this server the model reaches tools as
`tools.mcp__pi_wallet__<tool>` inside `codemode`, or through `tool_search` if
the server is configured as `deferred`. Set `exposure` in `.pi/mcp.json` or a
user-level MCP config to change it for a session.

## Relevant environment variables

| Variable | Purpose |
|---|---|
| `WALLET_DIR` | Wallet state directory. |
| `WALLET_POLICY_FILE`, `WALLET_POLICY_KEY_FILE` | Signed policy and its key. |
| `WALLET_NETWORKS_FILE` | Network catalog. |
| `WALLET_LEDGER_FILE`, `WALLET_AUDIT_FILE` | Spend ledger and audit log. |
| `CONTACTBOOK_FILE` | Contact book used for recipient resolution. |
| `AUTOMATIONS_DIR` | Directory for `automations.json` and `automations.key` (defaults to `WALLET_DIR`, then `~/.pi/wallet`). |
| `AUTOMATIONS_TICK_MS`, `AUTOMATIONS_ENABLED` | Scheduler tick (default 1000 ms) and kill switch (`0` disables). |
| `WALLET_APPROVAL_MODE` | `auto` (Pi bridge, then tty) or `tty`. |
| `WALLET_NOTIFICATIONS` | `0` disables wallet notifications. |
| `WALLET_SIGNER_ENABLED` | Exposes shielded tools. |
| `WALLET_SIGNER_DIR` | Keystore, SQLite, and proof artifacts. |
| `WALLET_SIGNER_PASSPHRASE_FILE` | Headless tests only: 0600 passphrase file (`make demo` asks the user instead). |
| `WALLET_SIGNER_CHAIN_ID` | Pinned shielded chain (default Sepolia). |
| `WALLET_SIGNER_RPC_URLS` | Chain RPC, reached through Tor unless break-glass. |
| `WALLET_SIGNER_POI_NODES` | POI node URLs. |
| `WALLET_SIGNER_TOR_MODE` | `docker`, `system`, or `external`. |
| `WALLET_SIGNER_TOR_SOCKS` | SOCKS5 endpoint. |
| `WALLET_SIGNER_TOR_BREAKGLASS` | Developer-only direct RPC; refused in release. |
| `WALLET_TOR` / `WALLET_TOR_SOCKS` | `1` routes all wallet traffic (public RPC, Uniswap, x402, Railgun POI) through Tor; auto-on with the Railgun signer. `wallet_status.transport` reports it. |
| `WALLET_SIGNER_RELEASE` | `1` refuses the break-glass path. |
| `WALLET_SHIELDED_BACKEND` | `mock` for tests only. |
| `WALLET_SIGNER_DEMO` | `1` allows the headless passphrase file (tests only). |
| `EGRESS_ENABLED` | `0` disables the wallet MCP egress JSONL. |
| `EGRESS_LOG_FILE` | JSONL file the wallet MCP writes and the host tails (`make demo`: `~/.pi/wallet/egress.jsonl`). |
| `EGRESS_CHAT` | `hidden` (default), `collapsed`, or `full` audit blocks in the TUI; `/export` always keeps them. |
| `WALLET_X402_DEMO_URL`, `WALLET_X402_BLOGS_URL`, `WALLET_X402_ENDPOINTS` | Per-API x402 seller URLs (one port each). |

## Checks to run after changing a surface

```bash
npm test                  # all feature tests
npm run test:cybertron
npm run test:wallet
npm run typecheck
npm run check:legacy-prefix
```

The sandbox reads `.pi` project trust before those tools load. Project skills
such as this one are also project-scoped, so Pi must trust the repo before the
skill appears in the startup resource list.
