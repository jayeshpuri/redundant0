# Source map and configuration

Use this when a tool, command, or signature in `SKILL.md` does not match the
code, or when changing one.

## Composition

`index.ts` loads the extensions in this order:

1. `arcee/src/index.ts` — restores placeholders before the sandbox inspects args
2. `cybertron/index.ts` — replaces bash and registers sandbox tools
3. `contactbook/src/index.ts` — permission prompts and contact commands
4. `megatron/approval-bridge.ts` — exposes the wallet approval prompt to the MCP server
5. `jazz/src/index.ts` — desktop notifications
6. `policy-command.ts` — `/policy`

## Where each surface is defined

| Surface | File |
|---|---|
| Built-in Pi tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`, `codemode`) | `node_modules/@earendil-works/pi-coding-agent/dist/core/tools/` and the host's codemode extension |
| Sandboxed `bash`, `sandbox_status` | `cybertron/src/tools.ts` |
| `sandbox_request_access` | `cybertron/src/tools.ts` (`registerAccessTool`) |
| Sandbox slash commands (`/sandbox`, `/sandbox-enable`, `/sandbox-disable`, `/sandbox-allow`), shortcut `Alt+S`, flag `--no-sandbox` | `cybertron/src/commands.ts`, `cybertron/src/tools.ts` |
| Public wallet MCP tools | `megatron/src/mcp/server.ts` |
| Shielded MCP tools | `megatron/src/mcp/shielded-tools.ts` |
| `prepare_payment` / `prepare_transfer` handling | `megatron/src/mcp/server.ts`, `megatron/src/mcp/draft.ts`, `megatron/src/mcp/payment.ts` |
| Policy schema and evaluation | `megatron/src/mcp/policy.schema.ts`, `megatron/src/mcp/policy.ts` |
| Contacts resolution and masking | `megatron/src/mcp/contacts.ts` |
| Approval bridge and rate limits | `megatron/approval-bridge.ts`, `megatron/src/mcp/approval.ts` |
| PII guard and slash commands (`/pii-status`, `/pii-clear`), placeholder release | `arcee/src/index.ts`, `arcee/src/engine/` |
| Contact book commands (`/contactbook`, `/contact-add`, `/contact-edit`, `/contact-verify`), `/permission-test`, permission UI | `contactbook/src/index.ts` |
| Notification command (`/notify-test`) | `jazz/src/index.ts` |
| Policy command (`/policy`, `/policy sign`) | `policy-command.ts` |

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

`SLACK_READONLY_TOOLS` and `CODEMODE_PII_TOOLS` in `arcee/src/config.ts` decide
which Slack MCP calls may receive restored placeholders; `arcee/src/codemode.ts`
enforces it for codemode scripts.

## Relevant environment variables

| Variable | Purpose |
|---|---|
| `PI_PII_ALLOW_RULES_FALLBACK` | `0` fails startup instead of falling back to rules-only PII detection. |
| `PI_PII_MODEL_DIR` | Alternate GLiNER PII model directory. |
| `PI_PII_DEBUG_TOOL_NAMES` | `1` logs raw and normalized tool names. |
| `WALLET_DIR` | Wallet state directory. |
| `WALLET_POLICY_FILE`, `WALLET_POLICY_KEY_FILE` | Signed policy and its key. |
| `WALLET_NETWORKS_FILE` | Network catalog. |
| `WALLET_LEDGER_FILE`, `WALLET_AUDIT_FILE` | Spend ledger and audit log. |
| `CONTACTBOOK_FILE` | Contact book used for recipient resolution. |
| `WALLET_APPROVAL_MODE` | `auto` (Pi bridge, then tty) or `tty`. |
| `WALLET_NOTIFICATIONS` | `0` disables wallet notifications. |
| `WALLET_SIGNER_ENABLED` | Exposes shielded tools. |
| `WALLET_SIGNER_DIR` | Keystore, SQLite, and proof artifacts. |
| `WALLET_SIGNER_PASSPHRASE_FILE` | 0600 passphrase file for auto-unlock. |
| `WALLET_SIGNER_CHAIN_ID` | Pinned shielded chain (default Sepolia). |
| `WALLET_SIGNER_RPC_URLS` | Verifying RPC (default local Helios). |
| `WALLET_SIGNER_SIM_RPC` | Simulation fork RPC. |
| `WALLET_SIGNER_POI_NODES` | POI node URLs. |
| `WALLET_SIGNER_TOR_MODE` | `docker`, `system`, or `external`. |
| `WALLET_SIGNER_TOR_SOCKS` | SOCKS5 endpoint. |
| `WALLET_SIGNER_TOR_BREAKGLASS` | Developer-only direct RPC; refused in release. |
| `WALLET_SIGNER_RELEASE` | `1` refuses the break-glass path. |
| `WALLET_SHIELDED_BACKEND` | `mock` for tests only. |
| `WALLET_SIGNER_DEMO` | `1` allows the demo passphrase and test auto-unlock. |

## Checks to run after changing a surface

```bash
npm test                  # all feature tests
npm run test:cybertron
npm run test:megatron
npm run test:pii
npm run typecheck
npm run check:legacy-prefix
```

The sandbox reads `.pi` project trust before those tools load. Project skills
such as this one are also project-scoped, so Pi must trust the repo before the
skill appears in the startup resource list.
