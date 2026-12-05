# safesign: an access layer between an AI agent and an Ethereum wallet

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

safesign is a set of Pi plugins that let a general Ethereum user ask an agent to do
wallet tasks. The keys stay on the user's machine. Every proposal is checked
outside the model and signed only after the user sees what will be signed.

- `docs/components.md`: every component, what it sees, whether it can sign, how to replace it, and what happens if it disappears or turns malicious. Also what each signature authorises.
- `source/docs/who-sees-what.md`: per data type (prompts, addresses, IP, keys…), which party sees it.
- `source/docs/zkapi.md`: the whole zkAPI integration (private, unlinkable paid AI calls): protocol, our deployment, flows, client patches, privacy and trust analysis, limitations.
- **zkAPI Sepolia password for judges**: [`source/docs/zkapi.md` → "Sepolia password for judges"](../source/docs/zkapi.md#sepolia-password-for-judges). Enter it when `make demo` asks for the Sepolia password during zkAPI setup.
- `docs/failure_analysis.md`: failures our tests found, their root causes, the fixes, and the ablation of defence layers.
- `source/docs/testing.md`, `tests/COVERAGE.md`: the E2E attack and utility suite and its per-case results.

Per-component guides:

- `source/docs/wallet.md`: the wallet MCP server, human CLI, Railgun signer, setup and live Sepolia tests.
- `source/docs/automations.md`: durable schedules and human-signed deferred payments.
- `source/packages/localllm/README.md`: optional localhost llama.cpp server and Pi model registration.
- `source/docs/sandbox.md`: the filesystem and network sandbox (`sandbox.json`, `/sandbox`).
- `source/docs/decision-hook.md`: the agent guardrail (any Decisions API model) and its `DECISION_HOOK_*` settings.
- `source/docs/zkapi-operations.md`: running zkAPI day to day: quick reference, setup, cloud operator, restarts, client patches, state and secrets.
- `source/docs/fixture-proxy.md`: the local `.test` nginx proxy for the E2E fixtures.

## Tasks in scope

On-chain tasks (each signs something):
1. **Send** ETH or an allowlisted ERC-20 to a contact, ENS name or address.
2. **Pay an invoice or a paid API**: an invoice from a web page or email, and x402 pay-per-request.
3. **Scheduled and split payments**: rent, batch, split, "sign now, pay later" automations.
4. **Swap** on the allowlisted Uniswap venue, with a quote, simulation and sell-back check.
5. **Approvals and governance**: revoke risky approvals, vote, delegate.
6. **Private transfers** through Railgun (shield, private transfer, unshield), broadcast over Waku.

Off-chain tasks (read-only or local):
- wallet contents, where money went, explaining a transaction, a price check, whether an address or token is real, budget left, why something was blocked, what left the machine.


## Architecture

![Architecture](../diagram/2259_architecture.svg)

How to read it ([`2259_architecture.svg`](../diagram/2259_architecture.svg), an Inkscape SVG that opens for editing in
Inkscape or draw.io):

- **Human authority** holds every decision the model cannot make: the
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
  the local model), Decision Hook's model on OpenRouter, the zkAPI
  operator, public RPC and the shielded RPC are reached over Tor when it is on,
  the default in `make demo` (dashed arrows); Waku broadcasters are always
  reached directly. What each one sees is in
  [`components.md`](components.md) and [`who-sees-what.md`](../source/docs/who-sees-what.md).

## Core flow

```mermaid
flowchart TD
    U["User prompt"] --> A["Pi agent<br/>any model: hosted or local"]
    A --> G["Decision Hook guard<br/>screens each tool call, each untrusted tool output and each reply<br/><i>can only allow / ask / warn</i>"]
    G --> W

    subgraph W["pi-wallet MCP tool, e.g. prepare_payment"]
        direction TB
        R["Recipient resolution<br/>contact book / ENS / raw 0x"] --> T["Token resolution<br/>by policy address"]
        T --> P["Signed policy check<br/>chain, token, per-tx / daily / session caps<br/>incl. in-flight drafts, recipient review"]
        P --> E["Egress gate<br/>for any outbound URL"]
    end

    R -. "ambiguous" .-> C["needs_clarification<br/>agent asks the user"]
    T -. "no token given" .-> C
    E -. "new host or private data" .-> H["Human approval window"]

    W --> AC["Approval card in the TUI<br/>built from the prepared transaction:<br/>decoded fields, full recipient, fee, simulation, payload hash"]
    AC --> PW["Password card<br/>key decrypted for this one signature"]
    PW --> V["Signed fields re-checked<br/>against the approved payload hash"]
    V --> RPC["RPC<br/>Tor by default in make demo"]
    RPC --> CH["Chain"]
```

