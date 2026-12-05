# safesign

One Pi plugin: an agent guardrail, a filesystem/network sandbox, contact book,
audit blocks, durable automations, and a local EVM wallet whose transactions a
human must approve. The model proposes drafts; it never holds keys or approval
tokens.

![Architecture: the user, the Pi host with Decision Hook, the sandbox and the wallet, local storage and every outside service](../diagram/2259_architecture.svg)

The design, trust map and test results start at the [submission README](../docs/README.md).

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
  docs/                 implementation, operations and test guides
  zkapi/                vendored upstream zkAPI (ethereum/zkapi @ 6fb229af)
```

Package code and its regression tests stay together under `packages/`. The
root `tests/` directory contains cross-package integration tests and the E2E
showcase harness. `package.json` and `Makefile` remain the single entry points
for installing, testing and running the project.

## Run the demo

The demo is supported and tested on macOS and Linux only. On Windows, use
Ubuntu under WSL and follow the Ubuntu instructions below. Native Windows is
not supported.

### Install prerequisites

**Ubuntu 24.04:**

```bash
sudo apt update
sudo apt install git curl ca-certificates python3 build-essential bubblewrap socat
```

Install Node.js with npm using [nvm](https://github.com/nvm-sh/nvm#installing-and-updating)
or the [official Node.js downloads](https://nodejs.org/en/download). Use the
latest **22.x** release (at least **22.22.2** for the locked dependencies);
Ubuntu 24.04's `apt install nodejs` is too old. With nvm, run
`nvm install 22 && nvm use 22` (`source/.nvmrc` also selects Node 22).
`build-essential` provides GNU Make and the compiler for native npm modules.
`bubblewrap` and `socat` are for the Linux sandbox; see the
[sandbox platform notes](docs/sandbox.md#linux) if Ubuntu's AppArmor policy
blocks it from creating a user namespace.

**macOS:** Install the Xcode Command Line Tools (`xcode-select --install`) for
Git, Make and the native compiler, then install Node and Python 3 with
[Homebrew](https://brew.sh/):

```bash
brew install node@22 python
export PATH="$(brew --prefix node@22)/bin:$PATH"
```

Alternatively, use nvm for Node as above. macOS already provides Bash and
the Seatbelt sandbox (`sandbox-exec`); it does not need `bubblewrap` or `socat`.

Pi can download its search tools on demand. If GitHub downloads are blocked,
install them with `sudo apt install ripgrep fd-find` on Ubuntu or
`brew install ripgrep fd` on macOS.

**Optional features:** Install Tor for privacy, Railgun and zkAPI
(`sudo apt install tor` on Ubuntu, `brew install tor` on macOS). To join
the team's zkAPI operator, also install the
[zkAPI client build prerequisites](docs/zkapi-operations.md#someone-else-teammate-judge).
Foundry (`forge`, `anvil`) is used by the relevant tests and contract
development, not by the demo launcher.

### Start Pi

In an interactive terminal, from the submission directory:

```bash
cd source
make demo
```

`make demo` is the supported launcher. It installs the locked npm dependencies
(including [Pi](https://pi.dev/); no global install needed), so the first run
needs internet access. It sets up the local wallet, policy and wallet MCP
connection, then opens Pi in your home directory (`~`), loading the plugin and
skills from this repository. It reuses running Tor or prompts to set it up or
proceed without it. In Pi, use
`/login` and `/model` to select an inference provider. The hosted Decision
Hook uses an OpenRouter credential unless you configure another endpoint or
use the funded zkAPI route; without a credential it asks before tool calls.
The demo uses live **Sepolia** and test funds only.

For a first-launch check, create a disposable wallet, then enter `/wallets list`
in Pi. It should show the new signing account without a model login or any
test ETH. Choose to continue without Tor only if you want a public-only check.

### Demo flags

Pass these as `make demo NAME=value` from `source/`. Quote values containing
spaces.

| Flag | Default | Effect |
|---|---|---|
| `TOR=1` or `TOR=0` | Follow the saved choice or prompt | `1` uses or sets up Tor; `0` saves Tor off and skips zkAPI and shielded operations. RPC and hosted model requests then go direct. |
| `RPC=<url>` | Saved Sepolia RPC, otherwise the built-in endpoint | Use and save a different Sepolia RPC. The launcher rejects endpoints on another chain. |
| `BROADCAST=waku` or `BROADCAST=public_wallet` | `waku` | Waku relays shielded spends directly (peers see your IP), with no fallback to self-signing. `public_wallet` signs broadcasts with your public wallet, linking its address. Neither mode enables shielded operations with Tor off. |
| `TEST_MODEL=<provider/model>` | Pi's configured default | Select the startup model. Use the full provider/model ID, not just a bare model name. |
| `PI_FLAGS='<args>'` | None | Extra Pi arguments, e.g. `PI_FLAGS='--no-session'`. Keep the interactive UI enabled for wallet approval. |
| `WALLET_PHRASE=<file>` | First-run wallet prompt | Import a **test** recovery phrase from a local file with `0600` permissions. Pass the path only, never the phrase. |
| `REFRESH_POLICY=1` | `0` | Replace the current policy with the generated demo policy and keep a backup. Review the resulting limits. |
| `DEMO_WALLET_DIR=<dir>` | `~/.pi/wallet` | Use a separate demo wallet state directory. Set `ZKAPI_HOME` separately if you also want separate zkAPI state. |
| `ZKAPI=0` or `ZKAPI=1` | `1` | Skip or enable optional zkAPI setup and startup. The core wallet can run without it. |
| `ZKAPI_JOIN=0` or `ZKAPI_JOIN=1` | Offer setup once in an interactive terminal | `0` suppresses the first-time offer; `1` starts setup without asking whether to join. Setup itself can still ask for the Sepolia password. Neither enables zkAPI when `ZKAPI=0` or Tor is off. |
| `ZKAPI_HOME=<dir>` | `~/.pi/wallet/zkapi` | Use a different zkAPI state directory. |
| `ZKAPI_KEY_REUSE=<seconds>` | `300` | Set the key reuse window when configuring a zkAPI client (0–300 seconds). `0` obtains a fresh key per chat request. This does not reconfigure an existing client. |
| `DECISION_HOOK_ZKAPI=0` or `DECISION_HOOK_ZKAPI=1` | `1` | `0` keeps Decision Hook off the zkAPI route without disabling zkAPI chat or delegation. `1` permits the route when Tor is on and the client is configured and funded. `OPTIMUS_ZKAPI` is a legacy alias. |
| `INDEXER_RPC=<url>` | Operator's configured RPC | Override the indexer's RPC when starting a locally configured zkAPI operator. Not needed for the core wallet or to join the team's operator. |
| `PI=<command>`, `PYTHON=<command>`, `NPM=<command>` | `node_modules/.bin/pi`, `python3`, `npm` | Override the executable used for Pi, the wallet setup script, or dependency installation. Have `node` and `python3` on `PATH` for the launcher checks as well. |

For a first run without the team's zkAPI operator, use `make demo ZKAPI=0`.
For basic public Ethereum tasks without Tor, use `make demo ZKAPI=0 TOR=0`;
this saves the Tor-off preference. Use `make demo TOR=1` to turn it back on.
If your network blocks Tor, the launcher will not switch to direct traffic
on its own. Use a network that allows Tor, or explicitly choose the public-only mode.
See the [Decision Hook guide](docs/decision-hook.md) for runtime overrides
such as `DECISION_HOOK_ENABLED=0` or a local endpoint, the
[local inference guide](packages/localllm/README.md) for model setup, and the
[zkAPI operations guide](docs/zkapi-operations.md) for operator-only options.

## 1. Choose a wallet

The first run asks whether to create a new wallet or import your recovery
phrase (hidden input). Use a disposable test wallet and never type a phrase
or private key into Pi chat. Wallet state lives in `~/.pi/wallet/` by default,
with shielded signer state in `signer/`. Recovery phrases and private keys are stored only in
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

`zkapi/` contains the upstream source in this submission. `packages/zkapi/`
builds the operator from it and applies client patches to a scratch copy.
The upstream build is not part of `npm test`.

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

These commands are for testing, not for launching the demo. Install Foundry
(`forge` and `anvil`) for the local-chain tests. The offline suite does not
use Sepolia; the recorded model-driven E2E cases use Anvil plus hosted model
providers.

```bash
make setup                  # dependencies, if not already installed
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
