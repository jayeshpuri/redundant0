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
wallet/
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

Run from the repository root:

```bash
make demo        # Sepolia fork + real Railgun ZK + your own new wallet + Pi (no Tor)
make demo-stop   # stop the fork, POI node, x402 seller and Tor
```

For a manual pass over every locally testable tool, follow
[`docs/local-tool-test-plan.md`](docs/local-tool-test-plan.md).

Advanced flows are direct scripts, not Make targets:

```bash
npm run wallet:mcp                  # merged MCP server (stdio)
npm run test:wallet                 # both suites
npm run typecheck:wallet
bash wallet/scripts/chain.sh up     # bare Sepolia fork (:8555) + simulation (:8556), for the fork test
bash wallet/scripts/tor.sh up       # public Tor network, SOCKS on 9050
make demo-start TOR=1               # the demo fork + wallet with Tor, without opening Pi
make demo-stop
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
`npm run wallet -- help` lists every command. In Pi, choose **Wallet help** from `/wallets`.

### Create or import a wallet

```bash
npm run wallet -- init          # new wallet: shielded + public account, one recovery phrase
npm run wallet -- import        # paste an existing recovery phrase (hidden input)
npm run wallet -- import-key    # paste a private key: public account only, stored encrypted
npm run wallet -- accounts      # list public accounts; `accounts select <0x>` to switch
```

Phrases and keys are typed in the terminal, never in the Pi chat. A private key
cannot create a shielded wallet; that needs a recovery phrase.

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
| `private_balances` | shielded balances: spendable vs clearing (POI) |
| `private_draft_status` | poll a shielded draft (proof progress, receipt) |
| `wallet_disclosure` | what the model, RPC, and chain saw |

The shielded tools are enabled only with `WALLET_SIGNER_ENABLED=1`. The private
demo sets this and points the project MCP entry at the merged server.

### Agent wallet tools

The server also exposes MetaMask Agent Wallet parity tools: accounts,
balances, message and typed-data signing, raw transactions, decode, request
queue, guard/beast trading modes with a rolling USD outflow limit, local swaps,
ERC-4626 earn, x402 payments, EIP-7702 smart accounts with atomic batching, and
MetaMask Delegation Framework permissions. See
[`docs/agent-wallet.md`](docs/agent-wallet.md). From a terminal:
`pi-wallet agent list`.

## Shielded environment

| Variable | Default | Meaning |
|---|---|---|
| `WALLET_SIGNER_ENABLED` | unset | expose the shielded tools |
| `WALLET_SIGNER_DIR` | `~/.pi/wallet-signer` | keystore, SQLite, artifacts |
| `WALLET_SIGNER_PASSPHRASE_FILE` | unset | 0600 passphrase for auto-unlock |
| `WALLET_SIGNER_CHAIN_ID` | `11155111` | pinned chain |
| `WALLET_SIGNER_RPC_URLS` | `http://127.0.0.1:8545` | chain RPC (through Tor unless break-glass) |
| `WALLET_SIGNER_SIM_RPC` | empty | simulation RPC; empty = the chain RPC |
| `WALLET_SIGNER_BROADCAST` | `public_wallet` | `public_wallet` (self-sign) or `waku` (broadcaster; **disabled by default**) |
| `WALLET_SIGNER_POI` | `dev` | `dev` (local fake node), `real` (public POI node; **disabled by default**), `off` |
| `WALLET_SIGNER_POI_NODES` | per mode | `dev`: `http://127.0.0.1:8547`; `real`: `https://ppoi.fdi.network` |
| `WALLET_SIGNER_CONFIRMATIONS` | `1` | receipts to wait for before `confirmed` |
| `WALLET_SIGNER_RECEIPT_TIMEOUT_MS` | `120000` | after this a draft stays `submitted`; polling re-checks |
| `WALLET_SIGNER_TOR_MODE` | `system` | `system`, `external`, or `docker` (legacy) |
| `WALLET_SIGNER_TOR_SOCKS` | `127.0.0.1:9050` | SOCKS5 endpoint |
| `WALLET_SIGNER_TOR_BREAKGLASS` | unset | developer-only direct RPC; refused in release |
| `WALLET_TOR` | auto | `1`: route **all** wallet traffic through Tor from startup (public RPC, Uniswap quotes/swaps, x402 paid APIs, Railgun POI/artifacts/quick-sync). Auto-on when the Railgun signer is enabled without break-glass. Loopback stays direct; no direct fallback when Tor is down. `wallet_status.transport` shows it |
| `WALLET_TOR_SOCKS` | `WALLET_SIGNER_TOR_SOCKS` | SOCKS5 endpoint for `WALLET_TOR` |
| `TOR_BOOTSTRAP_TIMEOUT` | `300` | seconds `tor.sh up` waits for a confirmed Tor exit |
| `TOR_BRIDGES_FILE` | unset | bridge lines for networks that block Tor; `tor.sh` then runs its own tor on `127.0.0.1:9150` |
| `WALLET_SIGNER_RELEASE` | unset | `1` refuses the break-glass |
| `WALLET_SHIELDED_BACKEND` | real | `railgun` (both demos), `mock` (tests), `devnet` (legacy offline simulation: simulated pool on a plain local Anvil, no ZK proofs) |
| `WALLET_SIGNER_SWAP_ROUTER` | unset | demo only: private-swap router; accepted only when every chain RPC is Anvil (`make demo` sets its LocalSwap router) |
| `WALLET_SIGNER_DEVNET_ESCROW_KEY`, `WALLET_SIGNER_DEVNET_CONTRACTS` | unset | legacy devnet backend: pool account key and `{usdc, weth, router}` |
| `WALLET_APPROVAL_MODE` | `auto` | `auto` (Pi bridge, then tty) or `tty` |
| `WALLET_SIGNER_DEMO` | unset | `1` allows the demo passphrase file and test auto-unlock |
| `WALLET_SIGNER_WAKU_FEE_SIGNER` | unset | trusted broadcaster fee signer(s), comma-separated 0zk addresses; required by `WALLET_SIGNER_BROADCAST=waku` |

