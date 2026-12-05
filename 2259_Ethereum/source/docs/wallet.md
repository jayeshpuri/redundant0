# wallet

One local MCP server for both wallets:

- `packages/wallet/src/mcp/` — the public EVM wallet, policy/ledger/audit, MCP tools, and the
  Pi's own modal Deny/Allow prompt. The model only proposes drafts.
- `packages/wallet/src/shielded/` — the Railgun signer: keystore, MAC-signed policy,
  approval-hash binding, prove/populate/broadcast, and the Tor transport check.
- `packages/wallet/scripts/` — Sepolia setup (`live/`), deploys, and Tor.
- `packages/wallet/tests/` — offline MCP, shielded, CLI and setup tests (fake Sepolia chain),
  and the live Sepolia suite (`packages/wallet/tests/sepolia/`).

There is no wallet web UI and no separate signer HTTP process. The MCP server
holds the shielded signer in-process; the model can propose and poll, and the
human confirms through Pi's Deny/Allow prompt, or through the terminal in
explicit `tty` mode. Pi uses `~/.pi/wallet/approval.json` only for setting up
the wallet status display. The model does not receive its token or wallet keys.

## Layout

```text
packages/wallet/
  src/mcp/          public wallet, MCP tools and private approval connection
  src/shielded/     Railgun signer + Tor transport
  src/cli/          human CLI (lock, runtime, approval, commands, shell)
  scripts/live/     make demo setup, wallet bootstrap, deployment helper
  tests/mcp/         public wallet and MCP tests
  tests/shielded/    policy/approval/tamper/Tor tests
  tests/live/        setup, policy, deploy tests
  tests/sepolia/     live Sepolia checks (npm run test:sepolia)
  examples/         policy/networks/MCP examples
```

## Commands

Run from the repository root:

```bash
make demo        # live Sepolia; Tor on by default, with the saved /tor preference respected
```

Advanced flows are direct scripts, not Make targets:

