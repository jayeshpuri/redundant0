# wallet

One local MCP server for both wallets:

- `src/mcp/` — the public EVM wallet, policy/ledger/audit, MCP tools, and the
  Pi's own modal Deny/Allow prompt. The model only proposes drafts.
- `src/shielded/` — the Railgun signer: keystore, MAC-signed policy,
  approval-hash binding, prove/populate/broadcast, and the Tor transport check.
- `scripts/` — Anvil devnet, Tor, Sepolia fork, fake POI, and the private demo.
- `test/` — MCP tests and shielded signer/transport tests.

There is no wallet web UI and no separate signer HTTP process. The MCP server
holds the shielded signer in-process; the model can propose and poll, and the
human confirms through Pi's modal Deny/Allow prompt (TTY fallback). The bridge
writes `~/.pi/wallet/approval.json` (0600, outside the sandbox-readable project);
the model never sees its token. Keys, the approval link, and the signer state are
never returned to the model.

## Layout

```text
megatron/
  src/mcp/          public wallet + MCP tools + Pi approval bridge
  src/shielded/     Railgun signer + Tor transport
  src/cli/          human CLI (lock, runtime, approval, commands, shell)
  scripts/          devnet, Tor, chain, fake POI, setup, private demo
  test/mcp/         public wallet and MCP tests
  test/shielded/    policy/approval/tamper/Tor tests
  docs/             integration, ADR, residual-risk notes
  examples/         policy/networks/MCP examples
```

## Commands

Run from `pi-integration/`:

```bash
make demo        # Anvil + MockUSDC + policy + contacts + Pi
make demo-stop   # stop the Anvil process
```

Advanced flows are direct scripts, not Make targets:

```bash
npm run wallet:mcp                  # merged MCP server (stdio)
npm run test:wallet                 # both suites
npm run typecheck:wallet
bash megatron/scripts/chain.sh up     # Sepolia fork (:8545) + simulation (:8546)
bash megatron/scripts/tor.sh up       # public Tor network, SOCKS on 9050
bash megatron/scripts/demo-private.sh start
bash megatron/scripts/demo-private.sh stop
```

## Shielded setup

There is no web setup page. Use the terminal CLI:

```bash
export WALLET_SIGNER_DIR="$HOME/.pi/wallet-signer"
export WALLET_SIGNER_PASSPHRASE_FILE="$HOME/.pi/wallet-signer/passphrase"  # 0600

npm run wallet:setup -- create
npm run wallet:setup -- status
```

`create` prints the recovery phrase once. Import with
`WALLET_SIGNER_MNEMONIC_FILE` (0600) and `npm run wallet:setup -- import`.
The MCP process auto-unlocks from `WALLET_SIGNER_PASSPHRASE_FILE`; without it,
the wallet stays locked and every shielded proposal is denied.

## Human CLI

The same signer has a human door that works with Pi and the MCP server stopped:

```bash
npm run wallet -- status
npm run wallet -- whoami
npm run wallet -- balance
npm run wallet -- send --to 0xAlice... --token USDC --amount 20
npm run wallet -- shell
```

See `docs/cli.md` for commands, exit codes, the lock file, and approval rules.

## Agent surface

| Tool | Purpose |
|---|---|
| `wallet_status`, `wallet_networks`, `wallet_token_catalog` | public wallet state |
| `prepare_payment`, `prepare_transfer`, `draft_status` | public transfers |
| `list_contacts`, `resolve_recipient` | saved contacts: list all or resolve one |
| `privacy_status` | shielded wallet enabled/locked/transport |
| `shield` | public 0x → shielded pool |
| `private_transfer` | shielded 0zk → 0zk/ENS |
| `unshield` | shielded pool → public 0x |
| `private_draft_status` | poll a shielded draft |
| `wallet_disclosure` | what the model, RPC, and chain saw |

The shielded tools are enabled only with `WALLET_SIGNER_ENABLED=1`. The private
demo sets this and points the project MCP entry at the merged server.

