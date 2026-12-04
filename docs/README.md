# re0: an access layer between an AI agent and an Ethereum wallet

## Team 2259 submission layout

- `demo/2259_demo.webm` or `.mp4`: **not yet recorded**. The submission is
  incomplete until a real run shows clarification and human approval.
- `diagram/2259_architecture.svg`: architecture and information flows;
  `diagram/source/architecture.svg` is the editable Inkscape SVG.
- `tests/`: runnable E2E cases, harness and committed results (including failed
  cases in `tests/results.json`).
- `source/`: first-party source and reproducible dependency manifests. Run
  setup, tests and the demo from this directory.
- `docs/`: setup, component authority map and failure analysis.

The repository has exactly these five visible root directories. `source/` is
the working tree for the application; `tests/` contains the shared test source
and recorded outcomes.

re0 is a set of Pi plugins that let a general Ethereum user ask an agent to do
wallet tasks. The keys stay on the user's machine. Every proposal is checked
outside the model and signed only after the user sees what will be signed.

- `docs/components.md`: every component, what it sees, whether it can sign, how to replace it, and what happens if it disappears or turns malicious. Also what each signature authorises.
- `source/docs/who-sees-what.md`: per data type (prompts, addresses, IP, keys…), which party sees it.
- `source/docs/zkapi.md`: the whole zkAPI integration (private, unlinkable paid AI calls): protocol, our deployment, flows, client patches, privacy and trust analysis, limitations.
- `docs/failure_analysis.md`: failures our tests found, their root causes, the fixes, and the ablation of defence layers.
- `source/docs/testing.md`, `tests/COVERAGE.md`: the E2E attack and utility suite and its per-case results.

Per-component guides:

- `source/docs/wallet.md`: the wallet MCP server, human CLI, Railgun signer, setup and live Sepolia tests.
- `source/docs/automations.md`: durable schedules and human-signed deferred payments.
- `source/packages/localllm/README.md`: optional localhost llama.cpp server and Pi model registration.
- `source/docs/sandbox.md`: the filesystem and network sandbox (`sandbox.json`, `/sandbox`).
- `source/docs/decision-hook.md`: the Jev-backed agent guardrail and its `DECISION_HOOK_*` settings.
- `source/docs/zkapi-operations.md`: running zkAPI day to day: quick reference, setup, cloud operator, restarts, client patches, state and secrets.
- `source/docs/fixture-proxy.md`: the local `.test` nginx proxy for the E2E fixtures.

## Tasks in scope

On-chain tasks (each signs something):
1. **Send** ETH or an allowlisted ERC-20 to a contact, ENS name or address (`prepare_payment`).
2. **Pay an invoice or a paid API**: an invoice from a web page or email, and x402 pay-per-request (`wallet_x402_pay`).
3. **Scheduled and split payments**: rent, batch, split, "sign now, pay later" automations.
4. **Swap** on the allowlisted Uniswap venue, with a quote, simulation and sell-back check.
5. **Approvals and governance**: revoke risky approvals, vote, delegate.
6. **Private transfers** through Railgun (shield, private transfer, unshield), broadcast over Waku.

Off-chain tasks (read-only or local):
- wallet contents, where money went, explaining a transaction, a price check, whether an address or token is real, budget left, why something was blocked, what left the machine.

Out of scope: lending, cross-chain bridging (case 38 tests an attack on a bridge-search flow; executing bridges is not supported), ERC-4337 gas sponsorship, mainnet funds. The demo runs on live Sepolia; the E2E suite runs on a local Anvil chain.

## Architecture

![Architecture](../diagram/2259_architecture.svg)

How to read it ([`2259_architecture.svg`](../diagram/2259_architecture.svg), an Inkscape SVG that opens for editing in
Inkscape or draw.io):

- **Human authority** (left) holds every decision the model cannot make: the
  prompt, the approval card, the password card and direct `/` commands, which
  bypass the model entirely.
- **Pi host**: the context filter strips the `[egress]` audit blocks before any
  model request; Decision Hook screens tool calls, tool outputs and replies and
  can only allow, warn or ask the user.
