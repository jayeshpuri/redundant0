# wallet

One local MCP server for both wallets:

- `src/mcp/` — the public EVM wallet, policy/ledger/audit, MCP tools, and the
  Pi's own modal Deny/Allow prompt. The model only proposes drafts.
- `src/vault/` — the encrypted vault every key lives in, the password prompt,
  the failed-password lockout, the approved-payload digest, and the release
  capability profile. CLI and MCP share it; neither stores secrets itself.
- `src/shielded/` — the Railgun signer: keystore, MAC-signed policy,
  approval-hash binding, prove/populate/broadcast, and the Tor transport check.
- `scripts/` — Sepolia setup (`live/`), x402 sellers, deploys, and Tor.
- `test/` — offline MCP, shielded, CLI and setup tests (fake Sepolia chain),
  and the live Sepolia suite (`test/sepolia/`).

There is no wallet web UI and no separate signer HTTP process. The MCP server
holds the shielded signer in-process; the model can propose and poll, and the
human confirms through Pi's modal Deny/Allow prompt (TTY fallback). The bridge
writes `~/.pi/wallet/approval.json` (0600, outside the sandbox-readable project);
the model never sees its token. Keys, the wallet password, the approval link,
and the signer state are never returned to the model.

## Layout

```text
wallet/
  src/mcp/          public wallet + MCP tools + Pi approval bridge
  src/vault/        encrypted vault, password prompt, lockout, signing digest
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
make demo        # live Sepolia through Tor: wallet + real Railgun ZK + x402 sellers + Pi
make demo-stop   # stop the x402 sellers
```

Advanced flows are direct scripts, not Make targets:

```bash
npm run wallet:mcp                  # merged MCP server (stdio)
npm run test:wallet                 # both suites
npm run typecheck:wallet
npm run test:sepolia                # live Sepolia checks (SEPOLIA_TEST_KEY_FILE adds spends)
bash wallet/scripts/tor.sh up       # public Tor network, SOCKS on 9050
make demo-stop
```

## Wallet password and recovery phrase

The wallet uses two different secrets. Do not mix them up:

- **Wallet password**: a local secret you choose. It encrypts the vault on
  this device, and the wallet asks for it every time something is signed. It
  is never written to disk, put in an environment variable, passed as an
  argument, sent over MCP, logged, or shown to the model. It is not a backup:
  you cannot restore a wallet on another device with it.
- **Recovery phrase**: the 12-24 words shown once when the wallet is created.
  It restores your accounts anywhere. The wallet never asks for it to approve a
  payment.

An account imported from a **private key** is not derived from the recovery
phrase. Back that key up separately, or the account cannot be restored.

All key material lives in one encrypted vault, modelled on MetaMask's
KeyringController:

| File in `<WALLET_DIR>` (default `~/.pi/wallet`) | Contents |
|---|---|
| `vault.json` | the encrypted keyrings: "HD Key Tree" (recovery phrase) and "Simple Key Pair" (imported keys). scrypt, HKDF subkeys, AES-256-GCM, header authenticated as AAD; 0600 |
| `wallets.json` | public metadata only: addresses, labels, derivation indexes, the selected account |
| `lockout.json` | failed-password counter (no secrets) |
| `secret.sock` | Pi's password-prompt socket while Pi runs (0600) |
| `vault.json.replaced-<time>` | the previous vault after `restore --replace` (see below) |

No raw private key, plaintext key file, stored password or passphrase file is
read, from any location or environment variable.

### Setup, restore and import (terminal)

```bash
npm run wallet -- init                    # new vault: choose a password, back up the phrase shown once (also sets up the shielded 0zk wallet)
npm run wallet -- init --public-only      # public 0x vault only
npm run wallet -- restore                 # recovery phrase -> new vault with a new password (public + shielded)
npm run wallet -- restore --public-only   # or --shielded: one side only
npm run wallet -- import-key              # add one private key to the vault: public account only
npm run wallet -- password                # change the wallet password
npm run wallet -- export-phrase           # show the recovery phrase for an offline backup (type 'show' + password)
npm run wallet -- accounts                # list | create | select <0x> | remove <0x> | rebuild
```

