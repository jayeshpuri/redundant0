# Source map and configuration

Use this when a tool, command, or signature in `SKILL.md` does not match the
code, or when changing one.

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
| Contacts resolution and masking; `addressKind` (0x vs 0zk) matching | `wallet/src/mcp/contacts.ts` |
| Wallet help in `/wallets` (also `npm run wallet -- help`) | `wallet/src/help.ts`, `wallet/networks-wallets-commands.ts` |
| Optimus menu (`/optimus`) | `optimus/src/index.ts` |
| Approval bridge (3 s prompt gap) | `wallet/approval-bridge.ts`, `wallet/src/mcp/approval.ts` |
| Pi password prompt: socket server, approved-id registry (single use, 120 s), masked component | `wallet/secret-bridge.ts`, `wallet/secret-prompt-ui.ts`; MCP client side `wallet/src/mcp/secret-channel.ts` |
| Encrypted vault and signing boundary | `wallet/src/vault/`: `vault.ts` (vault.json format, atomic writes, `vault.json.replaced-<ts>` backups), `crypto.ts` (scrypt, HKDF, AES-256-GCM), `service.ts` (`VaultService`: create/restore/import/sign/change password), `accounts.ts` (`wallets.json` public metadata), `digest.ts` (canonical approved-payload digest), `lockout.ts` (failed-password schedule), `password.ts` (password rules), `prompt.ts` + `tty.ts` (masked prompt; TTY outside Pi), `ethers-signer.ts` (vault-backed ethers signer for scripts), `release.ts` + `boot-release.ts` / `boot-test.ts` (capability profile), `testing.ts` (test-only vault fixtures) |
| Shielded unlock (`privacy_unlock`) | `wallet/src/mcp/shielded-tools.ts` |
| Terminal setup commands (`init`, `restore`, `import-key`, `password`, `export-phrase`, `accounts`) | `wallet/src/cli/accounts.ts`, `wallet/src/cli/commands.ts` |
| `[egress]` / `[optimus]` audit blocks, context filter, wallet JSONL tail | `audit/index.ts`, `audit/format.ts`, `audit/tail.ts`, `wallet/src/mcp/egress.ts` |
| Jev decision subscription and outbound fetch egress | `optimus/src/state.ts` (`onDecision`), `optimus/src/client.ts` (`setOptimusEgressSink`) |
| Contact book command (`/contacts` with Manage → add/edit), `/permission-test`, permission UI | `contactbook/src/index.ts` |
| Notification command (`/notify-test`) | `notifications/src/index.ts` |
| Policy command (`/policy`, `/policy sign`) | `policy-command.ts` |

## MCP server registration

Project config: `.pi/mcp.json` (gitignored). It defines the `pi-wallet` server
with `WALLET_DIR`, `WALLET_POLICY_FILE`, `WALLET_POLICY_KEY_FILE`,
`WALLET_NETWORKS_FILE`, `WALLET_LEDGER_FILE`, `WALLET_AUDIT_FILE`,
`CONTACTBOOK_FILE`, `EVM_RPC_URL`, `EVM_CHAIN_ID`, `WALLET_APPROVAL_MODE`,
`WALLET_NOTIFICATIONS`, and `WALLET_SIGNER_ENABLED`. It never contains a
password, passphrase, recovery phrase or key.

Default MCP exposure is `codemode`. For this server the model reaches tools as
`tools.mcp__pi_wallet__<tool>` inside `codemode`, or through `tool_search` if
the server is configured as `deferred`. Set `exposure` in `.pi/mcp.json` or a
user-level MCP config to change it for a session.

## Relevant environment variables

| Variable | Purpose |
|---|---|
| `WALLET_DIR` | Wallet state directory (holds `vault.json`, `wallets.json`, `lockout.json`, `secret.sock`). |
| `WALLET_VAULT_FILE` | Encrypted vault (default `<WALLET_DIR>/vault.json`). |
| `WALLET_LOCKOUT_FILE` | Failed-password counter (default `<WALLET_DIR>/lockout.json`). |
| `WALLET_SECRET_SOCKET` | Unix socket Pi answers password prompts on (default `<WALLET_DIR>/secret.sock`, 0600). |
| `WALLET_VAULT_SCRYPT_N` | Tests only: lowers the vault's scrypt cost. |
| `DEMO_WALLET_PASSWORD` | Demo fixture only: `live.py` passes it to `wallet/scripts/live/wallet.ts` to build the demo vault; never in `env.sh`, the server env or `.pi/mcp.json`. |
| `WALLET_POLICY_FILE`, `WALLET_POLICY_KEY_FILE` | Signed policy and its key. |
| `WALLET_NETWORKS_FILE` | Network catalog. |
| `WALLET_LEDGER_FILE`, `WALLET_AUDIT_FILE` | Spend ledger and audit log. |
| `CONTACTBOOK_FILE` | Contact book used for recipient resolution. |
| `WALLET_APPROVAL_MODE` | `auto` (Pi bridge, then tty) or `tty`. |
| `WALLET_NOTIFICATIONS` | `0` disables wallet notifications. |
| `WALLET_SIGNER_ENABLED` | Exposes shielded tools. |
| `WALLET_SIGNER_DIR` | Keystore, SQLite, and proof artifacts. |
| `WALLET_SIGNER_IDLE_LOCK_MS` | Re-lock the shielded signer after this idle time (default 15 min). |
| `WALLET_SIGNER_CHAIN_ID` | Pinned shielded chain (default Sepolia). |
| `WALLET_SIGNER_RPC_URLS` | Chain RPC, reached through Tor unless break-glass. |
| `WALLET_SIGNER_POI_NODES` | POI node URLs. |
| `WALLET_SIGNER_TOR_MODE` | `docker`, `system`, or `external`. |
| `WALLET_SIGNER_TOR_SOCKS` | SOCKS5 endpoint. |
| `WALLET_SIGNER_TOR_BREAKGLASS` | Direct RPC for test-profile fixtures only; refused by every release process. |
| `WALLET_TOR` / `WALLET_TOR_SOCKS` | `1` routes all wallet traffic (public RPC, Uniswap, x402, Railgun POI) through Tor; auto-on with the Railgun signer. `wallet_status.transport` reports it. |
| `WALLET_SHIELDED_BACKEND` | `mock` for tests only. |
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
