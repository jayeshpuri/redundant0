# safesign

One Pi plugin: an agent guardrail, a filesystem/network sandbox, contact book,
audit blocks, durable automations, and a local EVM wallet whose transactions a
human must approve. The model proposes drafts; it never holds keys or approval
tokens.

![Architecture: the user, the Pi host with Decision Hook, the sandbox and the wallet, local storage and every outside service](docs/architecture.svg)

The design, trust map and test results start at [`docs/README.md`](docs/README.md).

## Repository layout

```text
safesign/
  index.ts              Pi plugin entry point; composes packages/
  package.json          dependencies and root npm scripts
  Makefile              setup, demo and operator commands
  packages/             first-party extensions, services and tooling
    audit/              egress and Decision Hook audit blocks
    automations/        schedules and deferred-payment authorizations
    contactbook/        contacts and permission UI
    sandbox/            filesystem and network sandbox
    notifications/      native desktop notifications
    decision-hook/      agent guardrail (any decision model)
    wallet/             EVM MCP server, CLI, Railgun signer and contracts
    zkapi/              private paid AI extension and operator tooling
  tests/                plugin integration and E2E security showcase
  docs/                 all docs: overview, components, who-sees-what, failure analysis, testing, one guide per package
  zkapi/            upstream zkAPI (git submodule, ethereum/zkapi @ 6fb229af); never modified
```

Package code and its regression tests stay together under `packages/`. The
root `tests/` directory contains cross-package integration tests and the E2E
showcase harness. `package.json` and `Makefile` remain the single entry points
for installing, testing and running the project.

## Install

Requires Node 22.18+ (`.nvmrc`) and Foundry's `forge` for the contract tests.
The demo runs on live Sepolia; it has no local chain. The tests do not touch
Sepolia: `npm test` uses an in-process fake chain plus Anvil for the
smart-account tests, and the E2E suite (`tests/`) runs on a local Anvil chain.

On a new machine, one script installs everything (system packages, Node via
nvm, Pi, Tor, bubblewrap/socat for the sandbox, npm dependencies) and checks
that Tor and the sandbox work. Then run `make demo`:

```bash
bash setup.sh            # --yes, --no-tor, --with-foundry, --dir <path>; see --help
```

```bash
make setup
pi -e "$PWD/index.ts"   # load the plugin for this session
# or: pi install "$PWD" # install it
```

`npm test` checks Node and Foundry first and explains how to fix a missing
tool. If your shell defaults elsewhere, use
`bash packages/wallet/scripts/with-node22.sh npm test`.

## 1. Choose a wallet

In a terminal:

```bash
npm run wallet -- init        # new public 0x + shielded 0zk from one phrase
npm run wallet -- import      # restore from a recovery phrase
npm run wallet -- import-key  # public account only, from a private key
```

Type phrases and keys into the terminal, never into the Pi chat. All wallet
state lives in one directory, `~/.pi/wallet/` (shielded signer data in
`~/.pi/wallet/signer/`), outside the sandbox-readable project.

For a test wallet on live Sepolia with real Railgun ZK proofs:

```bash
make demo  # asks about the wallet, opens Pi (Tor on by default; respects /tor)
```

The first run asks whether to create a new wallet or import your recovery
phrase (hidden input). Recovery phrases and private keys are stored only in
password-encrypted keystores; export a generated phrase through `/wallets` and
keep an offline backup. Later runs offer to continue (Enter), switch the signing
account, add an account, or import a different wallet. Fund the address from
a Sepolia faucet (ETH) and faucet.circle.com (USDC). The default RPC is built in;
change it with `/networks` in Pi or `make demo RPC=<url>`.
If the RPC is unreachable during startup, `make demo` warns and still opens Pi.
Startup balances are unknown and Railgun is disabled for that launch. Fix the
RPC and rerun `make demo` to restore Railgun. An endpoint that reports a
different chain is still rejected.

A private key cannot create a shielded wallet; that needs a recovery phrase.
See [`docs/wallet.md`](docs/wallet.md) for setup details, and run
`npm run wallet -- help` for the full CLI reference.

## 2. Choose a network

The signed policy decides which chains are usable; testnets are the default:

```bash
pi-wallet networks list              # configured chains (* active, ⚠ mainnet)
pi-wallet networks use <chainId>     # switch; mainnets ask for confirmation
```

In Pi, `/networks` is the interactive picker and `/wallets` manages accounts,
balances, and Wallet help. `/tor` shows or changes Tor routing for the wallet,
the sandbox, and Pi's own LLM/Decision Hook traffic; the same setting is available as
`pi-wallet tor status|on|off` and applies after restarting Pi. Turning Tor off
disables shielded operations instead of sending them directly, and Pi's own
traffic goes direct again.
Sepolia is the default network; the public wallet
also supports other testnet and mainnet RPCs, subject to the signed policy.
Press Tab after an argument-taking slash command to see its options without
typing a space first. For example, `/networks switch` suggests configured chain
IDs and `/automations create` suggests action types. Commands like `/contacts` take no
arguments and open their picker directly.

## 3. First approved action

1. In Pi, call `wallet_status` — address, active chain, balance, signed caps.
2. Resolve a recipient with `resolve_recipient` (name, ENS, or address), or use
   the `/contacts` picker.
3. Ask: `send 0.001 ETH to <contact>`. The agent calls `prepare_payment`; the
   signed policy is evaluated and a modal card shows destination, amount,
   fees, why approval is needed, and an approval code. Esc denies.