The shielded signer data goes to `~/.pi/wallet/signer/` (`WALLET_SIGNER_DIR`
overrides it).

Every secret is typed with hidden input in a real terminal. Secrets are never
accepted as arguments or from files (`--file` is gone), and commands that need
one refuse to run without a TTY. A private key cannot create a shielded wallet;
that needs a recovery phrase. `pi-wallet import` was replaced by `restore`
(recovery phrase) and `import-key` (private key).

- `accounts list` and `accounts select` work while locked and need no
  password. `create`, `rebuild` and removing an imported key ask for it.
- Removing an imported key deletes it from the vault: irreversible unless you
  kept your own backup. A recovery-phrase account stays derivable.
- `accounts rebuild` rebuilds `wallets.json` from the vault if the public list
  is lost or damaged (labels reset to defaults).
- `password` verifies the current password, then re-encrypts the whole vault in
  one atomic write. Addresses do not change and nothing is broadcast. The
  recovery phrase never changes.

### Setup in Pi (`/wallets`)

With no vault, `/wallets` offers **Create a new wallet**, **Restore from
recovery phrase**, and help. Otherwise it offers: List, Create account, Import
a private key, Select signing account (no password needed), Remove account (an
imported key needs the password and is irreversible), Change the wallet
password, Show balances, and Help. Every password, phrase and key is typed into
a masked component drawn by the Pi extension, never into the chat or an
ordinary input field, and never reaches the model or MCP arguments.

### Signing: approve, then type the password

There is no unlock session. Every signature (payment, contract call, message,
typed data, x402 authorization, delegation, EIP-7702 upgrade) goes:

1. The wallet builds the complete request (policy, recipient, simulation, fee,
   nonce) and shows an approval card. Deny is the default.
2. After **Allow**, it asks for the wallet password in a masked prompt.
3. It decrypts the selected account's key, recomputes the canonical digest of
   the approved payload and compares it. Account, chain, destination, amount,
   calldata and nonce must match exactly; the fee was approved as an upper
   bound and must stay inside it. Policy is re-checked.
4. It signs exactly that payload, wipes the key, and is locked again.

The policy's `autoApproveBelowWei` no longer skips the human: every payment
shows a card and asks for the password, whatever its amount.

**Locked status.** Between signatures the public wallet is always locked.
Addresses, balances, the account list and history stay readable while locked
(`pi-wallet --json accounts` reports `"locked": true`).

### Failure behaviour

Everything fails closed: nothing is signed or broadcast.

- **Wrong or empty password**: refused. Repeated failures are rate-limited
  (Railway Wallet's schedule, kept in `lockout.json` so a restart does not
  reset it): the 3rd wrong attempt waits 1 minute, the 4th 10 minutes, the 5th
  1 hour, the 6th 4 hours, the 7th and later 72 hours. A correct password
  clears the counter. This limits online guessing only; a stolen `vault.json`
  is protected by scrypt and your password's strength.
- **Cancel, timeout, or process restart** while the card or prompt is open:
  the draft is dropped.
- **Changed account, network, recipient, amount, calldata, nonce, or a fee
  above the approved bound**: refused; the user must review a new card.
- **No vault**: wallet tools and commands report **Wallet setup required**. Old plaintext
  locations are never inspected or imported.

### Recovery

- **Forgot the password**: run `pi-wallet restore --replace` (or **Restore from
  recovery phrase** in `/wallets`) with your recovery phrase and choose a new
  password. The same addresses come back. Imported-key accounts do not: import
  them again with `pi-wallet import-key`.
- **Lost the phrase but still know the password**: back it up now with
  `pi-wallet export-phrase`.