## Railgun: what is real, what is off by default

Real, on the default path (self-signed, dev POI, Anvil Sepolia fork):

- Engine, wallet create/import, merkletree scan, Groth16 proofs (snarkjs).
- Shield, private transfer and unshield for ERC-20s and **native ETH**
  (shield wraps through RelayAdapt; unshield pays out native ETH). ETH and
  WETH share one shielded pool and one policy bucket.
- The built transaction is **decoded from its calldata** before signing
  (`src/shielded/wallet/effect.ts`): Railgun target, token, amount, unshield
  recipient, chain id and `value` must match what you approved. Fields Railgun
  encrypts on-chain (private-transfer recipient/amount, shield npk) cannot be
  decoded and stay bound to the SDK input.
- Simulation before every send. A shield that needs an exact approval first is
  simulated after a snapshot approval on Anvil; elsewhere only the approval is
  simulated.
- Receipts: `submitted` → `confirmed`, or `failed` with `reverted_onchain`
  (the daily-cap reservation is released). Proof progress is reported.
- After a confirmed send, spent POIs are generated (`generatePOIsForWallet`).
- `pi-wallet poi`, `pi-wallet rescan`, `pi-wallet artifacts fetch`.

Implemented but **disabled by default** (switch on for real wallets):

- **Broadcaster (`WALLET_SIGNER_BROADCAST=waku`).** Without it, private
  transfers and unshields are signed by your public 0x, which links it to
  them on-chain. `privacy_status` reports this as `linkability`, and every
  self-signed private send asks for approval. The Waku path uses
  `@railgun-community/waku-broadcaster-client-node` 10.0.1 (optional
  dependency), quotes a fee in the sent token, and re-quotes before proving;
  a fee above the approved cap is refused. It needs
  `WALLET_SIGNER_WAKU_FEE_SIGNER` (the trusted fee signer's 0zk address);
  without it the broadcaster refuses to start.
- **Real POI (`WALLET_SIGNER_POI=real`).** Uses public POI nodes. The default
  `dev` mode uses `scripts/dev-poi.ts`, which approves everything and is
  refused unless every chain RPC is Anvil.

## Honest limits

- The signer runs in-process inside the MCP server for the hackathon. The
  propose/approve boundary is logical, not procedural; split it into its own
  process before holding real funds.
- The passphrase file is demo-only (`WALLET_SIGNER_DEMO=1`), test funds only,
  kept in `.demo` and archived by `make demo-reset`.
- Same OS user can read the encrypted files and passphrase file; run the MCP
  server as a separate user/container for a stronger boundary.
- The Railgun SDK takes the encryption key as a JS hex string, which cannot be
  wiped from memory.
- Tor routing is process-wide (`installTorProcessRouting`): ethers JSON-RPC,
  global `fetch`, and the default `http`/`https` agents (the Railgun SDK's
  axios and `@whatwg-node/fetch` clients for POI nodes, artifact downloads and
  quick-sync). Not covered: the Waku broadcaster (libp2p TCP to Waku peers;
  off by default), and Pi's own LLM traffic.
- Tor hides your IP from the RPC, APIs and POI nodes. Public 0x trades and
  sends remain public on-chain and in the mempool.
- Chain 31337 has no Railgun deployment: the real backend checks for code at
  the Railgun proxy and refuses. Both demos therefore fork Sepolia.
- The Waku broadcaster path has not been run against the live Waku network
  yet; it is off by default for that reason.
- Node 22 prints `ExperimentalWarning: SQLite is an experimental feature` at
  startup because the signer uses `node:sqlite`; this is expected.

## Tests

```bash
npm run test:wallet        # mock backend + calldata decoder + live tooling (local Anvil only)
# Real backend on a Sepolia fork (slow; needs network for quick-sync/artifacts):
bash wallet/scripts/chain.sh up && npx tsx wallet/scripts/dev-poi.ts &
RAILGUN_FORK_TEST=1 npx tsx --test wallet/test/shielded/railgun-fork.test.ts
```

## For the local Sepolia fork (recommended for testing):
```bash
make demo           # fork + dev POI + funded wallet + Pi (make demo-private: + Tor)
```

## Live Sepolia (11155111)

The same wallet on the real test network: no fork, no funding cheats. State
lives outside the repo in `~/.pi/wallet-sepolia/` (env, signed policy,
networks, contacts, `deployments.json`, `x402.json`) and
`~/.pi/wallet-signer-sepolia/` (Railgun data). The shielded signer and demo
remain testnet only. The public wallet supports local, testnet, and mainnet
RPCs through `/networks`, subject to the signed wallet policy.

**1. An RPC with your own key.** dRPC or Alchemy: sign in with Google, GitHub
or email (a wallet sign-in only signs a login message; never approve a
transaction there), create a key, copy the Ethereum Sepolia HTTPS URL. Or run
your own node (Geth/Reth + Lighthouse with `--network sepolia`, checkpoint
sync) and use `http://127.0.0.1:8545`.

**2. Tor** for all wallet traffic: the signer's RPC and, with `WALLET_TOR=1`,
the public RPC, Uniswap, x402 and POI requests (it fails closed without it):
`sudo apt install tor && sudo systemctl start tor` (macOS:
`brew install tor && brew services start tor`). `NO_TOR=1` is a developer
break-glass that shows your IP to the RPC provider.

**3. Set up, create the wallet, fund it.**

```bash
make live-setup               # asks for the RPC URL (hidden), checks it is Sepolia, signs the policy
make live-init                # first time: 0x + 0zk from one recovery phrase (shown once)
# fund the 0x: Sepolia ETH (Google Cloud Web3 faucet), USDC (faucet.circle.com, Ethereum Sepolia)
source ~/.pi/wallet-sepolia/env.sh && pi-wallet tor status && pi-wallet balance && pi-wallet poi
```

**4. Optional: deploy the demo contracts and run x402 on this machine.**

```bash
make live-deploy              # MockVault + 7702 Delegation Framework from your selected account (y/N first)
make live-deploy SEED_VAULT=1 # also deposit 5 USDC + 1 USDC yield into the vault
make live-x402                # x402 seller on 127.0.0.1, paid to your "x402 merchant" account
make live-stop                # stop the seller
```

Deploys cost well under 0.01 Sepolia ETH at normal testnet gas; the script
prints the upper-bound cost and your balance before asking. They resume after
an interruption and a second run deploys nothing. The merchant account (the
next HD account of your phrase, never selected) pays settlement gas: fund it
with `pi-wallet send --to <merchant 0x> --token ETH --amount 0.002`.

**5. Start Pi.** `make live` re-runs the setup (signs `deployments.json` and a
running seller into the policy) and opens Pi. `make demo` switches Pi back to
the fork.

| Feature | Live Sepolia |
|---|---|
| Public ETH/USDC sends, approvals, signed policy, audit, Tor | yes |
| Swaps: Uniswap V2 + V3 (official Sepolia deployments), Chainlink ETH/USD prices | yes; testnet pools are not priced like the feed, so the price-impact/TWAP guards may refuse trades |
| Shield | yes |
| Private send / unshield | yes with Railgun wallet SDK 11.x (10.4.0 shipped outdated circuit keys: `Invalid Snark Proof`) |
| Vault (ERC-4626), 7702 delegation | after `make live-deploy` |
| x402 paid API | while `make live-x402` runs (local machine only) |
| Waku broadcaster (unlinkable private sends) | off: untested live, needs `WALLET_SIGNER_WAKU_FEE_SIGNER` |

The live policy is generated by `wallet/scripts/live/live.py` with small caps
and approval on every payment. A policy you edit and re-sign yourself is kept;
`make live-setup REFRESH_POLICY=1` replaces it (a backup is kept).

**Later: x402 in the cloud.** The seller binds to 127.0.0.1. Hosting it for
other people's agents needs a host setting in `apis/src/server.mjs`,
a container, the facilitator key as a deployment secret, and
`WALLET_X402_DEMO_URL` pointing at the public URL.

##  Running on Local Anvil Devnet (Fast & Free Testing)
   ```bash
# 1. Start local devnet
    make demo

# 2. Set environment to local Anvil (no Railgun contracts there: mock backend)
export WALLET_SIGNER_CHAIN_ID=31337
export WALLET_SIGNER_RPC_URLS=http://127.0.0.1:8545
export WALLET_SHIELDED_BACKEND=mock
export WALLET_SIGNER_TOR_BREAKGLASS=1

# 3. Check status & balance
pi-wallet status
pi-wallet balance
```