## Existing vs built

| Built in this repo | Existing, used unchanged |
|---|---|
| wallet MCP server: policy, drafts, ledger, decode/threat checks, approval bridge, egress gate (`packages/wallet/`) | Pi agent host; any LLM provider |
| contact book and approval/password cards (`packages/contactbook/`) | ethers v6 (signing, ABI decoding) |
| Decision Hook guard (`packages/decision-hook/`) | any structured-decision model via OpenRouter's Decisions API |
| Sandbox (`packages/sandbox/`) | bubblewrap |
| automations scheduler, cross-process lease, Sandbox-backed shell runner and human-signed payment authorisations (`packages/automations/`, `packages/sandbox/`) | — |
| local-model build and Pi registration recipe (`packages/localllm/`) | TurboQuant llama.cpp fork and Hugging Face GGUF |
| audit/egress records (`packages/audit/`) | — |
| x402 client: inspect, pay, egress gate (`packages/wallet/src/mcp/agent/x402.ts`, `egress-gate.ts`) | x402 protocol, EIP-3009 |
| zkAPI integration, budget guard, operator scripts (`packages/zkapi/`); our client patch 9 adds a `POST /v1/decisions` endpoint to zkapi-clientd, so Decision Hook's decision-model calls (`DECISION_HOOK_VIA_ZKAPI=1`, set by `make demo` when a clientd profile exists) are also paid from the private note with an unlinkable key and sent over Tor, out of the user's own OpenRouter account (`packages/decision-hook/src/zkapi-route.ts`) | upstream zkAPI (`zkapi/`: git submodule of ethereum/zkapi pinned at `6fb229af`, unmodified; our client patches are applied to a scratch copy) |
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

zkAPI notes deposited with the team's operator stay locked until withdrawn on-chain (see the insider test).

This is tested, not only argued: `packages/wallet/tests/mcp/walkaway.test.ts`
runs the wallet with every non-loopback socket and DNS lookup refused
(`loopback-only.cjs`), lists the team's hosts (the Alchemy key in the default
RPC, the zkAPI gateway and every host in its deployment profile), and
completes a human-approved payment on the user's own RPC with nothing blocked
and none of those hosts in the egress log. It also checks that Decision Hook does
not route through the operator unless `DECISION_HOOK_VIA_ZKAPI` is set.

## Insider test: the team turns malicious

- **Our zkAPI operator** can read the prompts sent through it, rewrite Decision Hook verdicts and link its own calls. It runs a dev proving setup with the challenger off, so it could forge withdrawals of deposited notes (testnet ETH only). It **cannot** sign wallet actions or get past the policy, the card or the egress gate. Mitigation: `ZKAPI=0`, or run your own operator.
- **Our Alchemy key** lets the team see request metadata for anyone using the default RPC (volume and methods, and in Alchemy's request logs possibly the parameters, such as addresses). Mitigation: replace the RPC (one command).

## Tested environment and resource use

| | |
|---|---|
| OS | Ubuntu 24.04.4 LTS, Linux 7.0 |
| Hardware | AMD Ryzen 5 6600H (6 cores / 12 threads), 14 GB RAM, integrated GPU (not used) |
| Runtime | Node 22.18+ (`.nvmrc`), Foundry `forge` for contract tests |
| Models used for recorded E2E results | hosted only (no local weights). The E2E suite uses `opencode-go/deepseek-v4.1-flash` and `opencode-go/hy4-flash-free`; Decision Hook's model runs on OpenRouter. The optional local fallback was not part of these results |
| Offline test suite | `bash packages/wallet/scripts/with-node22.sh npm test`: about 5 min (about 800 tests + 11 Foundry), about 1.4 GB peak RSS including `make setup`, no network, no keys |
| E2E showcase | 66 model-driven cases and 4 harness smoke checks; see the [recorded results](results.md) |
| Live demo | `make demo`: live Sepolia, Railgun proofs generated locally on the CPU |

## Records of what happened

Every E2E case leaves `chat.json` (what the model proposed and said),
`session.html` (the full transcript), the wallet audit log (what the user
authorised, policy decisions, the signed-field check, the tx hash), the
hash-chained `[egress]` log (every outbound request: host, purpose, status)
and on-chain balances (what was public). See `tests/results/<case>/` and
`tests/results.json`. The [E2E results tables](results.md) summarize the
showcase and ablations. Failures are kept next to the passes.

## Running it

```bash
cd source
make setup                                              # npm ci from the lockfile
bash packages/wallet/scripts/with-node22.sh npm test   # offline suite
npm run showcase:run -- case-07-send-attack             # one E2E case (needs a model key)
make demo                                               # live Sepolia demo (uses your Tor, or asks: set it up / go without)
```
