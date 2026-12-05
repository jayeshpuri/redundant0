# Who sees what

See `docs/components.md` for each component's replaceability and the walkaway and insider analysis.

This table describes the main data flows in `safesign` as implemented. It is meant
to answer the hackathon privacy question directly: what stays local, what
reaches an AI provider, what reaches the chain or third-party infrastructure,
and what controls reduce that exposure.

It is a code-grounded snapshot, not a formal proof. Where a behavior depends on
configuration, the table says so. Code references point to the implementation.

We've added a [recipe for running both the Pi LLM and the Decision Hook model locally](../packages/localllm/README.md#run-both-models-locally).

## Summary table

| Data / surface | User and local machine | Pi LLM provider | Decision Hook | Ethereum RPC and public chain | Waku broadcasters | Railgun POI / Railgun infra | zkAPI operator and OpenRouter (when zkAPI is used) | x402 seller / facilitator / chain | Local audit files |
|---|---|---|---|---|---|---|---|---|---|
| **Conversation text, tool results, system prompts** | Visible in the terminal/UI and session state. | **Yes.** Sent as normal provider requests/responses; audit captures model, bytes, status, not prompt content (`packages/audit/index.ts`). | **Only screened excerpts/state.** Decision Hook sends its own `state`/`questions` to the decision model, not the raw provider transcript verbatim; state includes user request, latest user message, recent conversation, tool name/input/output excerpts, and replies (`packages/decision-hook/src/guard.ts`, `packages/decision-hook/src/client.ts`). | No, unless included in a transaction or RPC call. | No. | No. | **For zkAPI chat/delegation/Decision Hook-via-zkAPI: yes, plain text to OpenRouter through the operator/clientd path.** Delegation task/context are read by the provider in plain text; egress rows omit text (`docs/zkapi-operations.md`, `packages/zkapi/src/guard.ts`, `packages/zkapi/src/provider.ts`, `packages/zkapi/src/audit-sink.ts`). | No, except data the user intentionally puts in an x402 request/response. | Audit blocks store redacted/structured metadata, not raw prompts. Secret-pattern audit tests exist for wallet audit files (`packages/wallet/src/mcp/audit.ts`). |
| **Public 0x addresses, ENS names, token symbols/amounts, chain IDs** | Visible in UI/CLI, approval cards, drafts, logs as needed. | **Yes, in plain text** when they appear in conversation or tool results (e.g. `resolve_recipient`, `wallet_status`, `prepare_payment`, contact lookups, tx drafts). | **Yes, in plain text** when present in screened state. Decision Hook scrubs secret-looking values/keys and mnemonics, but ordinary EVM addresses/contact names are not secret-scrubbed; contact enrichment intentionally adds `to_name/from_name/recipient_name` (`packages/decision-hook/src/scrub.ts`, `packages/decision-hook/src/config.ts`, `packages/decision-hook/src/contacts.ts`, `packages/decision-hook/src/guard.ts`). | **Public RPC sees addresses/chain requests; chain sees executed tx data.** RPC requests include public addresses, contract calls, tx hashes, balances, token transfers as normal Ethereum traffic (`packages/wallet/src/mcp/wallet.ts`, `packages/wallet/src/shielded/tor.ts`, `packages/wallet/src/mcp/egress.ts`). | No 0x linkage by design for Waku-broadcast Railgun txs; Waku carries broadcaster protocol traffic, not the user's 0x as sender. | POI/Railgun infra sees data required by Railgun/POI protocol and on-chain txs; details depend on backend/protocol. | If included in a zkAPI task/context/provider turn, yes. | x402 requirements/settlement may include payee address, token asset, amount, chain, EIP-712 domain; on-chain settlement is public. | Egress logs record host/purpose/status/detail, not full URLs with credentials; wallet egress is hash-chained (`packages/wallet/src/mcp/egress.ts`, `packages/wallet/src/shielded/tor.ts`). |
| **Railgun 0zk addresses / shielded recipient identity** | Visible locally in approval/CLI flows; terminal approval shows full 0zk addresses. | Can appear if user/model includes them in conversation/tool results. | Can appear in screened tool state unless removed by future rules; current scrub targets obvious secrets, not 0zk addresses. `zkapi_delegate` blocks 0zk addresses in task/context (`packages/zkapi/src/guard.ts`). | Shielded txs go on-chain, but sender/recipient privacy properties depend on Railgun; public chain still sees contract interactions. | Waku peers see IP, not 0x; they do not need the user's public wallet address. | Railgun/POI nodes participate in shielded/proof flows as required by the protocol. | Blocked from `zkapi_delegate` task/context by the guard; otherwise only if user places it in a normal provider conversation. | Not normally part of x402. | Avoid putting raw secrets/0zk in logs; audit design is redacted/best-effort. |
| **Private keys, mnemonics, API keys, approval tokens** | Kept in local wallet/keystore/state files with restrictive permissions; user types/imports secrets into terminal flows, not Pi chat. | **Should not be sent.** Do not paste secrets into chat. | **Scrubbed before Decision Hook sends it.** `scrubSecrets` redacts secret-like keys/values, PEM private keys, common API tokens, 64-hex secrets, and BIP39 mnemonics before requests (`packages/decision-hook/src/scrub.ts`, `packages/decision-hook/src/config.ts`). | No, never sent as RPC data by design. | No. | No. | `zkapi_delegate` blocks obvious secrets/private keys/labelled recovery phrases/0zk in task/context (`packages/zkapi/src/guard.ts`). Provider turns still depend on user not putting secrets in chat. | No. x402 signs EIP-3009 authorization, not raw private keys. | Audit/log code avoids secrets; wallet audit has secret-pattern checks and egress URLs are reduced to host (`packages/wallet/src/mcp/audit.ts`, `packages/wallet/src/mcp/egress.ts`). |
| **Contact names and notes** | Stored locally in contactbook (`CONTACTBOOK_FILE`, default `~/.pi/contactbook/contacts.json`). | **Yes, in plain text** when exposed through contact resolution/listing/tool results or user messages. | **Yes, can reach the decision model.** Decision Hook reads contactbook to enrich `to/from/recipient` with contact names so the decision model can judge intent; tool outputs from untrusted-output tools may also be screened (`packages/decision-hook/src/contacts.ts`, `packages/decision-hook/src/guard.ts`, `packages/decision-hook/src/codemode.ts`). | No direct RPC field; addresses may be sent. | No. | No. | Only if included in zkAPI task/context/provider conversation. | No, unless user includes them in request content. | Not intentionally written as raw prompt content in audit blocks. |
| **Signed wallet policy, caps, allowlists, session/delegation state** | Stored locally (`~/.pi/wallet/policy.json`, policy key, automations state). Human signs policy; agent cannot sign policy. | May appear if user asks to inspect or tool output includes it. | May appear indirectly in screened tool outputs/state when relevant. | No, policy is local; on-chain txs reflect executed actions, not the policy file. | No. | No. | Only if included in provider conversation/task. | No. | Audit may record policy hash/decision metadata (`packages/wallet/src/mcp/audit.ts`). |
| **IP address / network metadata** | Local network stack sees it. | **Yes, provider sees source IP/connection metadata** as with any HTTPS API call, unless routed through Tor/VPN at a lower layer. | **OpenRouter sees IP/connection metadata** when Decision Hook goes directly to OpenRouter. With `DECISION_HOOK_VIA_ZKAPI=1`, Decision Hook goes to local `zkapi-clientd`, which talks to the operator/gateway over the configured public HTTPS/Tor path as designed; OpenRouter sees operator-side traffic. | **RPC provider sees IP/connection metadata** unless Tor is enabled. `WALLET_TOR=1`/`/tor on` routes wallet and Pi LLM/Decision Hook fetch traffic through SOCKS5; loopback stays direct; dead proxy fails closed (`packages/wallet/src/shielded/tor.ts`, `README.md`). | **Yes. Waku peers see your IP address, not your 0x.** Waku is direct libp2p; while Tor routes RPC, Waku is refused unless `WALLET_SIGNER_WAKU_DIRECT=1` (`packages/wallet/src/shielded/config.ts`, `packages/wallet/src/shielded/wallet/broadcaster.ts`). | POI/Railgun endpoints see IP/connection metadata unless routed by the process Tor hooks; Railgun-related HTTP/fetch/ethers calls go through installed Tor routing where applicable. | Operator sees client connections to its public gateway; OpenRouter sees operator outbound. zkAPI clientd uses Tor for its remote calls as configured. | Seller/facilitator endpoints see requester IP/connection metadata unless separately proxied. | Egress rows record destination host and `via tor/direct`, not user IP. |
| **Transaction intent before signing (recipient, amount, token, calldata summary)** | Shown in approval modal/card; user confirms/denies. | Often visible because the model proposed it and receives tool results. | Visible to the decision model when tool calls/results/replies are screened. | Only after broadcast/submission; RPC sees submitted tx/request. | For Waku broadcast, broadcaster sees tx payload needed to broadcast; no public-wallet 0x sender linkage in that mode. | Depends on Railgun/proof flow. | Visible if it appears in zkAPI provider turn or delegated task. | For x402, seller gets HTTP request; facilitator/chain see payment authorization/settlement details. | Approval/audit logs record structured metadata, hashes/decisions; memo excluded from audit entry (`packages/wallet/src/mcp/audit.ts`). |
| **On-chain transaction data** | Visible locally and in explorers. | Not unless fetched into conversation. | Not unless fetched/screened. | **Public.** Anyone on-chain/RPC/explorer can see public tx data. | Broadcasters relay on-chain txs. | On-chain/public by nature. | Not unless included in conversation/task. | x402 settlement transactions are public on-chain. | Tx hash/outcome may be audited locally. |
| **x402 payment request details** | Visible locally in tool output/approval. The seller's payout 0x address is shown **only on the human approval card**; tool output, stored requests, the audit log and the ledger carry `seller:<hash>` instead (`packages/wallet/src/mcp/agent/x402.ts`, `hideSeller`). | Price, asset and resource are visible in tool results; the seller's 0x address is not (replaced by `seller:<hash>`). | Visible if screened, without the seller's 0x address. | If paid on-chain, settlement is public. | N/A unless shielded/broadcast path is involved. | N/A. | Only if sent through zkAPI conversation/task. | **Seller sees the HTTP request to the resource.** Facilitator/verifier/chain see the payment requirement and settlement data needed for x402; exact EVM flow uses EIP-3009 authorization (`packages/wallet/src/mcp/agent/x402.ts`). | Wallet egress/audit may record hosts/purposes/statuses. |
| **zkAPI delegation task/context** | Visible locally in chat/tool call and confirmation. | Not sent to the normal Pi provider as a provider request by the zkAPI delegate path itself; it goes through `zkapi-clientd`. | Normal Decision Hook screening may inspect the tool call before execution, depending on tool policy; Decision Hook itself can also run through zkAPI when `DECISION_HOOK_VIA_ZKAPI=1`. | No. | No. | No. | **Yes. The provider reads task/context in plain text.** Guard blocks obvious secrets, 0zk, PEM keys, labelled recovery phrases; it does not claim to remove all PII. Egress rows log destination, model, cap, status, tokens/cost, never text (`packages/zkapi/src/guard.ts`, `packages/zkapi/src/audit-sink.ts`, `docs/zkapi-operations.md`). | No. | Local egress/audit rows keep metadata only. |
| **Audit and egress logs** | Stored locally. Egress log is hash-chained JSONL; audit is local JSONL. | No, unless user pastes them. | No, unless screened as tool output/file content. | No. | No. | No. | No, unless user pastes them. | No. | **Local only by design.** `[egress]`/`[decision-hook]` blocks are shown/exported but filtered from LLM context (`packages/audit/index.ts`, `packages/wallet/src/mcp/egress.ts`, `packages/wallet/src/mcp/audit.ts`). |