## Shielded environment

| Variable | Default | Meaning |
|---|---|---|
| `WALLET_SIGNER_ENABLED` | unset | expose the shielded tools |
| `WALLET_SIGNER_DIR` | `~/.pi/wallet-signer` | keystore, SQLite, artifacts |
| `WALLET_SIGNER_PASSPHRASE_FILE` | unset | 0600 passphrase for auto-unlock |
| `WALLET_SIGNER_CHAIN_ID` | `11155111` | pinned chain |
| `WALLET_SIGNER_RPC_URLS` | `http://127.0.0.1:8545` | local verifying RPC (Helios) |
| `WALLET_SIGNER_SIM_RPC` | `http://127.0.0.1:8546` | local simulation fork |
| `WALLET_SIGNER_POI_NODES` | empty | POI node URLs |
| `WALLET_SIGNER_TOR_MODE` | `docker` | `docker`, `system`, or `external` |
| `WALLET_SIGNER_TOR_SOCKS` | `127.0.0.1:9050` | SOCKS5 endpoint |
| `WALLET_SIGNER_TOR_BREAKGLASS` | unset | developer-only direct RPC; refused in release |
| `WALLET_SIGNER_RELEASE` | unset | `1` refuses the break-glass |
| `WALLET_SHIELDED_BACKEND` | real | `mock` for tests only |
| `WALLET_APPROVAL_MODE` | `auto` | `auto` (Pi bridge, then tty) or `tty` |
| `WALLET_SIGNER_DEMO` | unset | `1` allows the demo passphrase file and test auto-unlock |

## Honest limits

- The signer runs in-process inside the MCP server for the hackathon. The
  propose/approve boundary is logical, not procedural; split it into its own
  process before holding real funds.
- The passphrase file is demo-only (`WALLET_SIGNER_DEMO=1`), test funds only,
  and deleted by `demo-private.sh stop`.
- The real backend still self-signs, so the public 0x pays gas and is linked to
  the private send. Broadcaster/Waku is not wired yet; the approval prompt says
  so and forces a confirmation.
- Same OS user can read the encrypted files and passphrase file; run the MCP
  server as a separate user/container for a stronger boundary.
- The Railgun SDK takes the encryption key as a JS hex string, which cannot be
  wiped from memory.
- Shield simulation is skipped when an exact allowance is sent first; the
  allowance itself is simulated, and the shield tx is bound to the approved
  token/amount/recipient.
- Broadcaster fees and Waku sending are still TODOs; the self-sign path is used
  on the fork.
- The fake POI node approves everything and is hard-guarded to Anvil.
- Node 22 prints `ExperimentalWarning: SQLite is an experimental feature` at
  startup because the signer uses `node:sqlite`; this is expected.

 ## For Local Anvil (31337):
 ```bash
export WALLET_SIGNER_CHAIN_ID=31337
export WALLET_SIGNER_RPC_URLS=http://127.0.0.1:8545
```

## For Live Sepolia (11155111):
```bash
export WALLET_SIGNER_CHAIN_ID=11155111
export WALLET_SIGNER_RPC_URLS=https://ethereum-sepolia-rpc.publicnode.com

```
# can use both npm run wallet --cmd or pi-wallet cmd

## start tor
```bash
 brew install tor && brew services start tor

 pi-wallet tor status.   # tor status
```

## Initialize or Restore Wallet
```bash
  pi-wallet init
```
# Fund using Google faucenet

##  Running on Local Anvil Devnet (Fast & Free Testing)
   ```bash
# 1. Start local devnet
    make demo

# 2. Set environment to local Anvil
export WALLET_SIGNER_CHAIN_ID=31337
export WALLET_SIGNER_RPC_URLS=http://127.0.0.1:8545
export WALLET_SHIELDED_BACKEND=mock
export WALLET_SIGNER_TOR_BREAKGLASS=1

# 3. Check status & balance
pi-wallet status
pi-wallet balance
```