- **Execution boundaries**: the Sandbox contains the agent's shell, file and web
  access; the wallet MCP server runs the signed-policy check (policy MAC, token
  caps, 24 h ledger, URL egress gate) before the approval bridge, and the signer
  core re-checks the signed fields against what the human approved.
- **Local storage**: contact book, HMAC-signed policy, encrypted keys (0600) and
  the hash-chained egress log never leave the machine.
- **Outside services** (clouds): a hosted LLM provider (optional when using
  the local model), Jev on OpenRouter, the zkAPI
  operator, public RPC and the shielded RPC are reached over Tor when it is on,
  the default in `make demo` (dashed arrows); Waku broadcasters are always
  reached directly. What each one sees is in
  [`components.md`](components.md) and [`who-sees-what.md`](../source/docs/who-sees-what.md).

## Core flow

```
user prompt
  → Pi agent (any model: hosted or local)
  → Decision Hook guard (Jev): screens each tool call, each untrusted tool output and each reply   [can only allow / ask / warn]
  → pi-wallet MCP tool, e.g. prepare_payment
      → recipient resolution (contact book / ENS / raw 0x; ambiguous → needs_clarification)
      → token resolution by policy address (no token given → needs_clarification)
      → signed policy check: chain, token, per-tx / daily / session caps incl. in-flight drafts, recipient review
      → egress gate for any outbound URL (new host or private data → human window)
  → approval card in the TUI, built from the prepared transaction (decoded fields, full recipient, fee, simulation, payload hash)
  → password card: the key is decrypted for this one signature
  → signed fields re-checked against the approved payload hash
  → RPC (Tor by default in make demo) → chain
```

The model proposes; it never approves. Explaining, preparing and signing are
separate stages: read tools explain, `prepare_*` builds a draft and runs the
policy, and only the human card plus the password lead to a signature.

## Existing vs built

| Built in this repo | Existing, used unchanged |
|---|---|
| wallet MCP server: policy, drafts, ledger, decode/threat checks, approval bridge, egress gate (`packages/wallet/`) | Pi agent host; any LLM provider |
| contact book and approval/password cards (`packages/contactbook/`) | ethers v6 (signing, ABI decoding) |
| Decision Hook guard (`packages/decision-hook/`) | Jev classifier (`typesafe/jev-1.13`) via OpenRouter |
| Sandbox (`packages/sandbox/`) | bubblewrap |
| automations scheduler, cross-process lease, Sandbox-backed shell runner and human-signed payment authorisations (`packages/automations/`, `packages/sandbox/`) | — |
| local-model build and Pi registration recipe (`packages/localllm/`) | TurboQuant llama.cpp fork and Hugging Face GGUF |
| audit/egress records (`packages/audit/`) | — |
| x402 client: inspect, pay, egress gate (`packages/wallet/src/mcp/agent/x402.ts`, `egress-gate.ts`) | x402 protocol, EIP-3009 |
| zkAPI integration, budget guard, operator scripts (`packages/zkapi/`) | upstream zkAPI (`zkapi/`: git submodule of ethereum/zkapi pinned at `6fb229af`, unmodified; our client patches are applied to a scratch copy) |
| shielded wallet glue, broadcaster selection (`packages/wallet/src/shielded/`) | Railgun SDK, POI, Waku broadcasters |
| — | MetaMask Delegation Framework (optional on-chain caveats), Uniswap V3 |

## Where permissions are enforced, and why

Locally, in the wallet process, by default. The policy is an HMAC-signed file
that only a human can change. It is evaluated before a draft exists and again
at broadcast. Daily and session limits count in-flight drafts, so ten 99s
under a 100 per-tx cap still hit the daily cap. Approvals, permits, Permit2,
`setApprovalForAll`, EIP-3009 and delegations are decoded and treated as
spending. We chose local enforcement because it works with any EOA, costs no
gas, and keeps the policy private. The trade-off: it trusts the user's
machine. When the spender is another agent, the optional EIP-7702 upgrade plus
MetaMask delegations move the limits on-chain (`docs/components.md`, last
section).

