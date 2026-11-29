# wallet

One local MCP server for both wallets:

- `src/mcp/` — the public EVM wallet, policy/ledger/audit, MCP tools, and the
  Pi's own modal Deny/Allow prompt. The model only proposes drafts.
- `src/shielded/` — the Railgun signer: keystore, MAC-signed policy,
  approval-hash binding, prove/populate/broadcast, and the Tor transport check.
- `scripts/` — Sepolia setup (`live/`), x402 sellers, deploys, and Tor.
- `test/` — offline MCP, shielded, CLI and setup tests (fake Sepolia chain),
  and the live Sepolia suite (`test/sepolia/`).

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
  scripts/live/     make demo setup, wallet bootstrap, x402 sellers, deployment helper
  test/mcp/         public wallet and MCP tests
  test/shielded/    policy/approval/tamper/Tor tests
  test/live/        setup, policy, x402 launcher, deploy tests
  test/sepolia/     live Sepolia checks (npm run test:sepolia)
  examples/         policy/networks/MCP examples
```

## Commands

Run from the repository root:

```bash
make demo        # live Sepolia; Tor on by default, with the saved /tor preference respected
make demo-stop   # stop the x402 sellers
```

Advanced flows are direct scripts, not Make targets:

```bash
npm run wallet:mcp                  # merged MCP server (stdio)
npm run test:wallet                 # both suites
npm run typecheck:wallet
npm run test:sepolia                # live Sepolia checks (SEPOLIA_TEST_KEY_FILE adds spends)
bash wallet/scripts/tor.sh up       # public Tor network, SOCKS on 9050
pi-wallet tor status|on|off         # shared Pi/CLI preference; restart to apply
make demo-stop
```

## Shielded setup

There is no web setup page. Use the terminal CLI:

```bash
export WALLET_SIGNER_DIR="$HOME/.pi/wallet/signer"
npm run wallet -- init --shielded-only
npm run wallet -- status
```

`init` prints the recovery phrase once. To restore an existing shielded wallet,
run `pi-wallet import --shielded`, optionally with `--file <0600-file>`.
## Wallet password

The wallet password is chosen by you, never generated, and never written to
disk. `make demo` asks you to choose it on the first run (10+ characters) and
to type it on later runs; one password protects the public keystore and the
Railgun signer. In Pi the wallet server starts locked: after you Accept a
payment or signature, a masked password card shows what is being signed, and
the key is decrypted for that one signature only (3 tries, Esc cancels and
nothing is signed). The Railgun signer unlocks on the first private action and
asks again before every private spend. The model never sees the card or the
password. `WALLET_PASSWORD_FILE` and `WALLET_SIGNER_PASSPHRASE_FILE`
(`WALLET_SIGNER_DEMO=1`) remain only as headless opt-ins for automated tests;
`make demo` never sets them.

Tor routing is user-configurable from `/tor` in Pi or `pi-wallet tor
status|on|off`. The choice is stored in `~/.pi/wallet/tor.json` and is shared by
the wallet MCP, CLI, sandbox, and live setup after restart. With Tor off, the
public wallet may connect directly; shielded/Railgun operations are disabled
and never fall back to direct networking.

## Human CLI

The same signer has a human door that works with Pi and the MCP server stopped:

```bash
npm run wallet -- status
npm run wallet -- whoami
npm run wallet -- balance
npm run wallet -- send --to 0xAlice... --token USDC --amount 20
npm run wallet -- shell
```

`npm run wallet -- help` lists every command, its arguments and exit codes.
In Pi, choose **Wallet help** from `/wallets`.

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
MetaMask Delegation Framework permissions. From a terminal:
`pi-wallet agent list`.

## Shielded environment

| Variable | Default | Meaning |
|---|---|---|
| `WALLET_SIGNER_ENABLED` | unset | expose the shielded tools |
| `WALLET_SIGNER_DIR` | `<WALLET_DIR>/signer` (`~/.pi/wallet/signer`) | keystore, SQLite, artifacts |
| `WALLET_SIGNER_PASSPHRASE_FILE` | unset | headless tests only: 0600 passphrase for auto-unlock (`make demo` never sets it) |
| `WALLET_SIGNER_CHAIN_ID` | `11155111` | pinned chain |
| `WALLET_SIGNER_RPC_URLS` | built-in Sepolia RPC | chain RPC (through Tor unless break-glass) |
| `WALLET_SIGNER_BROADCAST` | `public_wallet` | `public_wallet` (self-sign) or `waku` (broadcaster; **disabled by default**) |
| `WALLET_SIGNER_POI` | `real` | `real` (public POI nodes) or `off` |
| `WALLET_SIGNER_POI_NODES` | `https://ppoi.fdi.network` | POI node(s) for `real`; a fake node that approves everything is refused |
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
| `WALLET_SHIELDED_BACKEND` | real | `railgun` (both demos) or `mock` (tests, no chain) |
| `WALLET_APPROVAL_MODE` | `auto` | `auto` (Pi bridge, then tty) or `tty` |
| `WALLET_SIGNER_DEMO` | unset | `1` allows the headless passphrase file (tests only) |
| `WALLET_SIGNER_WAKU_FEE_SIGNER` | unset | trusted broadcaster fee signer(s), comma-separated 0zk addresses; required by `WALLET_SIGNER_BROADCAST=waku` |

