# Commands only the user can run

You cannot run these. When a request needs one, tell the user the exact
command and what it will do. Pi slash commands are typed into the Pi prompt;
terminal commands run in a shell in the repo (`npm run wallet -- <command>`,
or `pi-wallet <command>` if it is installed).

## Pi slash commands

| Command | What it does | Tell the user when… |
|---|---|---|
| `/wallets` | With no vault: **Create a new wallet** or **Restore from recovery phrase**. Otherwise: list, create, import a private key, select (no password) or remove accounts, change the wallet password, view balances, and open **Wallet help**. Every secret goes into a masked prompt. | They want to set up or manage wallets, change the password, or find commands. |
| `/networks` | Add or select an RPC for a local network, testnet, or mainnet. | They want to switch the public wallet's network. |
| `/policy` | Show the public wallet's signed policy: chains, per-tx and daily caps, fee cap, file path. | They ask about limits in detail. |
| `/policy sign` | Re-sign the public policy file with the owner key, after a confirmation. | They want to change public spending limits, or payments say there is no valid policy. |
| `/contacts` | Pick a contact and insert an opaque `contact:<id>` reference, or choose **Manage contacts** → Add new / Edit a contact. Add asks for name, address (`0x…`, `0zk1…`, or `.eth`), chain (`eip155:<id>` or `eip155:*`), aliases, and notes; edit changes one field, with a confirmation for address/chain. | They want to choose a recipient without typing the address, or save/fix a contact in the same flow. For public and private payments, save two contacts (e.g. "Alice" with the 0x, "Alice Private" with the 0zk). |
| `/sandbox` | Sandbox status: runtime, filesystem and network policy, session grants. | They ask why a command was blocked. |
| `/sandbox-allow <domain\|read\|write> <value>` | Grant a domain or path for the session, project, or globally. | `sandbox_request_access` is not enough or they want a lasting grant. |
| `/sandbox-enable` / `/sandbox-disable` | Turn the sandbox on or off for the session (`Alt+S` toggles). Disabling asks for confirmation. | Only if they ask. Never suggest disabling it to get around a block. |
| `/optimus` | View guard status, connect OpenRouter, or clear the session review flag. | They ask about the guard, need to connect a key, or want to clear a review flag after checking the session. |
| `/permission-test` | Show the approval dialog without doing anything. | They want to test the prompt. |
| `/notify-test` | Send a test desktop notification. | They want to test notifications. |
| `/mcp` | Show MCP servers (including `pi-wallet`), tool counts, and exposure. | Wallet tools seem missing. |
| `/skill:ethereum-access-layer` | Load this skill. | You need it reloaded. |

## Terminal: start a demo

| Command | What it does |
|---|---|
| `make demo` | Live Sepolia: the wallet (created on the first run; fund it from a faucet), real Railgun ZK, x402 paid APIs, signed policy, then Pi. No Tor. |
| `make demo RPC=<url>` | The same with your own Sepolia RPC (also editable with `/networks`). |
| `make demo WALLET_PHRASE=<file>` | First run only: build the demo vault from your recovery phrase (0600 file). |
| `make demo-private` | The same, with the signer and wallet traffic through Tor; fails closed without Tor. |
| `make demo-stop` | Stop the x402 sellers. |
| `make deploy [SEED_VAULT=1]` | Deploy the vault and 7702 Delegation Framework to Sepolia (asks first). |
| `make help` | All make targets plus the wallet CLI guide. |

## Terminal: wallet CLI (`npm run wallet -- <command>`)

Secrets are typed here with hidden input only (never as arguments or files).
Never paste them into Pi. The **wallet password** unlocks the encrypted vault
on this device and is asked for at every signature; the **recovery phrase**
restores the wallet anywhere and is never asked for to approve a payment.

| Command | What it does |
|---|---|
| `init [--public-only]` | Create the encrypted vault: choose a password, back up the recovery phrase shown once; also sets up the shielded wallet with the same phrase and password. |
| `restore [--replace] [--public-only\|--shielded]` | Restore from a recovery phrase into a new vault with a new password (also the fix for a forgotten password). `--replace` keeps the old vault as `vault.json.replaced-<time>`. |
| `import-key` | Add a public 0x account from a private key. Back that key up separately; a private key cannot make a 0zk wallet. |
| `password` | Change the wallet password (addresses unchanged). |
| `export-phrase` | Show the recovery phrase for an offline backup (type `show`, then the password). |
| `accounts`, `accounts create`, `accounts select <0x>`, `accounts remove <0x>`, `accounts rebuild` | List, add, switch (no password), remove, or rebuild the public account list from the vault. |
| `whoami` | Both addresses: public 0x and private 0zk. |
| `status` | Shielded wallet state, both addresses, transport. |
| `balance [--token SYM]` | Public, shielded, spendable, and clearing balances. |
| `shield`, `send`, `unshield`, `swap`, `wrap` | The same moves as the Pi tools, with a terminal approval prompt and the wallet password. |
| `policy`, `policy set --token SYM [--per-tx N] [--daily N] [--auto N]`, `policy kill on\|off` | Show or change the **shielded** wallet's limits, or block every send. |
| `export mnemonic`, `restore-guide` | Show the shielded wallet's recovery phrase (terminal only) / how to restore elsewhere. |
| `help [topic]` | The same guide as **Wallet help** in `/wallets`. |

Public limits live in the signed policy (`/policy sign`); shielded limits are
set with `policy set` in the terminal.