```bash
npm run wallet:mcp                  # merged MCP server (stdio)
npm run test:wallet                 # both suites
npm run typecheck:wallet
npm run test:sepolia                # live Sepolia checks (SEPOLIA_TEST_KEY_FILE adds spends)
bash packages/wallet/scripts/tor.sh up       # public Tor network, SOCKS on 9050
pi-wallet tor status|on|off         # shared Pi/CLI preference; restart to apply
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
password. Pi starts the wallet process. Approval decisions, policy updates,
and password prompts use that child's stdin/stdout pipes, not HTTP. If the
private connection is unavailable, Pi approvals stop. The separate HTTP
server handles read-only wallet status registration.
`WALLET_PASSWORD_FILE` and `WALLET_SIGNER_PASSPHRASE_FILE`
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

Spend caps use durable charges written before a transaction is broadcast, an
x402 authorization is sent, or a signed delegation is released. An ambiguous
failure may still consume budget: a failed response does not prove no funds
moved. A live delegation counts its worst-case spend across period resets,
through expiry plus the rolling window. Legacy grants without accounting
metadata are treated as unknown exposure in Guard mode for up to the old maximum
grant lifetime (366 days from creation) plus the rolling window.

Every agent outflow (raw transactions, swaps, earn, delegation redeems and
grants) is also checked against the signed per-token caps and charged to the
same spend ledger as `prepare_payment` and x402: native value against
`perTxCapWei`/`dailyCapWei`, listed ERC-20s against `maxPerTx`/`maxDaily`, and
`maxPerTx: "0"` disables a token. These caps are hard limits in Guard and Beast
mode; an outflow of a token the policy does not list is refused in Guard and a
warning in Beast. A delegation grant checks one redemption against `maxPerTx`
and charges its worst case inside 24 hours against `maxDaily` until it expires.

`wallet_send_transaction` reads the whole call tree (Multicall3, ERC-7821 batch
mode and router multicall, three levels deep): batch targets, `transferFrom`
and NFT recipients, swap recipients, ERC-4626 receivers and approval spenders
all go through the allowlists, and the amounts paid in are the outflow. When
the RPC supports `debug_traceCall`, the simulated balance changes are merged in
(per asset, the larger amount wins) and any disagreement is shown on the card.
Calldata whose outflow cannot be bounded (an unknown function, an unsupported
ERC-7821 mode, nesting deeper than three levels) is refused in Guard and a
warning in Beast. Calls to the DelegationManager and calls with calldata to the
wallet's own address are refused in every mode: use the delegation and
smart-account tools. `wallet_sign_typed_data` refuses a payload whose
`primaryType` is not the struct ethers would sign, or whose types have no
single root.

Do not delete or truncate a ledger to recover budget. If a crash leaves a spend
ledger `.lock` directory, stop all wallet processes, back up and verify or restore
the affected ledger, then remove only the stale lock directory before restarting.
An unreadable or malformed ledger blocks the actions that depend on it in both
Guard and Beast modes.

## Shielded environment

| Variable | Default | Meaning |
|---|---|---|
| `WALLET_SIGNER_ENABLED` | unset | expose the shielded tools |
| `WALLET_SIGNER_DIR` | `<WALLET_DIR>/signer` (`~/.pi/wallet/signer`) | keystore, SQLite, artifacts |
| `WALLET_SIGNER_PASSPHRASE_FILE` | unset | headless tests only: 0600 passphrase for auto-unlock (`make demo` never sets it) |
| `WALLET_SIGNER_CHAIN_ID` | `11155111` | pinned chain |
| `WALLET_SIGNER_RPC_URLS` | built-in Sepolia RPC | chain RPC (through Tor unless break-glass) |
| `WALLET_SIGNER_BROADCAST` | `public_wallet` (`make demo`: `waku`) | `public_wallet` (self-sign; links your 0x) or `waku` (a Railgun broadcaster signs; no fallback to self-signing) |
| `WALLET_SIGNER_WAKU_DIRECT` | unset (`make demo` with Tor: `1`) | `1` allows Waku while Tor routes RPC: Waku is raw libp2p, so peers see your IP address (not your 0x). Without it Waku under Tor is refused |
| `WALLET_SIGNER_POI` | `real` | `real` (public POI nodes) or `off` |
| `WALLET_SIGNER_POI_NODES` | `https://ppoi.fdi.network` | POI node(s) for `real`; a fake node that approves everything is refused |
| `WALLET_SIGNER_CONFIRMATIONS` | `1` | receipts to wait for before `confirmed` |
| `WALLET_SIGNER_RECEIPT_TIMEOUT_MS` | `120000` | after this a draft stays `submitted`; polling re-checks |
| `WALLET_SIGNER_TOR_MODE` | `system` | `system`, `external`, or `docker` (legacy) |
| `WALLET_SIGNER_TOR_SOCKS` | `127.0.0.1:9050` | SOCKS5 endpoint |
| `WALLET_SIGNER_TOR_BREAKGLASS` | unset | developer-only direct RPC; refused in release or with explicit `WALLET_TOR=1`. A conflict leaves the process-wide route intact. |
| `WALLET_TOR` | auto | `1`: route **all** wallet traffic through Tor from startup (public RPC, Uniswap quotes/swaps, x402 paid APIs, Railgun POI/artifacts/quick-sync). Auto-on when the Railgun signer is enabled without break-glass. Loopback stays direct; no direct fallback when Tor is down. `wallet_status.transport` shows it |
| `WALLET_TOR_SOCKS` | `WALLET_SIGNER_TOR_SOCKS` | SOCKS5 endpoint for `WALLET_TOR` |
| `TOR_BOOTSTRAP_TIMEOUT` | `300` | seconds `tor.sh up` waits for a confirmed Tor exit |
| `TOR_BRIDGES_FILE` | unset | bridge lines for networks that block Tor; `tor.sh` then runs its own tor on `127.0.0.1:9150` |
| `WALLET_SIGNER_RELEASE` | unset | `1` refuses the break-glass |
| `WALLET_SHIELDED_BACKEND` | real | `railgun` (both demos) or `mock` (tests, no chain) |
| `WALLET_APPROVAL_MODE` | `auto` | `auto` (private Pi connection required) or explicit standalone `tty` |
| `WALLET_SIGNER_DEMO` | unset | `1` allows the headless passphrase file (tests only) |
| `WALLET_SIGNER_WAKU_FEE_SIGNER` | unset | optional trusted broadcaster fee signer(s), comma-separated 0zk addresses (none is published for Sepolia); the approved fee cap bounds the fee either way |

## Railgun: what is real, what is off by default

Real, on the default path (self-signed, real POI, live Sepolia):

- Engine, wallet create/import, merkletree scan, Groth16 proofs (snarkjs).
- Shield, private transfer and unshield for ERC-20s and **native ETH**
  (shield wraps through RelayAdapt; unshield pays out native ETH). ETH and
  WETH share one shielded pool and one policy bucket.
- The built transaction is **decoded from its calldata** before signing
  (`packages/wallet/src/shielded/wallet/effect.ts`): Railgun target, token, amount, unshield
  recipient, chain id and `value` must match what you approved. Fields Railgun
  encrypts on-chain (private-transfer recipient/amount, shield npk) cannot be
  decoded and stay bound to the SDK input.
