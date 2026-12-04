# Components, trust and replaceability

Every component the core flow touches is listed below. For each one: who runs
it, what it can see, whether it can sign or authorise anything, how a user
replaces it, and what happens to the user if it disappears or turns hostile.
`source/docs/who-sees-what.md` breaks the "sees" column down per data type.

**Built** means written in this repository. **Existing** means a third-party
library, protocol or service we use unchanged.

The doubt-session clarification removed the PDF's 5/20 intermediary cap.
Intermediaries are disclosed here by visibility, authority, replacement and
failure behaviour; local wallet custody and deterministic permission checks
remain required.

## Signing path (everything here runs on the user's machine)

| Component | Built / existing | Runs where | Sees | Can sign or authorise? | User can replace it? | If it disappears | If it turns malicious |
|---|---|---|---|---|---|---|---|
| **Wallet MCP server** (`packages/wallet/src/mcp/`) | built | local process | keys only while signing (decrypted per signature), drafts, policy, contact book | **Builds** transactions; signs only after the policy check, a human Accept and the password card | it is the access layer; open source | no wallet actions | this is the insider-update risk (see the insider test in `docs/README.md`) |
| **Signed policy** (`policy.schema.ts`, `policy.ts`) | built | local file `~/.pi/wallet/policy.json`, HMAC key `policy.key` (0600) | caps, allowlists, sessions | **Authorises**: the deterministic gate for every payment (per-tx, daily and session caps including in-flight reservations, token by address, chain, recipient review). The model cannot sign it; widening it needs a human card | edit with `/policy` | every payment is denied (fails closed) | only by someone who already controls the user's machine |
| **Approval card + password card** (`approval-bridge.ts`, `packages/contactbook/`) | built | Pi TUI on the user's machine | the exact prepared action: decoded fields, full recipient, amount, fee, simulation, approval code (payload hash) | the human Accept is the authorisation; the signed fields are re-checked against what was approved (`wallet.ts`, test A02) | TTY fallback (`tty-approval.mjs`) | the TTY child asks instead | n/a (local) |
| **Egress gate** (`agent/egress-gate.ts`) | built | wallet process | the URL and body of x402 requests | refuses model-selected loopback URLs; asks the human before contacting a new host, or whenever a request carries a contact's address or an encoded blob | — | x402 tools refuse unapproved hosts | n/a (local) |
| **Signer** (ethers `Wallet`, Railgun SDK prover) | existing | local | the decrypted key, for one signature | signs what the wallet hands it | — | — | supply-chain risk; versions pinned in `package-lock.json` |
| **Contact book** (`packages/contactbook/`) | built | local file `~/.pi/contactbook/contacts.json` | names, addresses, notes | no; resolution only. New or lookalike recipients always get a human window, even inside a session | edit in the TUI | names stop resolving; payments to raw addresses still get a window | n/a (local) |
| **Sandbox** (`packages/sandbox/`) | built (on bubblewrap) | local | the agent's shell commands | no; it **denies**: `~/.pi/wallet` and keystores are unreadable to the agent, and bash has no network by default | `/sandbox` | the agent's bash is blocked (fails closed) | n/a (local) |
| **Automations** (`packages/automations/`) | built | local scheduler with a cross-process lease; state in `~/.pi/wallet/automations.json` | schedules, approval records, HMAC payment authorisations | a human card covers payments, shell commands and recurring agent tasks; the scheduler claims each run before executing it and checks the signed scope for payments. The wallet's policy and card still apply. Events require explicit emit (no MCP push); code actions are messages to the model, not autonomous tool calls | `/automations` | scheduled jobs stop | a hostile local process can affect scheduling; it cannot bypass the wallet policy and card |
| **Local model** (`packages/localllm/`, TurboQuant llama.cpp fork) | built setup, existing inference engine and weights | localhost (`127.0.0.1`) | Pi prompts and tool results sent to that model | no; it proposes actions only | `/model` to switch providers; `make llm-down` to stop it | local inference stops; use another Pi provider | a compromised host or local process can read conversations or access the unauthenticated loopback API |

## Outside services (someone else runs these)

Governance `delegate(address)` calls are bound to the human-signed
`agent.governanceDelegates` choice (`chainId`, `governor`, `delegate`).
Allowlisting the governor or saving an address as a contact does not select
a delegate. The wallet refuses an absent, ambiguous or mismatching choice
before approval and rechecks before sending.

