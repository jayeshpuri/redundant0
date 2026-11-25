# Wallet MCP integration

The merged `wallet/` server exposes public EVM tools and shielded Railgun tools
over MCP stdio. There is no HTTP signer and no wallet UI.

## Trust boundary

- The model may call proposal tools only: `prepare_payment`, `prepare_transfer`,
  `shield`, `private_transfer`, `unshield`, and read-only status tools.
- The shielded signer resolves decimals, contacts, fees, calldata, and proofs
  itself. It binds the approved fields to `approvalHash` before broadcast.
- The MCP server asks Pi's approval bridge, which shows Pi's modal Deny/Allow prompt. The model
  never receives its link, token, keys, or the signer's internal state.
- `wallet_disclosure` reports what the model, RPC, and chain saw.

## Enabling the shielded tools

```bash
export WALLET_SIGNER_ENABLED=1
export WALLET_SIGNER_DIR="$HOME/.pi/wallet-signer"
export WALLET_SIGNER_PASSPHRASE_FILE="$HOME/.pi/wallet-signer/passphrase" # 0600
export WALLET_SIGNER_CHAIN_ID=11155111
export WALLET_SIGNER_RPC_URLS=http://127.0.0.1:8545
export WALLET_SIGNER_SIM_RPC=http://127.0.0.1:8546
export WALLET_SIGNER_POI_NODES=https://your-poi-node
```

The signer runs in-process inside the MCP server for the hackathon. Split it
into its own process before holding real funds. `WALLET_SIGNER_DEMO=1` is only
for the test passphrase file and test funds.

The server still starts with these unset; `privacy_status` reports the shielded
side disabled and public tools keep working.

## Tool contract

| Tool | Input | Returns |
|---|---|---|
| `privacy_status` | — | enabled, hasWallet, unlocked, transport |
| `shield` | `token`, `amount`, optional `recipient`/`chainId` | draft status |
| `private_transfer` | `token`, `amount`, `recipient`, optional `chainId` | draft status |
| `unshield` | `token`, `amount`, `recipient`, optional `chainId` | draft status |
| `private_draft_status` | `id` | current draft status |

`recipient` must be a raw 0x/0zk address or an ENS name; `self` is accepted for shield.
Contact aliases are handled by the contact book, not the wallet. Raw addresses are unverified and force confirmation.

## Setup

There is no signup UI. Use the terminal:

```bash
export WALLET_SIGNER_PASSPHRASE_FILE="$HOME/.pi/wallet-signer/passphrase"
npm run wallet:setup -- create
```

The recovery phrase is printed once (requires a TTY). The MCP process
auto-unlocks from the passphrase file only when `WALLET_SIGNER_DEMO=1`; the file
is demo/test-funds only and is deleted by `demo-private.sh stop`.

## Failure behavior

- Tor down or not proven: shielded proposals are denied and `privacy_status`
  reports the reason. There is no direct-RPC fallback.
- Wallet locked: `shield`, `private_transfer`, and `unshield` return
  `status: "denied"` with a message telling the user to unlock/setup.
- Missing recipient: returns `reasons: ["recipient_required"]` before any
  signer work.
- Unknown draft: `private_draft_status` returns `status: "failed"`.

## Local private demo

Requires the system Tor client: `brew install tor` (macOS) or
`apt install tor` (Debian/Ubuntu). `tor.sh` starts it in the background on
`127.0.0.1:9050` and refuses to continue if the SOCKS proxy or a real Tor exit
cannot be confirmed.

```bash
bash wallet/scripts/tor.sh up
bash wallet/scripts/demo-private.sh start
bash wallet/scripts/demo-private.sh status
bash wallet/scripts/demo-private.sh stop
```

`make demo-private` runs the same flow end to end. `demo-private` starts Tor,
the Sepolia fork, the fake POI, creates the shielded demo wallet, writes the MCP
environment, and starts Pi. The fake POI is development-only and refuses
non-Anvil chains.