- Simulation before every send. A shield that needs an exact approval first
  has only that approval simulated (the shield needs it mined).
- Receipts: `submitted` → `confirmed`, or `failed` with `reverted_onchain`
  (the daily-cap reservation is released). Proof progress is reported.
- After a confirmed send, spent POIs are generated (`generatePOIsForWallet`).
- `pi-wallet poi`, `pi-wallet rescan`, `pi-wallet artifacts fetch`.

On in `make demo` (the library default stays `public_wallet`):

- **Broadcaster (`WALLET_SIGNER_BROADCAST=waku`).** Private transfers,
  unshields and private swaps go to a Railgun broadcaster found over Waku,
  which signs and pays gas, so your 0x is not on the transaction. The fee is
  paid in the sent token from your shielded balance (native-ETH unshields pay
  it in WETH through RelayAdapt), so shield some WETH or USDC first. The
  wallet quotes a fee, re-quotes right before proving, and refuses a fee above
  the approved cap (`fee_above_cap`). If no broadcaster takes the token the
  draft fails with `no_broadcaster` and nothing is sent: it **never falls back
  to self-signing**. Shield always comes from your public 0x. Waku peers see
  your IP address (not your 0x): Waku is raw libp2p and cannot go through Tor,
  so `make demo` sets `WALLET_SIGNER_WAKU_DIRECT=1` next to Tor and says so in
  the approval, the disclosure and `privacy_status.wakuPeers`.
  `make demo BROADCAST=public_wallet` self-signs instead: your 0x pays gas and
  is linked to the send (`privacy_status.linkability`; every self-signed
  private send asks for approval).
- The Waku client is `@railgun-community/waku-broadcaster-client-node` 10.0.1
  (optional dependency). It imports `ethers` without declaring it and needs
  6.14+, while the repo pins 6.13.1 (6.14+ reuses nonces). `ethers-waku`
  (`npm:ethers@6.16.0`) is installed beside it, and
  `packages/wallet/src/shielded/wallet/waku-ethers-hook.mjs` points only the Waku package's
  `ethers` import at it. `npm run test:sepolia` checks live discovery (at
  least one Sepolia broadcaster quoting WETH) and, with
  `SEPOLIA_TEST_KEY_FILE`, a private transfer whose sender is the broadcaster.
Real POI (public POI nodes) is on by default; `WALLET_SIGNER_POI=off` turns it
off (notes that need POI then stay unspendable).

## Honest limits

- The signer runs in-process inside the MCP server for the hackathon. The
  propose/approve boundary is logical, not procedural; split it into its own
  process before holding real funds.
- No password is stored. Pi and the wallet process hold the typed password
  in memory while using it. The private pipes prevent another process from
  asking Pi for a password by calling a port, but do not protect against
  software that can inspect or control either process.
- The Railgun SDK takes the encryption key as a JS hex string, which cannot be
  wiped from memory.
- Tor routing is process-wide (`installTorProcessRouting`): ethers JSON-RPC,
  global `fetch`, and the default `http`/`https` agents (the Railgun SDK's
  axios and `@whatwg-node/fetch` clients for POI nodes, artifact downloads and
  quick-sync). Not covered: the Waku broadcaster (libp2p TCP to Waku peers,
  allowed next to Tor only with `WALLET_SIGNER_WAKU_DIRECT=1`; peers see your
  IP address, not your 0x), and Pi's own LLM traffic.
- Tor hides your IP from the RPC, APIs and POI nodes. Public 0x trades and
  sends remain public on-chain and in the mempool.
- The real backend checks for code at the Railgun proxy and refuses a chain
  without a Railgun deployment.
- Node 22 prints `ExperimentalWarning: SQLite is an experimental feature` at
  startup because the signer uses `node:sqlite`; this is expected.

## Tests

```bash
npm run test:wallet        # offline: mock backend, fake Sepolia RPC, disposable Anvil router and delegation contracts
npm run test:sepolia       # live Sepolia: pinned contracts, prices, quotes; spends with SEPOLIA_TEST_KEY_FILE
```

## What’s in `~/.pi/wallet/`

These files live outside the repo. Some only appear after you use the feature
that creates them.