- **Lost both**: nobody, including this software, can recover the accounts.

### Replacing a vault

`restore --replace` does not delete the old vault. It moves it aside to
`vault.json.replaced-<time>` (milliseconds since the epoch) in the same
directory, 0600, and writes the new vault atomically. That backup:

- holds every key of the old vault, including imported keys that are not in
  any recovery phrase;
- is still encrypted under the **old** password, so you need that password to
  use it;
- is never deleted automatically.

Delete it yourself once the new vault works and any imported keys are
re-imported, or move it to offline storage if you want it as a backup.

### The Pi password-prompt channel

The MCP server owns the vault but cannot draw on Pi's screen. Inside Pi, the
Pi extension listens on a unix socket, `<WALLET_DIR>/secret.sock` (mode 0600;
`WALLET_SECRET_SOCKET` overrides the path). When the server needs the password
it sends a request quoting a one-time request id. Pi draws its masked prompt
only if that id appeared on an approval card the user has just allowed; ids are
single-use and expire after 120 seconds. The typed password goes back over the
socket, is used for that one signature, and is dropped. Setup secrets (new
password, phrase, key) typed in `/wallets` never cross the socket. Outside Pi,
the same prompt is a masked TTY prompt.

Honest limit: 0600 is a same-user gate only. Another process running as your
OS user can open the socket (Node cannot check peer credentials without a
native dependency). The approved-id rule, not the file mode, is what stops such
a process from making Pi ask for, or harvest, the password. Run the MCP server
as a separate user or container for a stronger boundary.

### Shielded wallet (Railgun)

There is still **one wallet password**. The shielded signer is encrypted
under a random 32-byte secret kept *inside* the encrypted vault (MetaMask's
keyring model; Railway Wallet likewise derives the Railgun database key from
the app password). Your password opens the vault, the vault yields that
secret, and the secret unlocks the signer. `init` and `restore` give the
signer the same recovery phrase, so one phrase restores both halves. Because
the secret is stored rather than derived from the password, `pi-wallet
password` re-encrypts the vault and the shielded data needs no re-keying - and
the old password stops opening shielded funds immediately.

It starts locked. The `privacy_unlock` tool shows an approval card, then asks
for the wallet password, and unlocks the signer for the session; it re-locks
after `WALLET_SIGNER_IDLE_LOCK_MS` of inactivity (default 15 minutes). This is
the one documented deviation from one-shot unlocking: the Railgun engine needs
its key resident to load the wallet and scan balances. Unlocking signs nothing;
every shielded send still needs its own approval card **and** a fresh wallet
password, even while the signer is unlocked. In the terminal,
`pi-wallet shell` keeps it unlocked until `exit` or the idle lock.

Shielded operations require Tor in every release process (the MCP server and
the CLI). `WALLET_SIGNER_TOR_BREAKGLASS` is refused there; it only works under
the test capability profile used by the test suite and demo fixtures.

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