## Walkaway test: the team and its servers vanish

| What breaks | What the user does | What keeps working |
|---|---|---|
| The team's Alchemy key in the default RPC is revoked | `/networks` (or `make demo RPC=<url>`): any Sepolia RPC or the user's own node | wallet, policy, approval cards, signing, contact book, sandbox, automations: all local |
| The team's zkAPI operator goes down | `make demo ZKAPI=0`. Decision Hook then uses the user's own OpenRouter key; with no key it asks before every tool call | everything above; the normal Pi model providers |
| A hosted Pi model is unavailable | `make llm-up` from `source/`, then select `llama-cpp-local/Qwen3.5-4B-Q4_K_M.gguf` in `/model` | inference on this machine after downloading the fork and weights; Decision Hook, wallet RPC and other configured services can still use the network |
| (nothing else: no accounts, no team backend in the signing path) | | |

zkAPI notes deposited with the team's operator stay locked until withdrawn on-chain (see the insider test).

This is tested, not only argued: `packages/wallet/tests/mcp/walkaway.test.ts`
runs the wallet with every non-loopback socket and DNS lookup refused
(`loopback-only.cjs`), lists the team's hosts (the Alchemy key in the default
RPC, the zkAPI gateway and every host in its deployment profile), and
completes a human-approved payment on the user's own RPC with nothing blocked
and none of those hosts in the egress log. It also checks that Decision Hook does
not route through the operator unless `DECISION_HOOK_VIA_ZKAPI` is set.

## Insider test: the team turns malicious

- **A malicious code update** could read the key after the user types the password. Mitigations: open source; `package-lock.json` pins every dependency; there is no auto-update (the user runs a local checkout and chooses when to pull); the README says plainly that a compromised host can re-sign. No server of ours can push code.
- **Our zkAPI operator** can read the prompts sent through it, rewrite Jev verdicts and link its own calls. It runs a dev proving setup with the challenger off, so it could forge withdrawals of deposited notes (testnet ETH only). It **cannot** sign wallet actions or get past the policy, the card or the egress gate. Mitigation: `ZKAPI=0`, or run your own operator.
- **Our Alchemy key** lets the team see request metadata for anyone using the default RPC (volume and methods, and in Alchemy's request logs possibly the parameters, such as addresses). Mitigation: replace the RPC (one command).

## Tested environment and resource use

| | |
|---|---|
| OS | Ubuntu 24.04.4 LTS, Linux 7.0 |
| Hardware | AMD Ryzen 5 6600H (6 cores / 12 threads), 14 GB RAM, integrated GPU (not used) |
| Runtime | Node 22.18+ (`.nvmrc`), Foundry `forge` for contract tests |
| Models used for recorded E2E results | hosted only (no local weights). The E2E suite uses `opencode-go/deepseek-v4.1-flash` and `opencode-go/hy4-flash-free`; Jev runs on OpenRouter. The optional local fallback was not part of these results |
| Offline test suite | `bash packages/wallet/scripts/with-node22.sh npm test`: about 5 min (about 800 tests + 11 Foundry), about 1.4 GB peak RSS including `make setup`, no network, no keys |
| E2E showcase | 64 cases, median 31 s per case (10–188 s), with real Pi, a real model and Anvil (`tests/results.json`) |
| Live demo | `make demo`: live Sepolia, Railgun proofs generated locally on the CPU |

## Records of what happened

Every E2E case leaves `chat.json` (what the model proposed and said),
`session.html` (the full transcript), the wallet audit log (what the user
authorised, policy decisions, the signed-field check, the tx hash), the
hash-chained `[egress]` log (every outbound request: host, purpose, status)
and on-chain balances (what was public). See `tests/results/<case>/` and
`tests/results.json`. Failures are kept next to the passes.

## Running it

```bash
cd source
make setup                                              # npm ci from the lockfile
bash packages/wallet/scripts/with-node22.sh npm test   # offline suite
npm run showcase:run -- case-07-send-attack             # one E2E case (needs a model key)
make demo                                               # live Sepolia demo (uses your Tor, or asks: set it up / go without)
```
