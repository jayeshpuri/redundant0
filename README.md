# re0

One Pi plugin bundling:

- `audit/` — `[egress]`, `[pii]` and `[optimus]` audit blocks (kept out of the model's context)
- `contactbook/` — contact book and permission prompts
- `notifications/` — native notifications
- `optimus/` — agent guardrail backed by Jev (OpenRouter Decisions API)
- `pii/` — deterministic TypeScript PII guard (on by default; `PI_PII_ENABLED=0` turns it off)
- `cybertron/` — filesystem and network sandbox (Cybertron)
- `index.ts` — the single plugin entry point

![re0 architecture](docs/architecture.svg)

Architecture diagram: [`docs/architecture.svg`](docs/architecture.svg)
(editable source [`docs/architecture.mmd`](docs/architecture.mmd)). Test
results: [`wallet/docs/results/RESULTS.md`](wallet/docs/results/RESULTS.md).
Benchmarks: [`wallet/docs/benchmarks.md`](wallet/docs/benchmarks.md). Demo
video script: [`docs/demo-video.md`](docs/demo-video.md). Open items and
known limitations: [`docs/MISSING.md`](docs/MISSING.md).

## Who sees what

Every party outside your machine, what it receives, and how to turn it off.
"Tor" means the wallet's whole-process routing (`WALLET_TOR=1`, `make
demo-private`, or automatically with the real Railgun signer): fetch, the
http(s) agents and ethers all go through SOCKS5 with no direct fallback, and
every outbound request is recorded in the hash-chained `egress.jsonl`.

| Party | Receives | When | Your IP? | Turn it off / reduce it |
|---|---|---|---|---|
| LLM provider (Pi's model) | The conversation and tool results, with 0x/0zk/ENS/email/phone/IP replaced by PII placeholders | Every turn | Yes (Pi's own connection) | Use a local model in Pi; `PI_PII_ENABLED=0` would send raw values |
| OpenRouter → Jev (Optimus) | Your last request, the proposed tool call, up to 6,000 chars of tool output, replies; secrets scrubbed (API keys, private keys, mnemonics); PII as placeholders | Each tool call, tool result and reply | Yes | `OPTIMUS_ENABLED=0`, or `OPTIMUS_SCREEN_TOOL_OUTPUTS=0` / `OPTIMUS_SCREEN_REPLIES=0`; `OPTIMUS_BASE_URL` for another endpoint |
| Ethereum RPC (Sepolia, fork upstream) | Your public 0x address, balances you read, transactions you send | Wallet reads and sends | No under Tor | `WALLET_TOR=1`; `make demo-private` forks through Tor too (fails closed if Anvil ignores the proxy) |
| Public chain | Recipient, amount, token for public sends and unshields; only "a Railgun tx happened" for private transfers | Each approved send | n/a | Use shielded tools (`private_transfer`) |
| Railgun POI node, artifact hosts | Proof-of-innocence queries for your shielded notes; circuit downloads | Shielded operations | No under Tor | The demo uses a local fake POI node |
| Waku broadcaster | A proved transaction, fee token and timing | Only with `WALLET_SIGNER_BROADCAST=waku` | Yes, so it is **refused while Tor is on** | Default `public_wallet` mode (links your 0x as gas payer) |
| x402 seller | The resource URL and a signed EIP-3009 authorization (amount, payee, nonce) | Each approved paid request | No under Tor (loopback demo seller is local) | Don't call `wallet_x402_pay`; per-token daily cap in the signed policy |
| Uniswap / Chainlink (on-chain reads) | Quote and price reads via the RPC above | Trades, price checks | No under Tor | As RPC |
| ENS (via RPC) | Names you resolve | Recipient resolution | No under Tor | Pay by address |
| Tor network | Encrypted circuits; the exit sees destination hosts, not your IP | Whenever Tor routing is on | Entry guard sees your IP, not destinations | n/a |
| OS sandbox (local) | Nothing leaves; bash network is off by default and prompts per domain (through Tor with `SANDBOX_TOR_SOCKS_ENDPOINT`, set by `make demo-private`) | Bash commands | n/a | `/sandbox` |

`wallet/` is the MCP server and shielded signer. `wallet/src/mcp` holds the public EVM wallet and MCP tools; `wallet/src/shielded` holds the Railgun signer. It includes
a common network/token catalog (Sepolia, Ethereum, Base, Arbitrum, Optimism,
Polygon, BSC; WETH, USDC, USDT, DAI, WBTC, LINK, WBNB).

Each feature folder has `src/` and `test/` directories.

```text
re0/
  index.ts
  policy-command.ts
  tsconfig.root.json
  Makefile
  test/integration.test.ts   # whole plugin composed on one fake Pi
  docs/                      # architecture diagram (.svg + .mmd), demo video script
  audit/
  contactbook/
    src/index.ts
    test/contactbook.test.ts
    versions/            # older contact-book revisions
  notifications/
    src/index.ts
    test/notifications.test.ts
  optimus/
    src/index.ts      # Pi extension: tool_call / tool_result / reply hooks
    src/config.ts      # OPTIMUS_* env vars and thresholds
    src/client.ts       # OpenRouter Decisions API client (Jev)
    src/guard.ts         # decision logic, secret scrubbing
    src/state.ts          # session taint flag, conversation buffer, decision log
    test/optimus.test.ts
    README.md
  pii/
    src/index.ts
    src/config.ts
    src/state.ts
    src/degrade.ts
    src/local-client.ts
    src/runtime.ts
    src/engine/
      index.ts
      rules.ts
      anonymize.ts
      types.ts
    test/pii-guard-check.ts
  wallet/
    src/mcp/          public EVM wallet, MCP tools, Pi approval bridge
    src/shielded/     Railgun signer, policy, Tor transport
    src/cli/          human pi-wallet CLI (same signer core)
    scripts/          devnet, Tor, chain, fake POI, setup, private demo
    test/mcp/         public wallet and MCP tests
    test/shielded/    signer and transport tests
    docs/             integration, ADR, residual-risk notes
    examples/         policy/networks/MCP examples
    README.md
  cybertron/
    index.ts
    src/
    test/
    README.md
```

## Agent guardrail (Optimus)

[`optimus/`](./optimus/README.md) judges tool calls, tool outputs, and
assistant replies with [Jev](https://openrouter.ai/typesafe/jev-1.13), a
structured-decision model served through OpenRouter's Decisions API — the
same idea as [jev-sentinel](https://github.com/harshwasan/jev-sentinel),
rebuilt against OpenRouter instead of TypeSafe's direct API. It is wired into
`index.ts` and runs whenever the plugin loads. It uses whatever OpenRouter
credential Pi already has configured (`OPENROUTER_API_KEY`, or an OpenRouter
provider already set up in Pi); if neither exists, it prompts once per
session to connect one (`/optimus-connect` to retry). Until connected, it
fails closed and asks before every tool call.

```bash
npm run test:optimus
```

See [`optimus/README.md`](./optimus/README.md) for the full threshold
reference and the `/optimus` and `/optimus-reset` commands.

## PII guard

PII detection runs fully in Node with deterministic rules (regex, Luhn, and
checksum validators). There is no model download, no Python sidecar, and no
native inference dependency.

Rules cover wallet addresses (`0x`, `0zk`, and ENS), email addresses, phone
numbers, and IPv4 addresses. Everything else — amounts, cards, IBAN/SSN,
PAN/IFSC/UPI, URLs, MAC addresses, dates, and free-text PII — is intentionally
not redacted. Because the
engine is model-free it loads instantly and reports `PII: ready (rules only)`.

The guard is loaded by `index.ts` (after Optimus, so Jev sees placeholders,
and before Cybertron, so the sandbox inspects restored arguments). Set
`PI_PII_ENABLED=0` to turn it off. The `[pii]` audit block shows the same
rules-only redaction, with detected values masked (`0x7099…79C8`), never raw.

### Tool-name normalization

MCP tool names are normalized by taking the segment after the last `__`, so
`mcp__pi-wallet__prepare_payment` becomes `prepare_payment`. Only configure MCP
servers you trust: another server exposing `anything__prepare_payment` would
also normalize to the wallet tool name. Set `PI_PII_DEBUG_TOOL_NAMES=1` to log
each raw and normalized name in a real session.

Generic payment tools (`send_money`, `transfer`, `pay`, …) are deliberately
blocked once a wallet placeholder is present; payments must go through the
wallet MCP tools (`prepare_payment` or `prepare_transfer`). `resolve_recipient`,
`list_contacts`, and the read-only wallet tools are allowed.

Inside `codemode`, placeholders are released only inside arguments to wallet
MCP tool calls (`tools.mcp__pi_wallet__resolve_recipient({ input: "[PERSON_1]" })`).
A placeholder anywhere else in the script (`console.log("[PERSON_1]")`, a
non-wallet tool, a variable) blocks the whole script.

### If the engine fails

- A rules-engine error switches the guard to `PII: degraded (regex only)`;
  input uses wallet/ENS regexes and tool results are withheld rather than
  released unsanitized.
- Timeouts and aborts return the request error.

## Run

```bash
make setup      # npm ci from the committed lockfile; re-runs only when deps change

# Load the whole plugin for this session:
pi -e "$PWD/index.ts"

# Or install it:
pi install "$PWD"
```

The sandbox is documented separately in [`cybertron/README.md`](./cybertron/README.md).
The normal EVM wallet MCP server is documented in
[`wallet/README.md`](./wallet/README.md). Create its signed policy once:

```bash
npm run wallet:mcp:init
```

Inside Pi, `/policy` shows the signed policy; `/policy sign` re-signs an
edited `~/.pi/wallet/policy.json` after a permission prompt.

### Local wallet devnet

For a disposable local setup that uses **this repo's own wallet**. Both demos
run the same thing: a local Anvil fork of Sepolia with Railgun's real contracts
and real ZK proofs. The only difference is Tor.

```bash
make help                      # every command: make targets, wallet CLI, Pi commands, what to ask
make demo                      # our wallet (default) on the Sepolia fork, real Railgun ZK, no Tor
make demo WALLET_PHRASE=FILE   # first run: use your own recovery phrase (0600 file) instead
make demo WALLET=anvil         # Anvil test account #0 signs; shielded tools off
make demo SHIELDED=mock        # zk tools on the in-process mock (no chain)
make demo SHIELDED=off         # zk/shielded tools disabled
make demo-private              # the same demo with the signer behind Tor; fails closed if Tor is down
make simple                    # reuse the last demo env, start Pi only with opencode/hy4-flash-free (SIMPLE_MODEL= to change)
make demo-start [TOR=1]        # set the demo up without opening Pi
make demo-stop                 # stop the fork, fake POI node, x402 seller and Tor
make demo-reset                # stop and archive .demo; the next make demo starts a fresh wallet
```

The fork needs internet. It reads Sepolia from a public RPC by default; set
`SEPOLIA_UPSTREAM_RPC` to an archive RPC (Alchemy, Infura) for a much faster
start. A fork that has gone stale (within about an hour on the public RPC) is
replaced automatically on the next `make demo`, which starts the shielded
wallet's data over on the new fork.

Inside Pi, choose **Wallet help** from `/wallets`. To bring an existing wallet, run
`npm run wallet -- import` (recovery phrase) or `npm run wallet -- import-key`
(private key) in a terminal after `source .demo/env.sh`, then restart Pi.
`WALLET_PHRASE` only applies when `.demo` has no wallet yet; a different phrase
is refused until `make demo-reset`. Demo keys sit next to their password files
in `.demo`, so never use a phrase that holds real funds.

With the default `WALLET=ours`, the wallet is created by our wallet code on the
first run and reused afterwards:

- **Public account:** a fresh seed phrase, never an Anvil test key. Account 0 is
  kept in an encrypted HD keystore (`.demo/wallet/keystore.json`; password in
  `.demo/wallet/password`). The seed phrase is in
  `.demo/wallet/RECOVERY-PHRASE.txt` (demo only).
- **Private (shielded) wallet:** the same seed, so it uses the same 0x address.
  It runs on the **real Railgun engine** against Railgun's Sepolia contracts on
  the fork: shields, private sends, unshields and private swaps are real
  Railgun transactions with real ZK proofs, made on your machine.
  - Proof of Innocence uses a fake local node (`wallet/scripts/dev-poi.ts`)
    that approves everything; the signer refuses it unless the chain is Anvil.
  - Sends are self-signed by your public 0x (the Waku broadcaster is off), so
    they are linkable to it. Real privacy needs `WALLET_SIGNER_BROADCAST=waku`
    and real POI on a real network.
  - The first start syncs Railgun's Sepolia history and is slow; later starts
    reuse it while the fork stays up.
- **Funds:** the address gets 100 test ETH and 10,000 test USDC (Sepolia's own
  USDC, minted on the fork) on every start, if low.

Try, in Pi: "send 20 USDC to Alice", "shield 100 USDC", "privately send 10 USDC
to Alice Private", "unshield 5 USDC to Bob", "privately swap 20 USDC to WETH",
"swap 50 USDC to ETH", "deposit 100 USDC into the vault", "buy the weather or
the Hacker News digest from the x402 demo", "what is MEME worth?", "buy 0.01 ETH
of MEME", "buy 0.01 ETH of $WALLET_DEMO_TRAP" (refused: honeypot).

You never need to run `npm install` by hand: `make demo` (and
`devnet.py start` on its own) runs `npm ci` whenever `node_modules` is missing
or older than `package.json`/`package-lock.json`.

Besides Sepolia's USDC and WETH, the demo deploys a Uniswap-V2-style pool
(USDC/WETH, also used for private swaps), an ERC-4626 vault, MetaMask's
Delegation Framework (EIP-7702), the local x402 paid APIs (`apis/`, currently
a weather report and a Hacker News digest) and a Uniswap V3 market (canonical
bytecode; MEME, a TRAP honeypot and a 10%-tax TAX token, plus a mock Chainlink
ETH/USD feed) onto the fork, all signed into the demo policy. Buying any token
is checked on-chain only (pool quote, TWAP, buy-then-sell-back simulation as
you), with no price or token API. The simulation runs in one block from one
caller, so a token that only traps later (delayed sell block, owner blacklist
after your buy) can pass it; unlisted buys are therefore capped by the signed
policy (`$50` in the demo, `0` = refused by default; see
`wallet/docs/mcp-residual-risk.md`). Try "swap 50 USDC to ETH", "deposit
100 USDC into the vault" or "buy the weather from the x402 demo"; see
[`wallet/docs/agent-wallet.md`](./wallet/docs/agent-wallet.md).

The advanced devnet commands are available directly:
`python3 wallet/scripts/devnet/devnet.py {status|reset|logs|token|accounts}`.

`make demo`, `make demo-private` and `make test` take `SHIELDED=railgun|mock|off`
(default `railgun` with `WALLET=ours`, `off` with `WALLET=anvil`):

- `railgun` — the real Railgun wallet on the Sepolia fork (real ZK proofs, fake
  local POI node). `devnet` is accepted as an old name for it.
- `mock` — the in-process `MockBackend`; no chain at all, useful for UI tests.
- `off` — no shielded tools.

`make demo` requires the approval modal for every payment
(`autoApproveBelowWei: "0"`), and demo sessions expire two hours after they are
created. With `WALLET=anvil` it sets `WALLET_SIGNER_ENABLED=0`, so shielded
tools are unavailable. `make demo` talks to the fork directly (the signer's
developer break-glass, refused in release builds). `make demo-private` starts
the system Tor client (`brew install tor` or `apt install tor`) on
`127.0.0.1:9050` (or its own on 9150 with `TOR_BRIDGES_FILE`) and refuses to
launch when Tor cannot be confirmed; there is no direct-RPC fallback.

`make demo` deploys from Anvil account #0, writes the demo wallet to
`.demo/wallet` (`.demo/signer` for the private wallet), creates a demo contact
book (Alice, Bob, Carol, Dave and Alice Private, whose 0zk is a real Railgun
address from Anvil's public test phrase; all confirmed), enables USDC in the signed
policy, writes `.demo/accounts.json` with the public Anvil private keys, probes
`wallet_status` plus `wallet_token_catalog`, and then starts Pi with the
generated `.demo/env.sh`. That env points the Pi host, `/policy`, the contact
book, and the wallet MCP server at the demo files, so nothing falls back to
`~/.pi/wallet`. To start Pi manually: `source .demo/env.sh && pi -e index.ts`.
Restart Pi after `make demo` if an older session is still open. The Anvil addresses and keys are in `.demo/accounts.json`;
`python3 wallet/scripts/devnet/devnet.py accounts` prints them. They are public
test keys and must never be used on a real network.

The generated `.demo/` and `.pi/mcp.json` are gitignored. If Anvil is already
running on the port, the script reuses it; if it starts a fresh chain, it
rotates `ledger.jsonl`/`audit.jsonl` before deploying. If port 8545 is taken
by another node (for example the Sepolia fork from `wallet/scripts/chain.sh`),
the devnet moves to the next free port from 8565 and remembers it in
`.demo/state.json`. Override the port or chain with
`DEMO_PORT=... DEMO_CHAIN_ID=... make demo`; an explicit `DEMO_PORT` is never
moved. The startup probe runs with the shielded signer off, so it works while a
Pi session already has the wallet open.

### Future work: zkAPI (`bumblebee/`)

`bumblebee/` is Open Anonymity's zkAPI (ETH vault plus Groth16 proofs for
unlinkable, pay-per-use AI API calls). It is kept as reference source and is
not part of this plugin's build or tests yet. Planned integration: wallet tools
that drive a `zkapi-clientd` binary built from `bumblebee/zkapi-clientd` to
fund a zkAPI note from this wallet under policy and approval, show its status,
list models, make a paid `zkapi_delegate` call, and withdraw (including the
gasless ERC-4337 path on Sepolia).

## Egress, PII, and Jev audit

Three audit blocks can appear in the session chat:

- `[egress]` — one combined block at the end of each prompt: provider
  requests/responses, OpenRouter/Jev calls, wallet RPC traffic (including
  shielded Tor/POI/broadcast rows), and sandbox access requests.
- `[pii]` — emitted immediately when it happens: the user-facing prompt next to
  the rules-only redaction preview, plus what a wallet payment publishes
  on-chain.
- `[optimus]` — one table per assistant turn, grouping every Jev decision in
  that turn (stage, subject, outcome, reason).

By default the blocks are hidden in the session chat (`EGRESS_CHAT=hidden`):
the message is still recorded with `display: true`, so `/export` shows the full
table, while the TUI renderer draws nothing (`ctrl+o` still expands it inline).
`EGRESS_CHAT=collapsed` shows a compact summary (label, row count, two rows,
`ctrl+o` to expand); `EGRESS_CHAT=full` shows the whole table inline.

Every block is stripped from LLM requests by a `context` /
`context_with_system` filter, so the model never sees them. `triggerTurn: false`
means the agent never reacts to a block.

The wallet MCP server runs in a separate process, so it appends redacted JSONL
to `EGRESS_LOG_FILE` (the devnet sets `.demo/egress.jsonl`) and the host tails
it. Set `EGRESS_ENABLED=0` to disable wallet egress logging. Each line is
SHA-256 hash-chained to the one before (`prev`/`hash`), so an edited, deleted
or reordered line is detectable (`verifyEgressFile` in `wallet/src/mcp/egress.ts`).
The `[pii]` block never stores the raw prompt: detected values are masked.

## Local skill

[`.pi/skills/ethereum-access-layer/`](./.pi/skills/ethereum-access-layer/SKILL.md)
is a project skill that documents the harness inventory: built-in Pi tools,
sandbox tools, wallet MCP tools, user-only slash commands, and the payment guardrails
that constrain them. It provides an explicit guide for the agent to distinguish
model-executable tools from human-only slash commands (such as `/policy sign`, `/contacts`,
and `/sandbox-allow`). Load it with
`/skill:ethereum-access-layer` or let Pi pick it when a task asks what the harness can do.
Update it when tools or commands change; [`references/source-map.md`](./.pi/skills/ethereum-access-layer/references/source-map.md)
maps each surface to its implementation.

## Tests

Needs Node 22.18+ and Foundry (`forge`, `anvil`); `npm test` checks both first
and says how to fix a missing one. `bash wallet/scripts/with-node22.sh npm test`
uses nvm's Node 22 and `~/.foundry/bin` when your shell defaults differ.

```bash
npm test                  # all feature tests
npm run test:pii          # guard integration (rules mode)
npm run test:contactbook
npm run test:notifications
npm run test:cybertron
npm run test:wallet
npm run test:optimus
npm run test:audit
npm run test:apis
npm run test:integration  # the whole plugin (root index.ts) on one fake Pi
npm run typecheck         # root + PII + wallet + sandbox + Optimus
node wallet/scripts/results.mjs   # publish the attack corpus to wallet/docs/results/
node wallet/scripts/bench.mjs     # measure and write wallet/docs/benchmarks.md
```

CI (`.github/workflows/ci.yml`) runs the typecheck and the full suite on
Ubuntu and macOS for every push and pull request.
