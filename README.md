# re0

One Pi plugin: an agent guardrail, a filesystem/network sandbox, contact book,
audit blocks, and a local EVM wallet whose transactions a human must approve.
The model proposes drafts; it never holds keys or approval tokens.

## Install

Requires Node 22.18+ (`.nvmrc`) and Foundry's `forge` for the contract tests.
Everything runs on live Sepolia; there is no local chain.

```bash
make setup
pi -e "$PWD/index.ts"   # load the plugin for this session
# or: pi install "$PWD" # install it
```

`npm test` checks Node and Foundry first and explains how to fix a missing
tool. If your shell defaults elsewhere, use
`bash wallet/scripts/with-node22.sh npm test`.

## 1. Choose a wallet

In a terminal:

```bash
npm run wallet -- init        # new encrypted vault: public 0x + shielded 0zk from one phrase
npm run wallet -- restore     # restore from a recovery phrase into a new vault
npm run wallet -- import-key  # add a public account from a private key
npm run wallet -- password    # change the wallet password
```

Or use `/wallets` in Pi. Two different secrets are involved:

- the **wallet password** you choose encrypts the vault on this device and is
  asked for, in a masked prompt, every time something is signed;
- the **recovery phrase** (shown once by `init`) restores the wallet anywhere
  and is never asked for to approve a payment.

Secrets are typed only into masked prompts (terminal or Pi's own masked
component), never into the Pi chat, arguments, files or environment variables.
All wallet state lives in one directory, `~/.pi/wallet/`, outside the
sandbox-readable project: keys only in the encrypted `~/.pi/wallet/vault.json`,
shielded signer data in `~/.pi/wallet/signer/`.

For a test wallet on live Sepolia with real Railgun ZK proofs:

```bash
make demo  # asks about the wallet, starts the x402 APIs, then opens Pi through Tor
```

The first run asks whether to create a new wallet or import your recovery
phrase (hidden input). A new phrase is written to
`~/.pi/wallet/RECOVERY-PHRASE.txt`, and a generated demo wallet password to
`~/.pi/wallet/DEMO-PASSWORD.txt` (type it when the wallet asks; test funds
only). Later runs offer to continue (Enter), switch the signing account, add an
account, or import a different wallet. Fund the address from a Sepolia faucet
(ETH) and faucet.circle.com (USDC). Wallet traffic, including shielded actions,
goes through Tor and fails closed without it. The default RPC is built in;
change it with `/networks` in Pi or `make demo RPC=<url>`.

A private key cannot create a shielded wallet; that needs a recovery phrase.
See [`wallet/README.md`](wallet/README.md) for setup details, and run
`npm run wallet -- help` for the full CLI reference.

## 2. Choose a network

The signed policy decides which chains are usable; testnets are the default:

```bash
pi-wallet networks list              # configured chains (* active, ⚠ mainnet)
pi-wallet networks use <chainId>     # switch; mainnets ask for confirmation
```

In Pi, `/networks` is the interactive picker and `/wallets` manages accounts,
balances, and Wallet help. Sepolia is the default network; the public wallet
also supports other testnet and mainnet RPCs, subject to the signed policy.

## 3. First approved action

1. In Pi, call `wallet_status` — address, active chain, balance, signed caps.
2. Resolve a recipient with `resolve_recipient` (name, ENS, or address), or use
   the `/contacts` picker.
3. Ask: `send 0.001 ETH to <contact>`. The agent calls `prepare_payment`; the
   signed policy is evaluated and a modal card shows destination, amount,
   fees, why approval is needed, and an approval code. Esc denies.
   After Allow, type the wallet password in the masked prompt; the wallet signs
   exactly the approved transaction and locks again.
4. Poll `draft_status <id>` until the draft reaches a terminal state.

`/policy` shows the signed policy. `/policy sign` re-signs an edited
`~/.pi/wallet/policy.json` after a human permission prompt — the model cannot
sign policy. Never paste a key, mnemonic, or approval link into chat.

## Components

- `audit/` — `[egress]` and `[optimus]` audit blocks in `/export`, stripped
  from every LLM request.
- `contactbook/` — contacts and the modal permission card.
- `cybertron/` — filesystem/network sandbox; see
  [`cybertron/README.md`](cybertron/README.md).
- `notifications/` — native desktop notifications.
- `optimus/` — Jev-backed agent guardrail; see
  [`optimus/README.md`](optimus/README.md).
- `wallet/` — public EVM MCP server, human CLI, and Railgun signer; see
  [`wallet/README.md`](wallet/README.md).
- `apis/` — local x402 paywalled test APIs (weather, Hacker News); see
  [`apis/README.md`](apis/README.md).
- `index.ts` — the single plugin entry point.

`bumblebee/` is reference source for a future zkAPI integration; it is not
part of this plugin's build or tests.

## Safety and audit

Two audit blocks can appear in the session chat: `[egress]` (one combined
block per prompt: Pi provider traffic, Jev calls, wallet RPC rows, sandbox
requests) and `[optimus]` (one Jev decision table per assistant turn). They
are hidden by default (`EGRESS_CHAT=hidden`), still recorded with
`display: true` in `/export`, and removed from model context by a filter.
`EGRESS_CHAT=collapsed|full` changes the TUI presentation.

Wallet egress is appended to a hash-chained JSONL file by the MCP server and
tailed by the host; `EGRESS_ENABLED=0` disables it. The LLM provider (and Jev,
when enabled) see conversation text and tool results, so keep secrets out of
chat; the Ethereum RPC sees your public address, balances and sends; optional
Tor routing (`WALLET_TOR=1`) hides your IP from those services, and Pi's own
LLM traffic is never routed through it. The local signed policy is not an
on-chain mandate: a compromised host can read the key and re-sign it. The
human approval modal and the sandbox remain the authoritative boundaries.

## Tests

```bash
npm test                   # all suites
npm run typecheck          # root, wallet, cybertron, optimus
npm run test:integration   # whole plugin composed on one fake Pi
npm run test:audit
npm run test:apis
```

Generated documentation and measurement reports are not kept in the repo;
the scripts in `wallet/scripts/` can regenerate them when needed.

## Further reading

- [`.pi/skills/ethereum-access-layer/SKILL.md`](.pi/skills/ethereum-access-layer/SKILL.md)
  — the tool inventory the agent loads; load it with
  `/skill:ethereum-access-layer`.
- [`CHANGELOG.md`](CHANGELOG.md)