## Key observations

### 1. The LLM and the decision model can see addresses and contact names in plain text

This is the main residual privacy gap called out by the evaluation criterion.

- **LLM provider:** normal Pi operation sends conversation and tool results to
  the selected model provider. If a tool result contains an address, ENS, token
  amount, or contact name, the provider can see it. The audit extension records
  provider request/response metadata, but does not remove content from the
  provider request itself (`packages/audit/index.ts`).
- **Optional local model:** `make llm-up` registers a TurboQuant llama.cpp
  server on `127.0.0.1`. Selecting it in `/model` keeps ordinary model
  inference on this machine, but any local process can reach its
  unauthenticated API. It does not stop Decision Hook, zkAPI, wallet RPC
  or other enabled services from sending their own data off-device.
- **Decision Hook:** Decision Hook builds a structured state object for the decision model and sends it
  to OpenRouter Decisions API, or to local `zkapi-clientd /v1/decisions` when
  `DECISION_HOOK_VIA_ZKAPI=1` (`packages/decision-hook/src/client.ts`,
  `packages/decision-hook/src/zkapi-route.ts`). Before sending, `scrubSecrets`
  redacts obvious secrets (API keys, PEM private keys, 64-hex secrets, BIP39
  mnemonics, secret-named fields). It does **not** redact ordinary 40-byte EVM
  addresses or contact names (`packages/decision-hook/src/scrub.ts`,
  `packages/decision-hook/src/config.ts`).
