# Commands only the user can run

You cannot run these. When a request needs one, tell the user the exact
command and what it will do. Pi slash commands are typed into the Pi prompt;
terminal commands run in a shell in the repo (`npm run wallet -- <command>`,
or `pi-wallet <command>` if it is installed).

## Pi slash commands

| Command | What it does | Tell the user when… |
|---|---|---|
| `/help [start\|wallet\|money\|pi\|ask\|advanced\|settings\|all\|<command>]` | Every command at every level; `/wallet-help` is an alias. | They ask what they can do or which command to use. |
| `/policy` | Show the public wallet's signed policy: chains, per-tx and daily caps, fee cap, file path. | They ask about limits in detail. |
| `/policy sign` | Re-sign the public policy file with the owner key, after a confirmation. | They want to change public spending limits, or payments say there is no valid policy. |
| `/contactbook` | Pick a contact and insert an opaque `contact:<id>` reference, or choose **Manage contacts** to add or edit one without leaving the picker. | They want to choose a recipient without typing the address, or add/edit one in the same flow. |
| `/contact-add` | Alias for `/contactbook` → Manage → Add new contact: name, address (`0x…`, `0zk1…`, or `.eth`), chain (`eip155:<id>` or `eip155:*`), aliases, notes. | They want to save someone directly. For both public and private payments, save two contacts (e.g. "Alice" with the 0x, "Alice Private" with the 0zk). |
| `/contact-edit` | Alias for `/contactbook` → Manage → Edit a contact: name, aliases, notes, address, or chain. Address and chain changes ask for confirmation. | They want to fix or update a contact directly. |
| `/sandbox` | Sandbox status: runtime, filesystem and network policy, session grants. | They ask why a command was blocked. |
| `/sandbox-allow <domain\|read\|write> <value>` | Grant a domain or path for the session, project, or globally. | `sandbox_request_access` is not enough or they want a lasting grant. |
| `/sandbox-enable` / `/sandbox-disable` | Turn the sandbox on or off for the session (`Alt+S` toggles). Disabling asks for confirmation. | Only if they ask. Never suggest disabling it to get around a block. |
| `/optimus` | Optimus guard status. | They ask why a tool call was blocked or asked. |
| `/optimus-reset` | Clear the session's taint flag (set when a tool output looked like an injected instruction). | Every call now asks because the session is tainted, and they have checked it is safe. |
| `/optimus-connect` | Connect or reconnect the OpenRouter key Optimus uses. | Every call asks because no key is connected. |
| `/permission-test` | Show the approval dialog without doing anything. | They want to test the prompt. |
| `/notify-test` | Send a test desktop notification. | They want to test notifications. |
| `/mcp` | Show MCP servers (including `pi-wallet`), tool counts, and exposure. | Wallet tools seem missing. |
| `/skill:ethereum-access-layer` | Load this skill. | You need it reloaded. |

`/pii-status` and `/pii-clear` belong to the PII guard in `pii/`, which is
currently not loaded by `index.ts`. They are not available in this build.

## Terminal: start a demo

| Command | What it does |
|---|---|
| `make demo` | Local Sepolia fork, real Railgun ZK wallet with test funds, contacts, signed policy, then Pi. No Tor. |
| `make demo-private` | The same, with the shielded signer through Tor; fails closed without Tor. |
| `make demo SHIELDED=mock` / `SHIELDED=off` | Shielded tools on an in-process mock (no chain) / no shielded tools. |
| `make demo WALLET=anvil` | Anvil test key #0 signs; shielded tools off. |
| `make demo-stop` / `make demo-reset` | Stop the demo / stop it and archive `.demo` so the next run starts a fresh wallet. |
| `make help` | All make targets plus the wallet CLI guide. |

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
| `policy`, `policy set --token SYM [--per-tx N] [--daily N] [--auto N]`, `policy kill on\|off` | Show or change the **shielded** wallet's limits, or block every send. |
| `export mnemonic`, `restore-guide` | Show the recovery phrase again (terminal only) / how to restore elsewhere. |
| `help [topic]` | The same text as `/help`. |

Public limits live in the signed policy (`/policy sign`); shielded limits are
set with `policy set` in the terminal.