## Railgun: what is real, what is off by default

Real, on the default path (self-signed, real POI, live Sepolia):

- Engine, wallet create/import, merkletree scan, Groth16 proofs (snarkjs).
- Shield, private transfer and unshield for ERC-20s and **native ETH**
  (shield wraps through RelayAdapt; unshield pays out native ETH). ETH and
  WETH share one shielded pool and one policy bucket.
- The built transaction is **decoded from its calldata** before signing
  (`src/shielded/wallet/effect.ts`): Railgun target, token, amount, unshield
  recipient, chain id and `value` must match what you approved. Fields Railgun
  encrypts on-chain (private-transfer recipient/amount, shield npk) cannot be
  decoded and stay bound to the SDK input.
- Simulation before every send. A shield that needs an exact approval first
  has only that approval simulated (the shield needs it mined).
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
Real POI (public POI nodes) is on by default; `WALLET_SIGNER_POI=off` turns it
off (notes that need POI then stay unspendable).

## Honest limits

- The signer runs in-process inside the MCP server for the hackathon. The
  propose/approve boundary is logical, not procedural; split it into its own
  process before holding real funds.
- No password is stored, but the same OS user can read the encrypted files
  and, while you type it, the password passes from Pi to the wallet process
  over the token-protected local bridge; run the MCP server as a separate
  user/container for a stronger boundary.
- The Railgun SDK takes the encryption key as a JS hex string, which cannot be
  wiped from memory.
- Tor routing is process-wide (`installTorProcessRouting`): ethers JSON-RPC,
  global `fetch`, and the default `http`/`https` agents (the Railgun SDK's
  axios and `@whatwg-node/fetch` clients for POI nodes, artifact downloads and
  quick-sync). Not covered: the Waku broadcaster (libp2p TCP to Waku peers;
  off by default), and Pi's own LLM traffic.
- Tor hides your IP from the RPC, APIs and POI nodes. Public 0x trades and
  sends remain public on-chain and in the mempool.
- The real backend checks for code at the Railgun proxy and refuses a chain
  without a Railgun deployment.
- The Waku broadcaster path has not been run against the live Waku network
  yet; it is off by default for that reason.
- Node 22 prints `ExperimentalWarning: SQLite is an experimental feature` at
  startup because the signer uses `node:sqlite`; this is expected.

## Tests

```bash
npm run test:wallet        # offline: mock backend, calldata decoder, MCP flows on a fake Sepolia chain
npm run test:sepolia       # live Sepolia: pinned contracts, prices, quotes; spends with SEPOLIA_TEST_KEY_FILE
```

## Sepolia (11155111)