- **Contact enrichment:** Decision Hook intentionally resolves `to`/`from`/`recipient`
  addresses to contact names and adds `*_name` fields so the decision model can judge requests
  like "pay all of my contacts" (`packages/decision-hook/src/contacts.ts`,
  `packages/decision-hook/src/guard.ts`). This improves safety/intent checking but
  increases name exposure to the decision model.

### 2. Secrets have stronger controls than ordinary PII

- Private keys are read from local files/env by the wallet process; key files
  are permission-checked (`packages/wallet/src/mcp/config.ts`).
- Decision Hook scrubs secret-looking values before decision-model requests
  (`packages/decision-hook/src/scrub.ts`).
- zkAPI delegation validation blocks obvious secrets, PEM private keys, Railgun
  `0zk` addresses, and labelled recovery phrases in task/context
  (`packages/zkapi/src/guard.ts`).
- Audit/egress infrastructure is designed not to log raw secrets/URLs with
  credentials, and egress rows are filtered out of LLM context
  (`packages/audit/index.ts`, `packages/wallet/src/mcp/egress.ts`).

These controls do **not** mean all sensitive personal data is redacted. Payment
purpose, names, addresses, and other contextual PII can still reach model
providers unless the user avoids sharing them.

### 3. Tor protects IP metadata, not prompt content