4. Poll `draft_status <id>` until the draft reaches a terminal state.

`/policy` shows the signed policy. `/policy edit` opens a nested arrow-key menu
in Pi (limits, chains, tokens, sessions, disclosure, agent settings) with no raw
JSON to type; it shows a field-level diff and writes a fresh MAC on save after
one human confirmation — the model cannot sign policy. If a payment is denied by a cap or
an unlisted chain, Pi offers the same one-card flow with only the narrow change
needed for that action; declining leaves the policy untouched and unsupported
denials (bad amount, invalid session, unknown token) are never auto-offered.
`/policy sign` remains for a policy edited directly in
`~/.pi/wallet/policy.json`. Never paste a key, mnemonic, or approval link into
chat.

For work that must happen later, `/automations` creates a durable schedule
(interval, cron, event, or a condition the agent verifies). A deferred payment
gets a human-signed **authorization scope** when scheduled, not a pre-signed
wallet transaction. When it fires, the agent can request payment only within
that scope; the wallet policy and human transaction approval still apply.
Shell actions run through the Sandbox, and recurring agent tasks require a
human card at scheduling. See [`docs/automations.md`](docs/automations.md).

## Components

- `packages/automations/` — durable schedules and human-signed deferred payments;
  see [`docs/automations.md`](docs/automations.md).
- `packages/audit/` — `[egress]` and `[decision-hook]` audit blocks in `/export`, stripped
  from every LLM request.
- `packages/contactbook/` — contacts and the modal permission card.
- `packages/sandbox/` — filesystem/network sandbox; see
  [`docs/sandbox.md`](docs/sandbox.md).
- `packages/notifications/` — native desktop notifications.
- `packages/decision-hook/` — agent guardrail (any decision model); see
  [`docs/decision-hook.md`](docs/decision-hook.md).
- `packages/wallet/` — public EVM MCP server, human CLI, and Railgun signer; see
  [`docs/wallet.md`](docs/wallet.md).
- `packages/localllm/` — optional localhost TurboQuant llama.cpp model for Pi:
  `make llm-up` builds, downloads, starts and registers it; see
  [`packages/localllm/README.md`](packages/localllm/README.md).
- `packages/zkapi/` — private, unlinkable paid AI calls through our own zkAPI vault on
  Sepolia and our operator on a Civo VM: `zkapi_delegate`, zkAPI as a Pi
  provider (`/login` → zkAPI), Decision Hook through zkAPI, `/zkapi`, operator
  scripts. All commands on one page: the
  [quick reference](docs/zkapi-operations.md#quick-reference-start-here), or
  `pi-wallet help zkapi` in the terminal.
- `index.ts` — the single plugin entry point.

`zkapi/` is OA's zkAPI source, a git submodule pinned to
`github.com/ethereum/zkapi` at commit `6fb229af` (fetched automatically by the zkAPI
build, or `git clone --recurse-submodules`). It is not modified: `packages/zkapi/` builds the
operator from it and the client from a patched scratch copy. It is not part
of `npm test`.

## Safety and audit

Two audit blocks can appear in the session chat: `[egress]` (one combined
block per prompt: Pi provider traffic, Decision Hook calls, wallet RPC rows, sandbox
requests) and `[decision-hook]` (one Decision Hook decision table per assistant turn). They
are hidden by default (`EGRESS_CHAT=hidden`), still recorded with
`display: true` in `/export`, and removed from model context by a filter.
`EGRESS_CHAT=collapsed|full` changes the TUI presentation.

With `make demo` (zkAPI is on by default), each `zkapi_delegate` call adds an `[egress]` row
(destination, model, cap, status). The task text is not in it, but OpenRouter
reads the task in plain text.

Wallet egress is appended to a hash-chained JSONL file by the MCP server and
tailed by the host; `EGRESS_ENABLED=0` disables it. The LLM provider (and Decision Hook,
when enabled) see conversation text and tool results, so keep secrets out of
chat; the Ethereum RPC sees your public address, balances and sends; optional
Tor routing (`WALLET_TOR=1`, or `/tor on`) hides your IP from those services and
also routes Pi's own LLM and Decision Hook calls through the same SOCKS proxy. Loopback
services (approval bridge, local paid APIs) stay direct, a dead proxy fails
closed, and a few Pi transports (Codex WebSocket, Bedrock's AWS SDK) do not use
the fetch hook. The local signed policy is not an
on-chain mandate: a compromised host can read the key and re-sign it. The
human approval modal and the sandbox remain the authoritative boundaries.

## Tests

```bash
npm test                   # all suites
npm run typecheck          # root, wallet, sandbox, decision-hook
npm run test:integration   # whole plugin composed on one fake Pi
npm run test:audit
npm run test:zkapi         # zkAPI guard, /zkapi, operator gateway (offline)
```

Generated documentation and measurement reports are not kept in the repo;
the scripts in `packages/wallet/scripts/` can regenerate them when needed.

## Further reading

- [`.pi/skills/ethereum-access-layer/SKILL.md`](.pi/skills/ethereum-access-layer/SKILL.md)
  — the tool inventory the agent loads; load it with
  `/skill:ethereum-access-layer`.
- [`.pi/skills/zkapi/SKILL.md`](.pi/skills/zkapi/SKILL.md) — when and how the
  agent uses `zkapi_delegate`.
- [`CHANGELOG.md`](CHANGELOG.md)