`make demo` runs everything on the real test network. State lives outside the
repo in one directory, `~/.pi/wallet/` (env, signed policy, networks, contacts,
recovery phrase, `deployments.json`, `x402-<endpoint>.json`, and `signer/` for the
Railgun data). Older `~/.pi/wallet-sepolia/`, `~/.pi/wallet-signer-sepolia/`
and `~/.pi/wallet-signer/` directories are moved into it on the next run
(nothing deleted; anything that clashes goes to `~/.pi/wallet/legacy/<time>/`). The shielded signer stays
testnet only. The public wallet also supports other testnet and mainnet RPCs
through `/networks`, subject to the signed wallet policy.

**1. RPC.** A Sepolia RPC is built in (`DEFAULT_SEPOLIA_RPC_URL` in
`src/chains.ts`). Use your own with `make demo RPC=<url>`, or in Pi with
`/networks` → "Add or edit" → Sepolia; the next `make demo` keeps it.

**2. Start.**

```bash
make demo                     # Tor by default; saved /tor off gives public-only direct mode
make demo WALLET_PHRASE=<file> # first run only: import your recovery phrase (0600 file), no prompt
```

On a terminal, setup asks about the wallet first. On the first run: create a new
wallet (0x + 0zk from one new recovery phrase) or import your own phrase (hidden
input). Recovery phrases and private keys are stored only in password-encrypted
keystores; export a generated phrase through `/wallets` and keep an offline
backup. Later runs: continue (Enter), switch the signing account, create another
account from the phrase, or import a different wallet (the old encrypted
keystore and `signer/` are kept as `*.replaced-<time>` backups). Then it starts the x402
sellers, signs the policy, writes Pi's MCP entry and opens Pi. Fund the
0x: Sepolia ETH (Google Cloud Web3 faucet), USDC (faucet.circle.com, Ethereum
Sepolia). For Tor: `sudo apt install tor && sudo systemctl start tor` (macOS:
`brew install tor && brew services start tor`).

**3. Optional: deploy the demo contracts directly.**

```bash
forge build --root wallet/contracts                 # once: compiles MockVault
set -a; . ~/.pi/wallet/env.sh; set +a               # the demo's RPC, wallet and Tor settings
bash wallet/scripts/with-node22.sh npx tsx wallet/scripts/live/deploy.ts              # MockVault + 7702 Delegation Framework (y/N first)
bash wallet/scripts/with-node22.sh npx tsx wallet/scripts/live/deploy.ts --seed-vault # also deposit 5 USDC + 1 USDC yield
```

With the env sourced (`WALLET_TOR=1`) the deploy goes through Tor like the
rest of the demo, and fails closed without it.

Deploys cost well under 0.01 Sepolia ETH at normal testnet gas; the script
prints the upper-bound cost and your balance before asking. They resume after
an interruption and a second run deploys nothing; the next `make demo` signs
them into the policy. The x402 merchant account (the next HD account of your
phrase, never selected) pays settlement gas: fund it with
`pi-wallet send --to <merchant 0x> --token ETH --amount 0.002`.

| Feature | Sepolia |
|---|---|
| Public ETH/USDC sends, approvals, signed policy, audit, Tor | yes |
| Swaps: Uniswap V2 + V3 (official Sepolia deployments), Chainlink ETH/USD prices | yes; testnet pools are not priced like the feed, so the price-impact/TWAP guards may refuse trades |
| Shield | yes |
| Private send / unshield | yes with Railgun wallet SDK 11.x (10.4.0 shipped outdated circuit keys: `Invalid Snark Proof`) |
| Vault (ERC-4626), 7702 delegation | after running `wallet/scripts/live/deploy.ts` |
| x402 paid APIs (weather, blogs) | while the sellers `make demo` started run (local machine only) |
| Waku broadcaster (unlinkable private sends) | off: untested live, needs `WALLET_SIGNER_WAKU_FEE_SIGNER` |

The policy is generated by `wallet/scripts/live/live.py` with small caps and
approval on every payment. A policy you edit and re-sign yourself is kept;
`make demo REFRESH_POLICY=1` replaces it (a backup is kept).

**Later: x402 in the cloud.** The sellers bind to 127.0.0.1. Hosting them for
other people's agents needs a host setting in `apis/src/server.mjs`,
a container, the facilitator key as a deployment secret, and
`WALLET_X402_DEMO_URL` pointing at the public URL.