| File or folder | What it’s for |
|---|---|
| `approval.json` | While Pi is running, holds the local address and token the balance display registers through: the Pi-managed wallet answers over its private stdio connection on every platform, and a standalone `pi-wallet mcp` self-registers on Linux (attested via `/proc`). It does not handle approvals or passwords. |
| `audit.jsonl` | Records wallet actions and their results, such as approvals, denials, and transaction hashes. |
| `automations.json` | Stores scheduled actions, their settings, and their run state. |
| `automations.key` | Secret key used to check that saved permissions for scheduled payments haven’t been changed. |
| `automations.lease` | Records which Pi process owns the scheduler so two sessions don’t run the same action. |
| `contacts.json` | Saved contact names, addresses, and notes. |
| `egress.jsonl` | Records where the wallet made network requests and whether they succeeded. |
| `env.sh` | Shell settings written by `make demo`, including network URLs and file locations. An RPC URL can contain an API key. |
| `keystore.json` | The public wallet’s recovery phrase and any imported keys, encrypted with your wallet password. |
| `ledger.jsonl` | Tracks wallet spending so daily and session limits still apply after a restart. |
| `networks.json` | The saved networks, their RPC URLs, and which network is active. |
| `policy.json` | Your wallet’s signed rules, including spending limits and allowed networks, tokens, and destinations. |
| `policy.key` | Secret key the wallet uses to sign and check `policy.json`. |
| `policy.generated.sha256` | Remembers the last policy generated by `make demo` so setup can tell it apart from one you edited. |
| `signer/` | Railgun’s encrypted signer data, local database, and proof files. |
| `tor/` | Files used when the demo starts its own Tor process instead of using system Tor. |
| `tor.json` | Your saved choice to use Tor or turn it off. |
| `wallets.json` | Public account addresses and labels, plus which account is selected. |
| `zkapi/` | Separate zkAPI client and, if set up, operator files. May contain credentials and keys. |
| `deployments.json` | Created by the optional contract deploy script; records the deployed contract addresses. |

Do not commit or share this folder. Your wallet password is not saved in it.

## Sepolia (11155111)

`make demo` runs everything on the real test network. State lives outside the
repo in `~/.pi/wallet/`. Older `~/.pi/wallet-sepolia/`, `~/.pi/wallet-signer-sepolia/`
and `~/.pi/wallet-signer/` directories are moved into it on the next run
(nothing deleted; anything that clashes goes to `~/.pi/wallet/legacy/<time>/`). The shielded signer stays
testnet only. The public wallet also supports other testnet and mainnet RPCs
through `/networks`, subject to the signed wallet policy.

**1. RPC.** A Sepolia RPC is built in (`DEFAULT_SEPOLIA_RPC_URL` in
`packages/wallet/src/chains.ts`). Use your own with `make demo RPC=<url>`, or in Pi with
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
keystore and `signer/` are kept as `*.replaced-<time>` backups). Then it signs
the policy, writes the demo settings and opens Pi. Fund the
0x: Sepolia ETH (Google Cloud Web3 faucet), USDC (faucet.circle.com, Ethereum
Sepolia). For Tor: `sudo apt install tor && sudo systemctl start tor` (macOS:
`brew install tor && brew services start tor`).

**3. Optional: deploy the demo contracts directly.**

```bash
forge build --root packages/wallet/contracts                 # once: compiles MockVault
set -a; . ~/.pi/wallet/env.sh; set +a               # the demo's RPC, wallet and Tor settings
bash packages/wallet/scripts/with-node22.sh npx tsx packages/wallet/scripts/live/deploy.ts              # MockVault + 7702 Delegation Framework (y/N first)
bash packages/wallet/scripts/with-node22.sh npx tsx packages/wallet/scripts/live/deploy.ts --seed-vault # also deposit 5 USDC + 1 USDC yield
```

With the env sourced (`WALLET_TOR=1`) the deploy goes through Tor like the
rest of the demo, and fails closed without it.

Deploys cost well under 0.01 Sepolia ETH at normal testnet gas; the script
prints the upper-bound cost and your balance before asking. They resume after
an interruption and a second run deploys nothing; the next `make demo` signs
them into the policy.

| Feature | Sepolia |
|---|---|
| Public ETH/USDC sends, approvals, signed policy, audit, Tor | yes |
| Swaps: Uniswap V2 + V3 (official Sepolia deployments), Chainlink ETH/USD prices | yes; testnet pools are not priced like the feed, so the price-impact/TWAP guards may refuse trades |
| Shield | yes |
| Private send / unshield | yes with Railgun wallet SDK 11.x (10.4.0 shipped outdated circuit keys: `Invalid Snark Proof`) |
| Vault (ERC-4626), 7702 delegation | after running `packages/wallet/scripts/live/deploy.ts` |
| Waku broadcaster (unlinkable private sends) | on in `make demo` (`BROADCAST=public_wallet` to self-sign); Sepolia has a handful of broadcasters, most taking WETH |

The policy is generated by `packages/wallet/scripts/live/live.py` with small caps and
approval on every payment. A policy you edit and re-sign yourself is kept;
`make demo REFRESH_POLICY=1` replaces it (a backup is kept).
