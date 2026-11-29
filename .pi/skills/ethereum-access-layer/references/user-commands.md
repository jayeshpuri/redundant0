# Commands only the user can run

You cannot run these. When a request needs one, tell the user the exact
command and what it will do. Pi slash commands are typed into the Pi prompt;
terminal commands run in a shell in the repo (`npm run wallet -- <command>`,
or `pi-wallet <command>` if it is installed).

## Pi slash commands

| Command | What it does | Tell the user when… |
|---|---|---|
| `/wallets` | List, create, import, select or remove public accounts, view balances, and open **Wallet help**. | They want to manage wallets or find commands. |
| `/networks` | Add or select an RPC for a local network, testnet, or mainnet. | They want to switch the public wallet's network. |
| `/policy` | Show the public wallet's signed policy: chains, per-tx and daily caps, fee cap, file path. | They ask about limits in detail. |
| `/policy edit` | Open a nested arrow-key menu (limits, chains, tokens, sessions, disclosure, agent), then show a field-level diff and re-sign after one confirmation. Esc walks back; Deny changes nothing. | They want to change public spending limits without leaving Pi or typing JSON. |
| `/policy sign` | Re-sign the public policy file with the owner key, after a confirmation. | They edited `~/.pi/wallet/policy.json` directly, or payments say there is no valid policy. |
| `/contacts` | Pick a contact and insert an opaque `contact:<id>` reference, or choose **Manage contacts** → Add new / Edit a contact. Add asks for name, address (`0x…`, `0zk1…`, or `.eth`), chain (`eip155:<id>` or `eip155:*`), aliases, and notes; edit changes one field, with a confirmation for address/chain. | They want to choose a recipient without typing the address, or save/fix a contact in the same flow. For public and private payments, save two contacts (e.g. "Alice" with the 0x, "Alice Private" with the 0zk). |
| `/sandbox` | Sandbox status: runtime, filesystem and network policy, session grants. | They ask why a command was blocked. |
| `/sandbox-allow <domain\|read\|write> <value>` | Grant a domain or path for the session, project, or globally. | `sandbox_request_access` is not enough or they want a lasting grant. |
| `/sandbox-enable` / `/sandbox-disable` | Turn the sandbox on or off for the session (`Alt+S` toggles). Disabling asks for confirmation. | Only if they ask. Never suggest disabling it to get around a block. |
| `/optimus` | View guard status, connect OpenRouter, or clear the session review flag. | They ask about the guard, need to connect a key, or want to clear a review flag after checking the session. |
| `/permission-test` | Show the approval dialog without doing anything. | They want to test the prompt. |
| `/notify-test` | Send a test desktop notification. | They want to test notifications. |
| `/automations` | List, show, create, pause, resume, run, delete, emit or fulfil durable automations. `create` with a `payment` action opens a modal card that signs a scoped authorization (sign now, pay later); the card says the permission is reused on every run. Deny/Esc creates nothing. | They want something to happen later (time, interval, cron, event, or a condition you verify), or want to inspect/cancel a deferred payment. You can also create jobs yourself with `automation_create`, but a payment or shell job still needs the human popup. |
| `/mcp` | Show MCP servers (including `pi-wallet`), tool counts, and exposure. | Wallet tools seem missing. |
| `/skill:ethereum-access-layer` | Load this skill. | You need it reloaded. |

## Terminal: start a demo

| Command | What it does |
|---|---|
| `make demo` | Live Sepolia through Tor (fails closed without it): first asks to create or import a wallet (later: continue, switch account, add an account, import another), then real Railgun ZK, x402 paid APIs, signed policy, and Pi. Fund the 0x from a faucet. |
| `make demo RPC=<url>` | The same with your own Sepolia RPC (also editable with `/networks`). |
| `make demo WALLET_PHRASE=<file>` | First run only: import your recovery phrase from a 0600 file, without the prompt. |
| `make demo-stop` | Stop the x402 sellers. |
| `forge build --root wallet/contracts`, then `set -a; . ~/.pi/wallet/env.sh; set +a; bash wallet/scripts/with-node22.sh npx tsx wallet/scripts/live/deploy.ts [--seed-vault]` | Optional: deploy the vault and 7702 Delegation Framework to Sepolia through Tor (asks first); the next `make demo` signs them into the policy. |

## Terminal: wallet CLI (`npm run wallet -- <command>`)

Secrets are typed here with hidden input. Never paste them into Pi.

| Command | What it does |
|---|---|
| `init` | Create a wallet: public account + shielded wallet from one recovery phrase. |
| `import` (`--file <f>`, `--public`, `--shielded`) | Import a recovery phrase: public 0x + shielded 0zk. |
| `import-key` | Add a public 0x account from a private key. A private key cannot make a 0zk wallet. |
| `accounts`, `accounts create`, `accounts select <0x>` | List, add, or switch public accounts (restart Pi after switching). |
| `whoami` | Both addresses: public 0x and private 0zk. |
| `status` | Shielded wallet state, both addresses, transport. |
| `balance [--token SYM]` | Public, shielded, spendable, and clearing balances. |
| `shield`, `send`, `unshield`, `swap`, `wrap` | The same moves as the Pi tools, with a terminal approval prompt. |
| `policy`, `policy set [--token SYM] [--per-tx N] [--daily N] [--auto N] [--fee-allowance N] [--max-fee-bps N] [--sends-per-hour N]`, `policy kill on\|off` | Show or change the **shielded** wallet's limits (shielded ETH counts as WETH), fee cap (flat allowance or % of amount, whichever is larger) and hourly send limit, or block every send. `privacy_status.privateLimits` shows the current values. |
| `export mnemonic`, `restore-guide` | Show the recovery phrase again (terminal only) / how to restore elsewhere. |
| `help [topic]` | The same guide as **Wallet help** in `/wallets`. |

Public limits live in the signed policy (`/policy edit`, or `/policy sign` after
a direct file edit); shielded limits are set with `policy set` in the terminal.
A payment denied by a cap, fee cap, disabled token, session cap, or a known
chain not in the policy prompts the human with the single change that would
allow it. Declining keeps the policy unchanged; the model cannot accept.