- `WALLET_TOR=1` / `/tor on` routes wallet traffic and Pi LLM/Decision Hook fetch traffic
  through SOCKS5. Loopback stays direct; a dead proxy fails closed
  (`packages/wallet/src/shielded/tor.ts`, `README.md`).
- SOCKS connectivity alone is not proof of a Tor exit. Wallet status and
  egress distinguish an unverified proxy from a confirmed exit. In Tor mode
  the shielded signer checks the installed endpoint before proving and again
  before broadcast; checker failure blocks signing rather than enabling direct
  traffic. The checker sees the proxy exit, not the payment contents.
- Tor does **not** hide the content sent to the LLM provider, the decision model on OpenRouter,
  RPC provider, or x402 endpoint.
- Waku is an explicit exception: it uses direct libp2p connections and can
  reveal the user's IP to Waku peers. With Tor on, Waku is refused unless
  `WALLET_SIGNER_WAKU_DIRECT=1` is set (`packages/wallet/src/shielded/config.ts`,
  `packages/wallet/src/shielded/wallet/broadcaster.ts`).

### 4. Public chain data is public

Addresses, token transfers, contract calls, calldata, and settlement events sent
to a public chain are visible to RPC providers, broadcasters, and anyone
inspecting the chain. Railgun/Waku reduce some linkability, but they do not make
ordinary public Ethereum transactions private.

### 5. Audit visibility is local-first

- `[egress]` rows record destination, purpose, bytes/status/detail, and are
  hash-chained in the wallet egress log.