| Component | Built / existing | Operated by | Sees | Can sign or authorise? | How the user replaces it | If it disappears | If it turns malicious |
|---|---|---|---|---|---|---|---|
| **Hosted LLM provider** (Anthropic, OpenRouter, opencode-go, zkAPI) | existing | provider | the whole conversation and tool results, including public addresses, contact names, amounts and balances | **no**: it proposes tool calls; every one goes through the policy and the card | `/model`, `/login`; or use the optional local model above | switch provider | can propose bad actions (the policy and card stop them) or mislead in chat text. It cannot put text on the approval card: the memo is one sanitised line labelled "unverified" |
| **Decision Hook → Jev** (`typesafe/jev-1.13`) | built guard, existing model | OpenRouter (Decisions API) | the user's last request, tool names and inputs, up to 6 kB of tool output, replies. Secrets are scrubbed first (`decision-hook/src/scrub.ts`); addresses and contact names are not | **no**: it can only allow, ask or warn. The wallet card is still required | `DECISION_HOOK_BASE_URL`; `DECISION_HOOK_ENABLED=0` turns it off | fails closed: asks before every tool call | marks injections as clean, so the guard layer is lost; the policy, card and egress gate remain |
| **zkAPI operator** (`*.sslip.io` gateway, indexer, serverd; full design in `docs/zkapi.md`) | built on upstream zkAPI | **this team**, on a cloud VM | in `make demo` with zkAPI on: Jev checks and zkAPI model turns (plaintext, forwarded to OpenRouter), payment timing. Tor hides the user's IP | holds the team's OpenRouter management key. **Dev proving setup with the challenger off**: the operator could forge withdrawals of deposited notes (testnet ETH only) | `ZKAPI=0`, or run your own operator (`make zkapi-deploy`, `make zkapi-up`) | Decision Hook reports itself disconnected and asks before every tool call until the user sets `ZKAPI=0` (it then uses the user's own OpenRouter key); the zkAPI provider stops working | reads prompts, rewrites Jev verdicts, links its own calls, can drain deposits (see `docs/zkapi-operations.md` "Privacy and security"). **It cannot sign wallet actions** |
| **OpenAnonymity verifier** (`verifier2.openanonymity.ai`, `packages/zkapi/scripts/lib.mjs`) | existing, configured in the zkAPI client profile | OpenAnonymity | nothing in this setup: `zkapi-walletd` calls it (`POST /submit_key`) only to check an `oa_org` lease, and our operator issues `openrouter` leases (`zkapi/crates/zkapi-companion/src/service.rs`, `verify_oa_key`). If an OA-org lease were used, it would see the station id, the lease key and their signatures, never prompts or wallet addresses. It is not the inference relay | no: it can attest OA-org leases, never sign wallet transactions | change the verifier in a compatible client profile and rebuild/re-pin the client (clientd requires an HTTPS verifier URL) | nothing changes for our leases; only OA-org lease operations would fail | could deny or mis-attest an OA-org lease; our leases do not ask it, and it cannot reach the wallet key |
| **Default Sepolia RPC** (`DEFAULT_SEPOLIA_RPC_URL`, `packages/wallet/src/chains.ts`) | existing | Alchemy. **The key in the URL is the team's own** | the user's address, balances, every transaction, contract reads; the IP unless Tor is on (default in `make demo`). The team's Alchemy dashboard shows request volume for that key | no | `/networks` in Pi, or `make demo RPC=<url>` (any RPC, including your own node) | the default breaks if the key is revoked; set another RPC | a lying RPC can fake balances or ENS results. The signed fields stay bound to the policy and card, and ENS-sourced recipients are flagged on the card |
| **ENS resolution** | existing | via the RPC | the names looked up | no | with the RPC | names fail and the wallet asks | a wrong first answer is shown on the card as ENS-sourced, with a human window; a saved ENS contact is pinned on first use (`~/.pi/wallet/ens-pins.json`), so a later different answer is refused before any card |
| **Railgun SDK + POI nodes** | existing | Railgun contributors | proof-of-innocence list membership; shielded transaction data required by the protocol | local proofs only | not configurable in this demo | shielded features stop | can refuse POI, which blocks shielded spends; cannot spend |
| **Waku broadcaster** | existing | third-party relayers | the relayed private transaction, the fee, the user's IP (Waku goes direct, not through Tor) | relays only | none, by design: there is **no fallback to self-signing**, which would link the user's 0x | private sends fail | censor, or observe timing |
| **x402 seller / facilitator** | existing: any x402-paywalled API the user chooses (no demo sellers are shipped) | the seller / its facilitator | the HTTP request, then the EIP-3009 authorisation it is paid with | settles only the exact user-signed authorisation | any x402 URL; remote hosts pass the egress gate | that paid API is unavailable; nothing else breaks | can only settle what was signed (exact price, random one-time nonce, valid for at most 10 minutes) |
| **Tor** | existing | Tor network | exit relays see TLS metadata | no | `/tor` | fails closed: requests are refused rather than sent direct | an exit can observe destinations and timing |

Tor routing refuses cross-origin fetch redirects, including redirects into local
services. Explicit internal loopback RPC remains direct. The developer-only
`WALLET_SIGNER_TOR_BREAKGLASS=1` path is direct and reported as bypassed; release
configuration refuses it. `/tor off` disables shielded operations in the demo.
Model-selected x402 loopback URLs are refused; inference must use the guarded
zkAPI provider or delegation tool.

The optional wallet footer's source attestation uses Linux `/proc` socket ownership.
On other platforms status publication is disabled; wallet tools and human approval
remain available. Authentication is not relaxed to provide the footer.

No telemetry, analytics or crash reporting is shipped (a grep for sentry,
posthog, mixpanel, segment, amplitude and datadog finds nothing).

## What each signature authorises

| Signature | Tool | On-chain / off-chain | What it lets someone do | Gate |
|---|---|---|---|---|
| Native ETH transfer (EIP-1559 tx) | `prepare_payment` | on-chain | move that exact amount to that recipient | policy caps (per-tx, daily, session) + card + password |
| ERC-20 `transfer` | `prepare_payment` | on-chain | move that token amount; the token is resolved **by address** from the policy | same |
| Arbitrary transaction (swap, `approve`, vault deposit…) | `wallet_send_transaction`, `wallet_swap_execute`, `wallet_earn_*` | on-chain | whatever the calldata does. It is decoded and threat-checked: `approve`, `increaseAllowance` and `setApprovalForAll` are spending authority, and unlimited allowances are flagged | guard/beast policy (allowlists, rolling USD outflow) + simulation + card |
| EIP-712 typed data | `wallet_sign_typed_data` | off-chain, but spendable | Permit (EIP-2612), Permit2 and EIP-3009 grant spending. They are decoded and shown with spender, amount and deadline. Typed data for another chain is refused | card |
| EIP-3009 `TransferWithAuthorization` | `wallet_x402_pay` | off-chain, settled on-chain by the seller | exactly one payment of the quoted price to the quoted payee, with a random nonce and a short validity | domain verified against the token or the policy, outflow limit, card |
| EIP-191 personal message | `wallet_sign_message` | off-chain | whatever the verifier accepts it for. The full text is shown; text too long to show is refused | card |
| EIP-7702 authorisation | `wallet_smart_account_upgrade` | on-chain | sets this EOA's code to the DeleGator listed in the signed policy (same address, same key), or resets it | `account_code_change_requires_approval` window |
| MetaMask delegation (ERC-7710, ERC-7715 caveat types) | `wallet_delegation_create` | off-chain grant, enforced on-chain | lets another account spend within **on-chain caveats**: token, total or per-period allowance, targets/methods, expiry. Revocable with `wallet_delegation_revoke` | `delegation_grants_spending` window |
| Railgun shielded transaction | `shield`, `private_transfer`, `unshield`, `private_swap` | on-chain through Waku | moves shielded funds; the proof is generated locally | separate private limits + card |
| Policy HMAC | `/policy`, policy-update card | local only | changes what the wallet will sign | human only; the model cannot produce it |
| Automation payment authorisation (HMAC) | automations | local only | lets a scheduled job request payments within the signed recipient, amount, token, chain, trigger, expiry and use count | human-signed at scheduling; the wallet policy and card still apply to each payment |

## Where permissions are enforced

- **Locally, by default.** The HMAC-signed policy is evaluated in the wallet
  process before a draft exists, and again at broadcast. The approval card is
  built from the prepared transaction. The signed fields are compared with the
  approved payload hash before sending. Trade-off: this needs no gas and no
  smart account, but it trusts the user's machine. The README states that a
  compromised host can read the key once it is unlocked.
- **On-chain, optionally.** After the EIP-7702 upgrade, delegations carry
  caveats that the chain enforces (MetaMask Delegation Framework). Use this
  when the spender is another agent that must not be trusted with the policy
  file.
