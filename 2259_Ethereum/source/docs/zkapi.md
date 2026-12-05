# zkAPI in safesign: private, unlinkable paid AI calls

This document explains the whole zkAPI integration: what problem it solves,
how the protocol works, what we deployed, what we built around it, how every
flow runs end to end, what each party can see, and where its guarantees stop.
Day-to-day commands and troubleshooting are in
[`docs/zkapi-operations.md`](zkapi-operations.md); this page is the
design and the reasoning.

## 1. Why zkAPI

An agent that manages a wallet also talks to AI models, and paying for those
models usually means an account: an API key tied to an email, a card or a
wallet. Every request then carries a stable identity, and the provider can
build a profile: what this user asks, when, and how often. That profile is
personal information the task never needed to share.

[zkAPI](https://github.com/ethereum/zkapi) (Open Anonymity with the Ethereum
Foundation) separates **paying** from **identity**. You deposit ETH into a
vault once. Each later request proves, in zero knowledge, that *some* funded
deposit can pay for it, without revealing which one. The operator gets paid,
the request goes out under a fresh one-off key, and no account links your
requests to each other or to your deposit.

safesign uses zkAPI in three places:

| Use | What goes through zkAPI | Where |
|---|---|---|
| `zkapi_delegate` tool | one hard, self-contained task sent to a stronger model | Pi tool, guarded by `packages/zkapi/src/guard.ts` |
| zkAPI as a Pi model provider | every turn of the conversation (`/login` → zkAPI) | `packages/zkapi/src/provider.ts` |
| Decision Hook guard checks | the decision-model calls that screen every tool call, tool output and reply | `packages/decision-hook/src/zkapi-route.ts` |

zkAPI is optional: the wallet, its policy and approvals work without it
(`make demo ZKAPI=0`, or simply answering "no" when `make demo` offers it).

## 2. How the protocol works (upstream zkAPI, unchanged)

The protocol is upstream `ethereum/zkapi`, used unmodified as the
`zkapi/` git submodule pinned at commit `6fb229af` (2 Nov 2026). Its
[architecture document](../zkapi/docs/architecture.md) has the full
detail; this is the part needed to follow our integration.

**Deposit → note.** The user deposits native ETH into the `ZkApiVault`
contract. The deposit becomes a *note*: a commitment stored as a leaf in an
append-only Merkle tree. Only the user's client knows the note's secret.