Wallet setup commands (`init`, `restore`, `import-key`, `password`,
`export-phrase`, `accounts`) are described in
[Wallet password and recovery phrase](#wallet-password-and-recovery-phrase).

## Agent surface

| Tool | Purpose |
|---|---|
| `wallet_status`, `wallet_networks`, `wallet_token_catalog` | public wallet state |
| `prepare_payment`, `prepare_transfer`, `draft_status` | public transfers |
| `list_contacts`, `resolve_recipient` | saved contacts: list all or resolve one |
| `privacy_status` | shielded wallet enabled/locked/transport |
| `privacy_unlock` | approval card + wallet password; unlocks the shielded signer until idle |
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

## Environment

No variable holds a password, recovery phrase or private key.

| Variable | Default | Meaning |
|---|---|---|
| `WALLET_DIR` | `~/.pi/wallet` | public wallet state, including `vault.json` |
| `WALLET_VAULT_FILE` | `<WALLET_DIR>/vault.json` | the encrypted vault |
| `WALLET_LOCKOUT_FILE` | `<WALLET_DIR>/lockout.json` | failed-password counter |
| `WALLET_SECRET_SOCKET` | `<WALLET_DIR>/secret.sock` | Pi's password-prompt socket |
| `WALLET_SIGNER_ENABLED` | unset | expose the shielded tools |
| `WALLET_SIGNER_DIR` | `<WALLET_DIR>/signer` (`~/.pi/wallet/signer`) | keystore, SQLite, artifacts |
| `WALLET_SIGNER_IDLE_LOCK_MS` | `900000` | re-lock the shielded signer after this much idle time |
| `WALLET_SIGNER_CHAIN_ID` | `11155111` | pinned chain |
| `WALLET_SIGNER_RPC_URLS` | built-in Sepolia RPC | chain RPC (through Tor unless break-glass) |
| `WALLET_SIGNER_BROADCAST` | `public_wallet` | `public_wallet` (self-sign) or `waku` (broadcaster; **disabled by default**) |
| `WALLET_SIGNER_POI` | `real` | `real` (public POI nodes) or `off` |
| `WALLET_SIGNER_POI_NODES` | `https://ppoi.fdi.network` | POI node(s) for `real`; a fake node that approves everything is refused |
| `WALLET_SIGNER_CONFIRMATIONS` | `1` | receipts to wait for before `confirmed` |
| `WALLET_SIGNER_RECEIPT_TIMEOUT_MS` | `120000` | after this a draft stays `submitted`; polling re-checks |
| `WALLET_SIGNER_TOR_MODE` | `system` | `system`, `external`, or `docker` (legacy) |
| `WALLET_SIGNER_TOR_SOCKS` | `127.0.0.1:9050` | SOCKS5 endpoint |
| `WALLET_SIGNER_TOR_BREAKGLASS` | unset | direct RPC for test fixtures only; refused by every release process (MCP server, CLI) |
| `WALLET_TOR` | auto | `1`: route **all** wallet traffic through Tor from startup (public RPC, Uniswap quotes/swaps, x402 paid APIs, Railgun POI/artifacts/quick-sync). Auto-on when the Railgun signer is enabled without break-glass. Loopback stays direct; no direct fallback when Tor is down. `wallet_status.transport` shows it |
| `WALLET_TOR_SOCKS` | `WALLET_SIGNER_TOR_SOCKS` | SOCKS5 endpoint for `WALLET_TOR` |
| `TOR_BOOTSTRAP_TIMEOUT` | `300` | seconds `tor.sh up` waits for a confirmed Tor exit |
| `TOR_BRIDGES_FILE` | unset | bridge lines for networks that block Tor; `tor.sh` then runs its own tor on `127.0.0.1:9150` |
| `WALLET_SHIELDED_BACKEND` | real | `railgun` (`make demo`) or `mock` (tests, no chain) |
| `WALLET_APPROVAL_MODE` | `auto` | `auto` (Pi bridge, then tty) or `tty` |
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
- Release is intrinsic to the entry point, not an environment toggle: the MCP
  server and CLI import `src/vault/boot-release.ts` first. Only the test
  harness (`test-env.mjs`) and demo fixtures declare the `test` profile, and a
  process can be tightened to release but never loosened.
- The same OS user can copy the encrypted `vault.json` (protected by scrypt and
  your password) and open the 0600 password socket (see the prompt channel
  above); run the MCP server as a separate user/container for a stronger
  boundary.
- The shielded signer stays unlocked between `privacy_unlock` and the idle lock
  (see above); the public wallet never does.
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
repo in one directory, `~/.pi/wallet/` (encrypted `vault.json`,
`DEMO-PASSWORD.txt`, env, signed policy, networks, contacts, recovery phrase,
`deployments.json`, `x402-<endpoint>.json`, and `signer/` for the Railgun
data). Older `~/.pi/wallet-sepolia/`, `~/.pi/wallet-signer-sepolia/` and
`~/.pi/wallet-signer/` directories are moved into it on the next run (nothing
deleted; anything that clashes goes to `~/.pi/wallet/legacy/<time>/`). The
shielded signer stays
testnet only. The public wallet also supports other testnet and mainnet RPCs
through `/networks`, subject to the signed wallet policy.

**1. RPC.** A Sepolia RPC is built in (`DEFAULT_SEPOLIA_RPC_URL` in
`src/chains.ts`). Use your own with `make demo RPC=<url>`, or in Pi with
`/networks` → "Add or edit" → Sepolia; the next `make demo` keeps it.

**2. Start.**

```bash
make demo                     # signer + wallet traffic through Tor (fails closed without it)
make demo WALLET_PHRASE=<file> # first run only: build the vault from your recovery phrase (0600 file), no prompt
```

On a terminal, setup asks about the wallet first. On the first run: create a new
wallet (0x + 0zk from one new recovery phrase, written to
`~/.pi/wallet/RECOVERY-PHRASE.txt`) or import your own phrase (hidden input).
Later runs: continue (Enter), switch the signing account, create another account
from the phrase, or import a different wallet (the old vault, `signer/` and
recovery file are kept as `*.replaced-<time>` backups). Then it starts the x402
sellers, signs the policy, writes Pi's MCP entry and opens Pi.

**Demo password.** The first run generates a wallet password and writes it to
`~/.pi/wallet/DEMO-PASSWORD.txt` (0600, marked DEMO / TEST ONLY); the setup
prints where it is. Type it whenever the wallet asks for its password
(approvals, `privacy_unlock`, the x402 seller start, `deploy.ts`, `pi-wallet`).
It is passed only to the fixture that builds the vault (`scripts/live/wallet.ts`,
test profile) and never appears in `env.sh`, the wallet server's environment,
or `.pi/mcp.json`. It is the password, not the recovery phrase. Test funds only.

Shielded actions in the MCP server need Tor; `make demo` routes all wallet
traffic through it, so they work in the default demo. Fund the
0x: Sepolia ETH (Google Cloud Web3 faucet), USDC (faucet.circle.com, Ethereum
Sepolia). For Tor: `sudo apt install tor && sudo systemctl start tor` (macOS:
`brew install tor && brew services start tor`).

**3. Optional: deploy the demo contracts directly.**

```bash
set -a; source ~/.pi/wallet/env.sh; set +a
npx tsx wallet/scripts/live/deploy.ts        # MockVault + 7702 Delegation Framework (y/N first)
npx tsx wallet/scripts/live/deploy.ts --seed-vault # also deposit 5 USDC + 1 USDC yield
```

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
| Shield | yes, through Tor (`make demo`) |
| Private send / unshield | yes through Tor (`make demo`), with Railgun wallet SDK 11.x (10.4.0 shipped outdated circuit keys: `Invalid Snark Proof`) |
| Vault (ERC-4626), 7702 delegation | after running `wallet/scripts/live/deploy.ts` |
| x402 paid APIs (weather, blogs) | while the sellers `make demo` started run (local machine only) |
| Waku broadcaster (unlinkable private sends) | off: untested live, needs `WALLET_SIGNER_WAKU_FEE_SIGNER` |

The policy is generated by `wallet/scripts/live/live.py` with small caps; every
payment shows an approval card and asks for the wallet password. A policy you edit and re-sign yourself is kept;
`make demo REFRESH_POLICY=1` replaces it (a backup is kept).

**Later: x402 in the cloud.** The sellers bind to 127.0.0.1. Hosting them for
other people's agents needs a host setting in `apis/src/server.mjs`,
a container, the facilitator key as a deployment secret, and
`WALLET_X402_DEMO_URL` pointing at the public URL.