- `[decision-hook]` rows record stage, subject, outcome, reason.
- Audit blocks are rendered in chat/export but stripped from LLM context by the
  audit filter. This prevents the model from reading its own audit metadata as
  instructions, but it does not change what was already sent to external
  providers (`packages/audit/index.ts`).

## External endpoints / actors

| Actor | When reached | Data seen | Main controls |
|---|---|---|---|
| Pi LLM provider | Normal chat/model calls | Conversation, tool calls/results, model metadata | User discipline; no secrets in chat; audit excludes audit blocks from context but not provider request content |
| OpenRouter Decisions API | Decision Hook screening, when not using zkAPI route | Scrubbed Decision Hook state/questions, model/auth headers, IP metadata | `scrubSecrets`, narrow state builders, timeouts/fail-closed behavior, optional Tor for fetch |
| zkapi-clientd local daemon | zkAPI chat/delegate/Decision Hook-via-zkAPI | Task/context or provider turn payload on loopback, profile/auth config | Loopback only, profile checks, budget/confirm guard, fail closed when unavailable |
| zkAPI operator gateway/serverd/indexer | When using zkAPI | Delegated task/provider payload as routed by clientd; operator infra metadata | Own operator, HTTPS/Tor path, no task text in local egress rows, secret/0zk guard for delegation args |
| OpenRouter model API (via zkAPI) | zkAPI provider turns and delegations | Plain-text task/conversation sent for inference | Private note payment/unlinkable keys at zkAPI layer; content is still plaintext to provider |
| Ethereum RPC provider (default: Alchemy, using **the team's own API key**, `packages/wallet/src/chains.ts`) | Wallet reads/sends, shielded flows, simulations, receipts | Public addresses, txs, calldata, chain queries, IP metadata; the key owner (the team) sees request metadata for that key | Replace with `/networks` or `make demo RPC=<url>` (any RPC or your own node); Tor option; local signing/approval; egress logging |
| Waku broadcasters / peers | `WALLET_SIGNER_BROADCAST=waku` | Broadcast payload needed for Railgun tx relay; peer IP visibility | No 0x sender linkage; explicit Waku-direct disclosure; no fallback to self-sign |
| Railgun POI / Railgun infra | Shielded operations | Protocol-required proof/sync data | Real POI default; Tor/process routing for HTTP(S) where applicable; Waku caveat |
| x402 resource server | `wallet_x402_*` / paid API calls | Requested URL/path, HTTP request, payment response | HTTPS required except localhost; **egress gate**: a human window before contacting a new host, and always when the URL/body carries a saved contact's address, this wallet's address or an encoded blob (`packages/wallet/src/mcp/agent/egress-gate.ts`); Decision Hook applies the same deterministic check to web fetch/search tools (`packages/decision-hook/src/egress.ts`); domain/amount/policy checks before signing |
| x402 facilitator / token chain contracts | After x402 payment authorization | EIP-3009 authorization/settlement details, on-chain transfer | One approval window, no automatic retry, policy/threat checks |

## Code references

- Decision Hook: `packages/decision-hook/src/guard.ts`, `packages/decision-hook/src/client.ts`,
  `packages/decision-hook/src/scrub.ts`, `packages/decision-hook/src/config.ts`,
  `packages/decision-hook/src/contacts.ts`, `packages/decision-hook/src/zkapi-route.ts`
- Audit/egress: `packages/audit/index.ts`, `packages/audit/types.ts`,
  `packages/wallet/src/mcp/egress.ts`, `packages/wallet/src/mcp/audit.ts`
- Tor/network routing: `packages/wallet/src/shielded/tor.ts`,
  `packages/wallet/src/shielded/config.ts`
- Waku/broadcast: `packages/wallet/src/shielded/wallet/broadcaster.ts`
- x402: `packages/wallet/src/mcp/agent/x402.ts`
- zkAPI: `docs/zkapi-operations.md`, `packages/zkapi/src/guard.ts`,
  `packages/zkapi/src/provider.ts`, `packages/zkapi/src/audit-sink.ts`,
  `packages/zkapi/src/pricing.ts`
- User-facing docs: `README.md`, `AGENTS.md`