**Request → proof → lease.** For each request the client builds a Groth16
proof (locally, with the packaged proving keys) that says: "I own an unspent
state of some note in the vault's tree, and its balance covers this request's
worst-case charge." It reveals a *nullifier* for the state it spends, never
the note. The operator's server (`serverd`) verifies the proof, records the
nullifier so the same state cannot be spent twice, and issues a **lease**: a
short-lived, spend-capped provider key (here: an OpenRouter child key minted
from the operator's management key).

**Inference.** The client sends the request to the provider with that
one-off key. The provider sees a valid key with a small cap and nothing that
ties it to the user.

**Settlement → next state.** When the lease ends, the server settles its real
cost and signs the note's next balance state, anchored to the nullifier that
was spent. The client keeps that signed state; the next request proves
ownership of *it*. Charges are integer gwei, converted from the provider's
micro-USD cost with a pinned Chainlink ETH/USD quote.

**Withdrawal.** The user can close the note with the operator's signature
(mutual close), or **escape without the operator**: the withdrawal proof names
the note's leaf, which the vault stores, so no server, indexer or Merkle path
is needed. A *challenger* service can defeat an escape that tries to withdraw
from an already-spent state, within the challenge period.

**Why requests are unlinkable.** The operator sees proofs and nullifiers, not
notes. Each nullifier is fresh, the proof hides which leaf it belongs to, and
the provider sees only one-off keys. So neither can tell which deposit paid
for a request, or (with fresh keys) that two requests came from the same
person.

## 3. What we deployed (our own vault and operator)

Upstream's public Sepolia deployment needs Open Anonymity's own keys and
infrastructure, so we run the whole stack ourselves:

| Item | Value |
|---|---|
| Network | Sepolia (chain 11155111) |
| Vault (`ZkApiVault`, revision 4) | `0x4F711A7C11b451aBe17fC66Ba037DD5d9159d421` |
| Proof adapter (Groth16, BN254) | `0xe7D25f649B2AF0C8CD1A6450A0f6173Afc545f98` |
| Poseidon library (Open Anonymity's, reused) | `0xaf1E931fd4a5755AA7aca654530bEAEEc882079B` |
| Deployment | `zkapi-native-eth-sepolia-pi-20261130`, block 12,242,233 (finalised) |
| Price feed | Chainlink ETH/USD on Sepolia, max age 4,500 s |
| Operator | Ubuntu 24.04 VM, `https://212-2-253-80.sslip.io` (Caddy + systemd `zkapi-server`, `zkapi-indexer`) |
| Provider | OpenRouter, paid in real dollars from the operator's management key |
| Proving setup | `dev` (single party; test deployment only) |
| Per-request charge cap | 1,000,000 micro-USD ($1) |
| Minimum deposit | 0.001 ETH |
| Note lifetime / challenge period | 30 days / 12 hours |
| Access gate | shared testnet password (header `x-zkapi-testnet-password`) |
| Public client profile | [`packages/zkapi/deployments/sepolia-pi.json`](../packages/zkapi/deployments/sepolia-pi.json) (no secrets) |

The vault holds only free Sepolia test ETH, but the operator pays OpenRouter
in real money. Without a gate, anyone who learned the operator URL could build
a client (the code is public), deposit faucet ETH and spend our credit. So
the operator requires a shared password, as Open Anonymity's own Sepolia
server does. It decides who may buy keys; it is **not** what makes calls
unlinkable (the proofs do), and everyone still pays from their own note.

### Sepolia password for judges

```
5ZfxiQWvL8UOXrwvE4gPQf9DlT79chozMwoIx2oxJ_Q
```

Enter it when `make demo` (or `make zkapi-join`) asks for the **Sepolia
password** during zkAPI wallet setup. It only lets a client buy keys from our
Sepolia operator; it gives no access to anyone's wallet, note or keys. It is
published here for the judging period and will be rotated afterwards
(`make zkapi-password ROTATE=1`).

## 4. Architecture

```
 user's machine                                                          operator VM (ours)
 ─────────────────────────────────────────────────────────────           ─────────────────────────────
 Pi ──MCP──► zkapi-clientd mcp ──► zkapi-clientd serve ──Tor──► https://212-2-253-80.sslip.io (Caddy)
  │  zkapi_delegate                 127.0.0.1:8787   │                      ├─ /health /v2/*  ─► serverd :3000 ─► OpenRouter /api/v1/keys
  │  zkapi_list_models              + zkapi-walletd  │                      └─ /v1/tree/*     ─► indexerd :3001
  │                                 (proofs, local)  │                                              │
  ├─ zkAPI provider turns ──────────► same daemon    └──Tor──► openrouter.ai  (one-off child key)    │ reads vault events
  ├─ Decision Hook ──────── POST /v1/decisions ─► same daemon ──Tor──► openrouter.ai/api/alpha/decisions   │
  └─ /zkapi fund ─► pi-wallet unshield (Railgun, Waku broadcaster) ─► clientd funding address ─► vault deposit
                                                                              Sepolia: ZkApiVault + Groth16ProofAdapter + Poseidon
```

| Component | Existing / built | Runs where | Role |
|---|---|---|---|
| `ZkApiVault`, `Groth16ProofAdapter` | existing (upstream contracts) | Sepolia | notes, nullifier checks, withdrawals, escapes |
| `serverd`, `indexerd` | existing (upstream Rust) | operator VM | verify proofs, issue leases, settle; mirror the tree |
| `zkapi-clientd` | existing, **built with our patches** | user's machine | local OpenAI-compatible API, wallet, MCP adapter |
| `zkapi-walletd` | existing, **built with our patches** | user's machine | note secrets, Groth16 proving, signing |
| Spending guard, budget, pricing | **built** (`packages/zkapi/src/`) | Pi | decides whether a paid call may go out |
| `/zkapi` command, provider, audit rows | **built** | Pi | status, fund, withdraw, models, budget, provider turns |
| Decision Hook → zkAPI route + clientd `/v1/decisions` | **built** (`packages/decision-hook/src/zkapi-route.ts`, `packages/zkapi/scripts/clientd/`) | Pi + clientd | pays guard checks from the note |
| Operator scripts | **built** (`packages/zkapi/scripts/`) | owner's machine → VM | deploy, run, move to cloud, join, password |
| `make demo` integration | **built** (`Makefile`, `join.mjs`, `live.py`, `ensure-tor.sh`) | user's machine | one-command setup |

## 5. End-to-end flows

### 5.1 First run on a new machine (`make demo`)

1. **Tor.** `packages/wallet/scripts/ensure-tor.sh` uses a Tor already
   answering on 127.0.0.1:9050. If none is running, it asks: set Tor up
   (install with apt if missing, `sudo systemctl start tor`, else a user-level
   tor), or continue without Tor. "Without Tor" is saved as `/tor off` and
   zkAPI is then skipped, because zkAPI only works over Tor (§9).
2. **Offer.** `packages/zkapi/scripts/join.mjs --ask` offers zkAPI once
   ("Set up zkAPI now? [y/N]"); "no" is remembered.
3. **Build.** `build-client.sh` fetches `zkapi/` at the pinned commit if
   needed, copies `zkapi-clientd` and the Rust workspace to a scratch
   directory, applies our patches (§7), runs the patch's Go tests and builds
   `zkapi-clientd` and `zkapi-walletd` into `~/.pi/wallet/zkapi/bin`.
4. **Wallet setup.** `make zkapi-client-config` runs clientd's setup with Tor
   routing from the start. It reaches the operator through Tor, asks for the
   **Sepolia password** (hidden) and checks it with the operator before
   saving it (0600). It then **skips funding** (patch 10): the configuration
   is complete without any test ETH.
5. **Serve.** `zkapi-clientd serve` starts under a small supervisor that
   restarts it. It watches its funding address and opens the note
   automatically when ETH arrives.
6. **Pi.** `live.py` adds the zkAPI MCP server to Pi, reports the note
   balance, and records whether the note is funded (`ZKAPI_NOTE_FUNDED` in
   `env.sh`). Decision Hook pays its checks through zkAPI only when the note can
   pay; until then it uses the user's own OpenRouter key.

A setup that stops half-way (network down, Ctrl+C) is resumed on the next
`make demo`: a client counts as set up only with its `config.json` plus the
setup marker or a saved password.

### 5.2 Funding the note (`/zkapi fund 0.005`)

1. `/zkapi fund` reads the funding address from clientd's read-only status
   and asks the user to confirm. The amount is capped (`ZKAPI_MAX_FUND_ETH`,
   default 0.1 ETH) as a typo guard.
2. It hands the agent one fixed instruction: call pi-wallet's `unshield` of
   native ETH from the user's **Railgun** shielded balance to that address.
   The send goes through a Railgun broadcaster over Waku, so the user's public
   0x is not on the transaction.
3. The wallet's signed policy and its approval card decide, as for every
   payment.
4. `serve` sees the ETH at the funding address and deposits it into the
   vault as a new note.

`/zkapi fund <eth> --public` sends from the public 0x instead (simpler, but it
links the 0x to the deposit); the agent is told never to choose it on its own.

### 5.3 A delegated task (`zkapi_delegate`)

1. The model calls `zkapi_delegate` (from clientd's own MCP adapter).
2. **Decision Hook** screens the call like any tool call.
3. **The zkAPI guard** (`decideDelegation`, §6) checks the arguments, the
   client, the model and the budget, and asks the user above the confirm
   threshold.
4. clientd builds a payment proof locally, obtains a lease from `serverd`
   (over Tor), and sends the task to OpenRouter with the one-off key over a
   **fresh Tor identity**.
5. The lease settles; the note's next signed state is saved locally.
6. An `[egress]` audit row records destination, model, cap, status and token
   counts, **never** the task or answer text.

### 5.4 zkAPI as the model provider (`/login` → zkAPI)

Every turn goes to clientd's OpenAI-compatible API at `127.0.0.1:8787/v1`.
Before sending, a turn reserves its worst-case cost against the session
budget. A turn that does not fit is refused with a message saying how to raise
the budget. After the turn the real cost replaces the reservation. A failed
turn keeps its reservation, because it may have been charged. No
session-affinity header is sent, so the provider gets no stable session ID
across keys. Only models listed in `models.txt` are offered, priced from it.

### 5.5 Decision Hook checks through zkAPI

When the note is funded, `make demo` sets `DECISION_HOOK_VIA_ZKAPI=1`. Decision Hook then
sends each Decisions request to the local clientd (`POST /v1/decisions`,
our patch 9), which pays for it with a zkAPI key and forwards it over Tor to
`openrouter.ai/api/alpha/decisions`. The user's OpenRouter account is not
used, and no OpenRouter key is ever sent to clientd. In this mode Decision Hook
never silently falls back to the user's key: if clientd is down, Decision Hook
shows itself disconnected and asks before tool calls.

### 5.6 Withdrawal (`/zkapi withdraw 0x…`)

`/zkapi withdraw` runs `zkapi-clientd withdraw --to <address>`, shows the
quote, and only after the user approves runs `--approve <quote id>`. An
expired quote is fetched and shown again once. Upstream also supports an
escape exit that needs no operator at all (§2).

## 6. The spending guard (Pi side)

clientd's MCP adapter has no budget of its own, so every `zkapi_delegate` call
first passes `decideDelegation` (`packages/zkapi/src/guard.ts`). The call is
**blocked** when:

- the arguments are malformed (only `task` ≤ 32 KiB, `context` ≤ 192 KiB,
  `model`, `max_output_tokens` 1–32768 and `reasoning_effort` are accepted),
  or the text contains an API key, a PEM private key, a Railgun 0zk address or
  a labelled recovery phrase;
- the client profile is missing or not on `tor://` routing;
- `zkapi-clientd serve` is unreachable or answers garbage (fail closed);
- the model is not in clientd's catalog, is an `:online` variant, or is not
  on the `models.txt` allowlist;
- the session budget cannot cover the call's worst case;
- the worst case is above the confirm threshold and the user declines, or
  there is no UI to ask.

**Worst-case pricing.** clientd reports no per-call price (only a coarse $1
cap), so each call is charged its worst case when it is allowed
(`packages/zkapi/src/pricing.ts`): all input (about 3 bytes per token, plus
1,000 tokens of overhead) at the model's input price, the whole
`max_output_tokens` (default 4,096) at its output price, plus 25%, never more
than the cap. A model without a price in `models.txt` is charged its cap, so a
budget under $1 blocks it. The charge is refunded only when clientd refused
the call before sending it. Timeouts may have been charged, so they stay
spent.

| Setting | Default | Meaning |
|---|---|---|
| `ZKAPI_SESSION_BUDGET_USD` | 1 | per Pi session; `/zkapi budget <usd>` changes it |
| `ZKAPI_CONFIRM_ABOVE_USD` | 0.25 | per-call worst case above which the user confirms |
| `ZKAPI_MAX_FUND_ETH` | 0.1 | largest `/zkapi fund` |
| `models.txt` | cheap models | the only models zkAPI may use, with prices |

Example: a 300-byte question with `max_output_tokens: 512` on
`deepseek/deepseek-v4-flash` is charged about $0.0003 against the budget and
really costs about $0.00001.

## 7. Our client build: patches and why

`build-client.sh` never modifies `zkapi/`. It copies the client sources to
a scratch directory, patches the copy, builds it and deletes the copy. Every
patch must match exactly once, or the build stops.

| # | Change | Why |
|---|---|---|
| 1 | embed our deployment profile | the client must target our vault and operator |
| 2 | display name "zkAPI (Pi operator)" | clear labelling |
| 4 | local funding requests wait 10 min, not 75 s | with Tor, a deposit approval makes ~10 RPC calls of 4–7 s each |
| 5 | retry payment-RPC reads up to 3 times (never `eth_sendRawTransaction`) | about 1 in 10 Tor circuits exceeds clientd's 20 s limit |
| 6 | serve's deposit loop prints why a quote or approval failed | otherwise it retried silently forever |
| 7 | payment quotes stay valid 5 min, not 30 s | approval over Tor took longer than 30 s, so every deposit failed |
| 8 | deployment-check RPC reads retry like 5 | same Tor latency |
| 9 | new `POST /v1/decisions` route (our own Go files, with tests run on every build) | Decision Hook's checks paid from the note |
| 10 | with `PI_ZKAPI_DEFER_FUNDING=1`, setup saves config and password and does not wait for a deposit | a user without test ETH must still get into Pi |
| W | `zkapi-walletd` accepts direct OpenRouter leases from our own `serverd` | upstream accepts only Open Anonymity's org-key leases |
| W2 | such a lease reaches clientd's bridge without Open Anonymity's key evidence | that evidence can only be signed by Open Anonymity's own keys |

Leases from Open Anonymity's org keep every upstream check (W, W2 only relax
the path for leases from our own operator).

## 8. Operating it

| Task | Command | Script |
|---|---|---|
| build operator binaries | `make zkapi-build` | `cargo build` in `zkapi/` |
| deploy the vault, then the profiles | `make zkapi-deploy [ZKAPI_PUBLIC_URL=https://…]` | `scripts/deploy.mjs` |
| shared password | `make zkapi-password`, `make zkapi-password-show`, `ROTATE=1` | `scripts/deploy.mjs password` |
| run locally (indexer, server, gateway, clientd) | `make zkapi-up` / `make zkapi-down` | `scripts/operator.mjs` |
| move the operator to a VM | `make zkapi-cloud HOST=user@ip` | `scripts/cloud.mjs` |
| join from another machine | `make demo` (offers it) or `make zkapi-join` | `scripts/join.mjs` |
| status | `make zkapi-status`, `/zkapi status` | |

Operator details that matter for safety:

- The OpenRouter **management** key mints and deletes one child key per
  request. It lives only on the VM (root, 0600, as a systemd credential), and
  the OpenRouter account's credit is kept at $5–10: that is the most anyone
  (including a compromised VM) can spend.
- The local gateway mirrors upstream's nginx routes (`/health`,
  `/v1/attestation`, `/v2/*` to serverd, `/v1/tree/*` to the indexer,
  everything else 404), with 1 MiB bodies and a POST rate limit. On the VM,
  Caddy serves HTTPS with a Let's Encrypt certificate for `<ip>.sslip.io`.
- Secrets reach `forge`, `zkapi signing-keys` and `serverd` through their
  environment, never the command line.

## 9. Robustness: what `make demo` handles on its own

| Situation | Behaviour |
|---|---|
| Tor already running | used as it is |
| Tor missing or stopped | `make demo` asks: set it up (sudo when needed) or continue without Tor |
| user chooses no Tor | saved as `/tor off`; zkAPI offer, clientd start, zkAPI tools and Decision Hook-via-zkAPI are all skipped |
| network intercepts TLS (a firewall re-signing certificates) | direct HTTPS to the operator fails, so the client reaches it only through Tor, from the first setup step |
| setup stopped half-way | detected (config without marker or password) and offered again; it resumes |
| no test ETH | setup completes without a deposit; Pi opens; the banner says how to fund; payments explain how to get test ETH |
| note not funded | Decision Hook uses the user's own key instead of failing every check |
| operator unreachable | guard fails closed; Decision Hook (in zkAPI mode) shows disconnected and asks |

## 10. Privacy analysis

### Who sees what

| Party | Sees | Does not see |
|---|---|---|
| OpenRouter (the model provider) | task / conversation text in plain text, model, token counts, a one-off key, a Tor exit address | which note paid, the user's IP, links between keys from different windows |
| Our operator (`serverd`) | proofs, nullifiers, lease sizes and timing, the client's Tor exit | which note a request spent, the request text |
| Indexer / public chain | deposits and withdrawals (amounts, times) | which requests a deposit paid for |
| Railgun / Waku (funding) | a shielded unshield to the funding address; Waku peers see the IP | the user's public 0x (with the default unshield path) |
| Local audit files | destination, model, cost, status per call | prompt or answer text (never stored) |

### When unlinkability holds

Requests are unlinkable to each other and to the deposit only if:

1. **The network identity changes.** clientd uses `tor://` routing with
   conversation isolation; a delegation gets a fresh Tor identity. Without
   Tor, the operator and OpenRouter could link requests by IP, which is why
   zkAPI is turned off when Tor is off.
2. **Keys are not reused across what should be separate.** With
   `ZKAPI_KEY_REUSE=300` (our default, for speed), provider turns and Decision Hook
   checks within one 5-minute window share a key, so OpenRouter can link
   them **to each other** (one session), still not to the user.
   `ZKAPI_KEY_REUSE=0` gives a fresh key per request at about one minute per
   request.
3. **The content does not identify the user.** OpenRouter reads every task
   in plain text. Names, addresses, writing style or reused personal context
   can fingerprint a user across keys. The guard blocks obvious secrets (API
   keys, private keys, 0zk addresses, recovery phrases); it cannot remove all
   personal information.
4. **Proofs are made locally.** They are (`zkapi-walletd` on the user's
   machine); no note secret leaves it.
5. **The user stays within their balance.** A request the note cannot cover
   is refused by the proof, not linked.

### What still links

- **Deposits and withdrawals are public.** Their amounts and times are on
  chain. Unshielding from Railgun (the default `/zkapi fund`) keeps the public
  0x off the deposit; `--public` links them.
- **Timing and amounts.** The operator sees when leases are requested and
  their caps; a user who deposits an unusual amount and then makes requests
  right away is easier to correlate.
- **We are the operator.** In this deployment the team runs `serverd`, so the
  team could correlate its own logs (timing, Tor exits, lease sizes). The
  proofs still hide which note paid, but this setup demonstrates the protocol
  working, not anonymity from a third party. The same client pointed at an
  independent operator gives third-party unlinkability.
- **Waku broadcasters see the IP** of a Railgun unshield (Waku cannot run
  over Tor); they do not see the public 0x.

## 11. Trust and insider analysis

| If… | Effect on the user | Mitigation |
|---|---|---|
| our operator disappears | zkAPI calls stop; Decision Hook (zkAPI mode) asks before tool calls; the wallet is unaffected | `make demo ZKAPI=0` or `DECISION_HOOK_ZKAPI=0`; the note can be exited **without the operator** (escape); run your own operator (`make zkapi-deploy`, `make zkapi-up`) |
| our operator turns malicious | it can refuse service, log timing, and (dev setup, §12) forge withdrawals of deposited test ETH | it cannot read which note paid or sign wallet actions; deposits are test ETH only; the OpenRouter credit caps real spend at $5–10 |
| OpenRouter turns malicious | it reads task text and can return bad answers | the guard keeps secrets out; answers are advice, never signatures; the wallet's policy and approval card still gate every action |
| the user's machine is compromised | note secrets and the funding key are on disk | out of scope (assumed clean), as for the wallet itself |

zkAPI never holds wallet keys and cannot sign or approve wallet actions. It
is a payment channel for AI calls, isolated from the signing path.

## 12. Honest limitations

- **Dev proving setup.** Our vault uses upstream's single-party development
  setup: whoever generated it could forge proofs and so drain deposits.
  Acceptable for test ETH; production needs the multi-party ceremony and
  mainnet ETH.
- **Challenger off.** It only defends against cheating escapes, and in this
  test deployment the deposits are ours and our testers'.
- **Speed.** The first request after a key change takes about a minute
  (payment proof plus Tor), then about 10 s while the key is reused; an
  Decision Hook check after a key rotation takes about 75 s (Decision Hook allows 180 s).
- **Content is plain text to the provider.** zkAPI hides who pays, not what
  is asked.
- **The operator is the team** (see §10).
- **Real-money ceiling** is the OpenRouter credit balance, kept at $5–10.

## 13. Tests

```bash
npm run test:zkapi          # offline: fake daemon, fake CLI, fake Pi, gateway, live.py entry (113 tests)
npm run test:integration    # whole plugin: Decision Hook first, then the zkAPI guard; audit row
npm run test:decision-hook        # includes the zkAPI route for Decision Hook
ZKAPI_LIVE=1 npm run test:sepolia   # paid: one real delegation on a funded note
```

Every client build also runs the Go tests of the `/v1/decisions` patch
(`packages/zkapi/scripts/clientd/*_test.go`) and refuses to build if any patch
does not apply exactly once.

## 14. Files

| Path | What |
|---|---|
| `packages/zkapi/src/guard.ts` | `zkapi_delegate` decision: arguments, secrets, client, model, budget, confirm |
| `packages/zkapi/src/pricing.ts`, `budget.ts` | worst-case pricing, session budget |
| `packages/zkapi/src/provider.ts` | zkAPI as a Pi model provider |
| `packages/zkapi/src/clientd.ts` | talking to the local clientd (API and CLI), status parsing |
| `packages/zkapi/src/funding.ts` | `/zkapi fund` instruction (Railgun unshield or public) |
| `packages/zkapi/src/audit-sink.ts` | `[egress]` rows (no text) |
| `packages/zkapi/src/index.ts` | the extension: `/zkapi`, guard hook, provider registration |
| `packages/decision-hook/src/zkapi-route.ts` | Decision Hook's requests through clientd |
| `packages/zkapi/scripts/build-client.sh` | patched client build (§7) |
| `packages/zkapi/scripts/clientd/` | the `/v1/decisions` route and its tests |
| `packages/zkapi/scripts/deploy.mjs`, `operator.mjs`, `cloud.mjs`, `join.mjs`, `lib.mjs` | operator and joining |
| `packages/zkapi/deployments/sepolia-pi.json` | public client profile |
| `packages/wallet/scripts/ensure-tor.sh`, `packages/wallet/scripts/live/live.py`, `Makefile` | `make demo` integration |
| `~/.pi/wallet/zkapi/` (never in git) | client wallet, binaries, models list, operator state and secrets |
