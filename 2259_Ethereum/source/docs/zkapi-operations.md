# zkapi — private, unlinkable paid AI calls from Pi

The design, protocol, privacy and trust analysis are in [`docs/zkapi.md`](zkapi.md); this page is the operations runbook.

Pi gets one paid tool, `zkapi_delegate`: one hard, self-contained task sent to
a frontier model on OpenRouter. Each call is paid from a private zkAPI note
holding Sepolia test ETH, through a fresh unlinkable credential and a fresh Tor
identity. We run the whole zkAPI stack ourselves ("option A"): our own vault on
Sepolia and our own operator, which pays OpenRouter in real dollars from its
management key.

```
 Pi ──MCP──► zkapi-clientd mcp ─► zkapi-clientd serve ── Tor ──► https://<public name> ─► gateway 127.0.0.1:8480
  │  zkapi_delegate               127.0.0.1:8787  │                (tunnel / reverse proxy)   ├─ /health /v2/* ─► zkapi serverd :3000 ─► openrouter.ai/api/v1/keys
  │  zkapi_list_models            + zkapi-walletd │                                           └─ /v1/tree/*    ─► zkapi-indexerd :3001
  │                                               └── Tor ──► openrouter.ai/api/v1/chat/completions (child key)
  └─ /zkapi fund ─► pi-wallet unshield (Railgun, Waku broadcaster) ─► clientd funding address ─► note deposit
                                                     Sepolia: ZkApiVault + Groth16ProofAdapter (+ OA's Poseidon)
```

This directory holds the Pi side (the spending guard, `/zkapi`, audit rows)
and the operator scripts. The protocol itself is OA's zkAPI source (`zkapi/`), which is
never modified: the client is built from a patched scratch copy.

## Quick reference (start here)

The same list, in the terminal: `pi-wallet help zkapi` (or `npx pi-wallet help zkapi`).

### Our deployment

| what | value |
|---|---|
| Network | Sepolia (chain 11155111) |
| Vault | `0x4F711A7C11b451aBe17fC66Ba037DD5d9159d421` ([Etherscan](https://sepolia.etherscan.io/address/0x4F711A7C11b451aBe17fC66Ba037DD5d9159d421)) |
| Proof adapter (Groth16) | `0xe7D25f649B2AF0C8CD1A6450A0f6173Afc545f98` |
| Poseidon (OA's, reused) | `0xaf1E931fd4a5755AA7aca654530bEAEEc882079B` |
| Deployed at block | 12,242,233 (finalized), deployment `zkapi-native-eth-sepolia-pi-20261130` |
| Operator | Civo VM `civo@zkapi.team-2259.xyz`, Ubuntu 24.04: `https://zkapi.team-2259.xyz` (Caddy + systemd `zkapi-server`, `zkapi-indexer`) |
| Access | shared testnet password required (ask the owner) |
| Public client profile | `packages/zkapi/deployments/sepolia-pi.json` (no secrets) |
| Proof setup | `dev` (single-party, test only) |

### Every day

```bash
make demo                  # Pi with zkAPI; no tunnel needed (the operator is on Civo)
make zkapi-status          # your client + the operator + note balance + password on?
make zkapi-cloud-status    # the VM's services and its public /health
```

In Pi:

| type | does |
|---|---|
| `/zkapi status` | operator, client, note balance, budget |
| `/zkapi budget 0.10` | this session's budget (cheap models: hundreds of calls) |
| `/login` → **zkAPI** | the whole chat through zkAPI (`packages/zkapi/deepseek/deepseek-v4-flash`) |
| `/zkapi use [model]` | switch to a zkAPI model again |
| `/model` → Claude | back to normal; new sessions start there |
| "use zkAPI to ask a stronger model: …" | one hard question via `zkapi_delegate` |
| `/zkapi fund 0.005` · `/zkapi withdraw 0x…` | top up the note / take it back |
| `/export` | `[egress]` rows: model, tokens, cost, never text |

Speed: about 1 minute for the first call after a key change (payment proof +
Tor), then ~10 s for 5 minutes. Decision Hook checks go through zkAPI too
(footer `Decision Hook ✓ (zkAPI)`).

### Owner tasks

```bash
make zkapi-cloud HOST=civo@zkapi.team-2259.xyz DOMAIN=zkapi.team-2259.xyz   # update the VM (binaries, config; it keeps its data)
make zkapi-password-show                  # the password, to give teammates/judges privately
make zkapi-password ROTATE=1              # new password, then make zkapi-cloud ... again
ssh civo@zkapi.team-2259.xyz 'sudo journalctl -u zkapi-server -n 50'   # server log on the VM
```

Keep the OpenRouter credit at $5–10: it is the most anyone can spend.

### Someone else (teammate, judge)

```bash
git pull && make demo     # answers "y" to "Set up zkAPI now?" once: builds the client,
                          # creates their zkAPI wallet, asks for the password, then opens Pi
# then in Pi: /zkapi fund 0.005, and /login → zkAPI
```

`make demo` asks only on a machine where zkAPI is not set up, in a terminal,
and only until they answer (a "no" is remembered in
`~/.pi/wallet/zkapi/join-declined`). `make demo ZKAPI_JOIN=1` sets it up
without asking, `ZKAPI_JOIN=0` never asks, `make zkapi-join` does the setup
on its own.

Start with the [demo prerequisites](../README.md#install-prerequisites).
Building the zkAPI client also needs [Go 1.25 or newer](https://go.dev/dl/)
and [rustup](https://rustup.rs/) with `cargo` on `PATH` (it selects the
toolchain pinned in `zkapi/rust-toolchain.toml`). Install CMake, pkg-config
and the OpenSSL development libraries:

```bash
# Ubuntu
sudo apt install cmake pkg-config libssl-dev
# macOS
brew install cmake pkg-config openssl@3
```

Tor must be listening on `127.0.0.1:9050`. The operator password is required to
join; Sepolia test ETH is needed to fund the note before making paid requests.

### When something is wrong

| symptom | fix |
|---|---|
| `companion_request_failed` | `make zkapi-status`: is the operator reachable? `make zkapi-cloud-status` for the VM |
| `/health` unreachable directly, 200 "through Tor" | normal on networks that block the operator's address (office firewall); the client uses Tor |
| `zkAPI guard: … budget` | `/zkapi budget <usd>`; a model without a price in `models.txt` counts as $1 |
| a call waits ~5 min, then times out | the previous key is still settling; retry once after a minute |
| what did the client do? | `~/.pi/wallet/zkapi/operator/logs/clientd.log` |

### Where things live (never in git)

| path | |
|---|---|
| `~/.pi/wallet/zkapi/client/` | your zkAPI wallet (`zkapi-clientd --config-dir`), `sepolia-password` |
| `~/.pi/wallet/zkapi/models.txt` | allowed models + prices (template: `packages/zkapi/models.example.txt`) |
| `~/.pi/wallet/zkapi/operator/` | `remote.json` (cloud operator URL), deployer key, seeds, management key, testnet password, logs |
| VM `/etc/zkapi/` | the operator's secrets (root, 0600); `/var/lib/zkapi/` its database |

## What runs where

| piece | what | where |
|---|---|---|
| `zkapi_delegate`, `zkapi_list_models` | zkapi-clientd's own MCP adapter (`zkapi-clientd mcp`) | registered by this plugin from `PI_ZKAPI_MCP`, which `make demo` (zkAPI on by default) writes to `env.sh`, so it works with Pi started in `~` (`packages/zkapi/src/mcp-server.ts`) |
| spending guard | `packages/zkapi/src/guard.ts` on Pi's `tool_call` | this plugin |
| `/zkapi` | status, fund, withdraw, models, budget | this plugin |
| zkAPI provider | `/login` → zkAPI, `/model` → `· zkAPI` models; whole turns through clientd | `packages/zkapi/src/provider.ts` |
| `[egress]` rows | one per delegation: destination, model, cap, status, tokens; never text | `packages/zkapi/src/audit-sink.ts` → `packages/audit/` |
| contracts | vault + proof adapter, dev proving setup | Sepolia, `packages/zkapi/scripts/deploy.mjs` |
| operator | indexer, serverd, gateway, and `zkapi-clientd serve` | this laptop, `packages/zkapi/scripts/operator.mjs` |
| client build | clientd with our manifest | `packages/zkapi/scripts/build-client.sh` → `~/.pi/wallet/zkapi/bin` |

## The spending guard

clientd's adapter has no budget, so every `zkapi_delegate` call first passes
`decideDelegation` (`packages/zkapi/src/guard.ts`). It is blocked when:

- the arguments are malformed: only `task` (≤ 32 KiB), `context` (≤ 192 KiB),
  `model`, `max_output_tokens` (1–32768) and `reasoning_effort` (`low`,
  `medium`, `high`) are accepted, as the daemon does; or the text holds an API
  key, a PEM private key, a Railgun 0zk address or a labelled recovery phrase;
- the client profile is missing or not on `tor://` routing;
- `zkapi-clientd serve` is unreachable or answers garbage (fail closed);
- the model is not in the daemon's catalog, or `:online`;
- the session budget cannot cover the call's worst case;
- that worst case is above the confirm threshold and the user declines, or
  there is no UI to ask.

The daemon reports no price: its catalog has only a coarse per-call cap ($1.00
even for a model that costs a few hundredths of a cent), and a delegation
result has no cost. So each call is charged its **worst case** when it is
allowed (`packages/zkapi/src/pricing.ts`): all input (~3 bytes per token, plus 1,000 tokens of
overhead) at the model's input price and the whole `max_output_tokens`
(default 4096) at its output price, plus 25%, never more than the cap. The
prices come from `models.txt`. A model without a price there is charged its
cap, so a budget under $1 blocks it. The charge is refunded only when the
daemon refused the call before sending it (`delegation_requires_tor`,
`model_not_found`, "Nothing was spent", …). Timeouts and other errors may have
been charged, so they stay spent.

Example: a 300-byte question with `max_output_tokens: 512` on
deepseek-v4-flash is charged about $0.0003 against the budget, and really
costs about $0.00001.

| env | default | |
|---|---|---|
| `ZKAPI_SESSION_BUDGET_USD` | `1` | per Pi session; `/zkapi budget <usd>` changes it for the session |
| `ZKAPI_CONFIRM_ABOVE_USD` | `0.25` | per-call worst case above which the user confirms (delegations) |
| `ZKAPI_MAX_FUND_ETH` | `0.1` | largest `/zkapi fund` amount (typo guard) |
| `ZKAPI_HOME` | `~/.pi/wallet/zkapi` | state directory |
| `ZKAPI_CLIENT_DIR`, `ZKAPI_CLIENTD_BIN` | `$ZKAPI_HOME/client`, `$ZKAPI_HOME/bin/zkapi-clientd` | |
| `ZKAPI_SERVER_URL`, `ZKAPI_INDEXER_URL` | `http://127.0.0.1:3000`, `:3001` | for `/zkapi status` |

### Cheap models only

`$ZKAPI_HOME/models.txt` (or `ZKAPI_ALLOWED_MODELS`, comma separated) lists
the only models `zkapi_delegate` and the zkAPI provider may use. The guard
blocks every other model, and calls without `model` when clientd's default
model is not on the list. One model per line, `#` comments, with its
OpenRouter prices in USD per million tokens and `R` for a reasoning model:

```
deepseek/deepseek-v4-flash   0.09  0.18      # default
openai/gpt-5-mini            0.25  2.00   R
```

A new Pi session picks up changes. Prices always come from this file, even
when `ZKAPI_ALLOWED_MODELS` sets the list. Without the file, any catalog model
is allowed and each call is charged its cap. `/zkapi models` shows the allowed
ones with their prices.
Set clientd's default to one of them (stop serve first):
`zkapi-clientd --config-dir ~/.pi/wallet/zkapi/client config --model deepseek/deepseek-v4-flash`.

A typical delegation (~3,000 tokens in, ~1,500 out) costs about $0.0003–0.0009
on deepseek-v4-flash, qwen3.7-flash, gpt-oss-120b or gemini-2.5-flash-lite,
against $0.019 on gpt-5.1 and $0.03 on claude-sonnet-4.5 (OpenRouter prices,
2026-11-30). Reasoning models also bill their hidden thinking as output.

clientd's reviewed per-call caps are $1, $2, $3, $4.50 and $6. They still
bound every call (the key clientd mints cannot spend more), but with prices in
`models.txt` the budget counts each call's worst case instead, so a $0.10
budget covers hundreds of cheap calls.

## zkAPI as a Pi provider (/login, /model)

zkAPI is also a model provider in Pi, next to Anthropic or Codex
(`packages/zkapi/src/provider.ts`). Then the whole conversation runs through zkAPI, not only
single delegated tasks:

1. `/login` → **zkAPI (private, paid from your Sepolia note)**. It checks that
   the client profile exists, is on Tor routing and that `zkapi-clientd serve`
   answers. It stores no secret (a placeholder credential), because clientd
   needs no API key on loopback. Pi remembers the login across sessions.
2. The session then switches to the zkAPI default model
   (`packages/zkapi/deepseek/deepseek-v4-flash`) by itself; Pi's own `/login` only
   saves credentials. Later, `/zkapi use [model]` or `/model` → a `… · zkAPI`
   model switches to zkAPI again (the models of `models.txt`, priced from it,
   so Pi shows real costs). `/model` → any other model switches back.
3. Chat as usual. Each turn goes to `http://127.0.0.1:8787/v1` (clientd's
   OpenAI-compatible API), which pays for it from the note with an unlinkable
   key, over Tor.

The switch applies to the current session only: new sessions start on your
usual default model (for example Claude) until you choose zkAPI again. To
start Pi on zkAPI directly: `make demo TEST_MODEL=packages/zkapi/deepseek/deepseek-v4-flash`.

Every turn first reserves its worst case (the whole request in, the full
output allowance out, +25%) against the same session budget as
`zkapi_delegate`. A turn that does not fit is refused before anything is sent,
with a message saying how to raise the budget. When the turn ends, its real
cost replaces the reservation. A failed turn keeps its reservation, because it
may have been charged. Each turn adds an `[egress]` row (model, tokens, cost;
never text). Turns are refused when the model is not in `models.txt`, the
profile is not on Tor, or serve is down.

Things to know:

- **Speed**: a request that needs a new key takes about 1 minute (a payment
  proof plus Tor). clientd reuses a key for 5 minutes
  (`key_reuse_window_seconds 300`, the most clientd allows), so later turns
  in that window take seconds; then one slow request mints the next key.
- **Pi's `[decision-hook]` guard goes through zkAPI too** with
  `make demo` (next section).
- The provider sees the conversation as you send it; zkAPI hides who pays,
  not what the turn says. No session-affinity header is sent, so the provider
  gets no stable session ID across the unlinkable keys.

## Decision Hook through zkAPI

Decision Hook asks its decision model (any model on OpenRouter's Decisions API) about
every tool call, tool result and reply. With `make demo` (zkAPI is on by default) those
requests go to the local zkapi-clientd instead of openrouter.ai
(`DECISION_HOOK_VIA_ZKAPI=1`, `packages/decision-hook/src/zkapi-route.ts`):

```
Decision Hook ──POST /v1/decisions──► zkapi-clientd (127.0.0.1:8787) ──zkAPI key, Tor──► openrouter.ai/api/alpha/decisions
```

- Paid from the private note with a zkAPI key; your OpenRouter account and
  key are not used and never sent to clientd. The footer shows
  `Decision Hook ✓ (zkAPI)`, and `[egress]` rows show the zkAPI route over Tor.
- clientd has no Decisions route of its own: patch 9 of our client build adds
  `POST /v1/decisions` (`packages/zkapi/scripts/clientd/`), priced at the smallest reviewed Decisions
  budget cap ($1).
- Speed: the first check after a key rotation takes ~75 s (Decision Hook allows
  180 s, `DECISION_HOOK_ZKAPI_TIMEOUT_MS`), the following ones ~10 s while the key
  is reused (5 minutes). Without reuse every check would take ~1.5 minutes.
- When clientd is not set up or not on Tor, Decision Hook shows itself
  disconnected and tool calls ask for approval, as without a key. It never
  falls back to your OpenRouter key.
- `make demo DECISION_HOOK_ZKAPI=0` keeps Decision Hook on your own OpenRouter key. Without a
  client profile it stays there anyway.

## /zkapi

```
/zkapi [status]            server, indexer, clientd, note balance, funding address, budget
/zkapi fund <eth>          Railgun unshield of native ETH to the clientd funding address
/zkapi fund <eth> --public public transfer instead (links your 0x to the deposit)
/zkapi withdraw [0x…]      quote the note withdrawal → you approve → clientd sends it
/zkapi models              model IDs and per-call caps (free)
/zkapi budget [usd]        show or set this session's budget
/zkapi use [model]         switch this session to a zkAPI model (after /login → zkAPI)
```

`fund` reads the funding address from clientd's read-only status, asks you to
confirm, and then hands the agent one fixed instruction: call pi-wallet's
`unshield` (`token` ETH, the amount, that recipient). The wallet's signed
policy and its approval prompt decide, as for every payment. With `--public`
the instruction is `prepare_payment`, with the memo "zkAPI note funding (your
local zkapi-clientd)". The agent is told never to switch to public on its own.
`serve` deposits what reaches the funding address into the note.

`withdraw` runs `zkapi-clientd withdraw --to <0x>`, shows you the quote,
and only after you approve runs `--approve <that quote ID>`. A quote that
expired meanwhile is fetched again once and shown again.

## Setup (one time)

Order: build → deploy → public URL → profiles → client → operator → Pi.

```bash
# 1. Operator binaries (Rust, dev proving setup).
make zkapi-build

# 2. Deployer key (D1): a fresh key funded with ~0.5 Sepolia ETH. It becomes
#    the vault owner and treasury.
install -d -m 700 ~/.pi/wallet/zkapi/operator
(umask 077; read -rsp "Deployer private key: " K; echo; \
 printf '%s' "$K" > ~/.pi/wallet/zkapi/operator/deployer.key; unset K)

# 3. Contracts: ~45M gas (no paymaster, OA's Poseidon reused). Generates the
#    signing seeds, deploys, finalizes after 12 confirmations.
make zkapi-deploy

# 4. Public URL (see below), then the profiles and the client build.
make zkapi-deploy ZKAPI_PUBLIC_URL=https://zkapi.example.org
make zkapi-build

# 5. OpenRouter management key (kept off the chat; keep the account's credit at $5–10).
(umask 077; read -rsp "OpenRouter management key: " K; echo; \
 printf '%s' "$K" > ~/.pi/wallet/zkapi/operator/openrouter-management.key; unset K)

# 6. Operator up, then the client: its setup checks GET /v2/auth on the
#    server through the public URL, so the server must already answer.
make zkapi-up                       # indexer, server, gateway (and clientd serve once configured)
make zkapi-client-config            # interactive wallet setup, then tor://, no web search, 5-minute key reuse
make zkapi-up                       # again: starts zkapi-clientd serve
make zkapi-status
make demo                           # Pi with zkAPI (on by default; ZKAPI=0 turns it off)
```

`make zkapi-down` stops everything. `RPC=<url>` on any target picks the Sepolia
RPC; otherwise the wallet's `/networks` entry, then the repository default.

The indexer reads vault events with `eth_getLogs` over 1000 blocks, and free
RPC tiers refuse that (Alchemy allows 10 blocks, dRPC 100). `make zkapi-up`
checks first and stops with a message. Give the indexer its own RPC once (it
only reads public vault events; the choice is remembered in
`operator/indexer-rpc.txt`):

```bash
make zkapi-up INDEXER_RPC=https://ethereum-sepolia-rpc.publicnode.com
```

`zkapi-clientd serve` runs under a small supervisor that restarts it: serve
exits when one wallet RPC call through Tor takes over 20 s. To change the
client's settings, stop it first (`make zkapi-down`), then for example
`zkapi-clientd --config-dir ~/.pi/wallet/zkapi/client config --model
deepseek/deepseek-v4-flash` (the default model: calls without `model` use it,
and the guard blocks them when none is set).

## The shared testnet password

The vault takes Sepolia test ETH, which anyone gets free from a faucet, but
the operator pays OpenRouter in real dollars. Without a gate, anyone who knew
the operator URL could build a client (`zkapi/` is public), deposit faucet
ETH and spend our OpenRouter credit (any model, up to the $1 per-call cap).
The contract itself reveals nothing: no key or seed is ever on chain, and the
URL is not either.

So the operator requires a shared password, as OA's own Sepolia server does
(serverd's `ZKAPI_TESTNET_PASSWORD`, header `x-zkapi-testnet-password`; every
protocol request without it gets 401):

```bash
make zkapi-password            # creates it (operator/testnet-password, 0600), saves it for our client, restarts
make zkapi-password ROTATE=1   # a new one (give it out again)
make zkapi-password-show       # prints it, to hand privately to the people you let in
```

- It is generated (32 random bytes), never typed or put on a command line,
  and reaches serverd through its environment (on a VM: a systemd credential;
  run `make zkapi-cloud` again after creating or rotating it).
- Our client reads its copy from `client/sepolia-password` (0600). Others
  enter it when `make zkapi-join` runs the wallet setup; after a rotation,
  `zkapi-clientd --config-dir ~/.pi/wallet/zkapi/client config` → "Set
  Sepolia password".
- `make zkapi-status` shows `testnet password: on`; `/health` reports
  `testnet_password_required: true`.
- The password prompt appears only after clientd reaches the operator, and it
  does so through Tor from the first setup step (`make zkapi-client-config`
  sets `--relay-url tor://127.0.0.1:9050` before setup). If setup ends with
  `could not verify Sepolia access`, the operator was not reached: start Tor
  (`make demo` offers to set it up; otherwise `systemctl status tor`) and run `make zkapi-join` again. On networks that
  intercept TLS (a firewall re-signing certificates), direct HTTPS to the
  operator always fails, so only the Tor route works.
- Setup does not wait for a deposit (build-client.sh patch 10,
  `PI_ZKAPI_DEFER_FUNDING=1`): a user without test ETH still gets through
  `make demo` into Pi. Fund the note later with `/zkapi fund 0.005`;
  `zkapi-clientd serve` opens it when ETH reaches the funding address. Until the
  note has a balance, Decision Hook uses the user's own OpenRouter key (`ZKAPI_NOTE_FUNDED`
  in env.sh).
- A setup that stopped half-way is resumed: the client counts as set up only
  with `client/config.json` plus `client-setup-complete` (written when
  `make zkapi-client-config` succeeds) or a saved `client/sepolia-password`.
  Until then `make demo` offers the setup again instead of skipping it.
- It gates who can buy keys; it is not what makes calls unlinkable (the
  proofs do). Everyone with the password still pays from their own note.
- The OpenRouter credit balance stays the real ceiling: keep it at $5–10.
- The dev proving setup (D4) is the other limit of this test deployment: its
  generator could forge proofs. Production would use mainnet ETH and a
  multi-party setup.

## Run the operator in the cloud (no tunnel, usable by others)

On this laptop the operator only works while the laptop and its tunnel are
up. On a cloud VM it runs all the time at a stable HTTPS address, and anyone
can point their own client at it.

```
Cloud VM (public IP)                          each user's machine
  Caddy :443  <ip>.sslip.io, Let's Encrypt ◄─Tor── zkapi-clientd serve + Pi (make demo)
  zkapi serverd   127.0.0.1:3000 (systemd)          own wallet, own note
  zkapi-indexerd  127.0.0.1:3001 (systemd)
```

A VM has a public IP, so no tunnel is needed anywhere. Caddy gets a free
certificate for `<ip-with-dashes>.sslip.io` (sslip.io resolves that name to
the IP), so no domain is needed either. `DOMAIN=` uses your own (an A record
to the VM's IP); ours is `zkapi.team-2259.xyz`.

**1. Create a VM** (any provider; a free tier is enough: 1 vCPU, 1 GB):
Ubuntu **24.04** x86_64 (the binaries built on this laptop run there as they
are), your SSH public key, and the firewall open for TCP 22, 80 and 443.
Check `ssh ubuntu@<ip>` works without a password.

**2. Move the operator** (one command, from this laptop):

```bash
make zkapi-cloud HOST=ubuntu@<ip>
```

It copies the `zkapi` and `zkapi-indexerd` binaries, the dev proving setup,
`trusted.json`, the signing seeds, the OpenRouter management key and the
billing RPC URL to the VM over SSH (secrets land in `/etc/zkapi`, root 0600,
and reach serverd as systemd credentials, never on a command line; the
deployer key stays here). The first time it also moves `server.db` and the
indexer cursor and stops the local operator for good. It installs Caddy and
two systemd services, waits for `https://<ip>.sslip.io/health`, then turns
this laptop into a client: it rebuilds the client for the new URL, re-pins
it, writes `operator/remote.json` and starts `zkapi-clientd serve`. Stop
cloudflared; `make demo` works as before. Run it again to update the VM
(binaries, configuration; the VM keeps its state). `make zkapi-cloud-status`
shows the services and the public `/health`.

Turn on the shared password first (`make zkapi-password`, previous section);
`make zkapi-cloud` warns when it is off.

**3. Others** commit nothing secret: `make zkapi-cloud` writes
`packages/zkapi/deployments/sepolia-pi.json` (contract addresses, the operator URL, a
public RPC). Commit it. Then anyone with the repository runs:

```bash
make zkapi-join     # builds the client, sets up THEIR wallet (interactive), starts it
make demo           # then in Pi: /zkapi fund 0.005, /login → zkAPI
```

They need Node 22.18+, Go 1.25+, Rust (cargo), Tor on 127.0.0.1:9050 and a
little Sepolia ETH for their note. Their note, wallet and keys are their own;
the operator never sees which note paid for which call.

Notes:

- With remote mode, `make zkapi-up`/`zkapi-down` start and stop only the
  client, and `make zkapi-status` and `/zkapi status` check the cloud
  operator (`/health`, `/indexer/health`).
- To run the operator locally again: stop the VM services, delete
  `operator/remote.json`, then `make zkapi-tunnel URL=…`.
- The OpenRouter management key now lives on the VM. Keep the account's
  credit low ($5–10): that is the most a compromised VM can spend.
- Caddy has no request rate limit (the local gateway had 20 POST/s); the VM
  provider's firewall is the backstop.

## Start everything again (after a reboot or the next day)

Setup is done once. To run it again you need four terminals (or tabs):

```bash
# Terminal 1: the public URL. A Cloudflare quick tunnel needs no account and
# works where Tailscale and ngrok are blocked. Leave it running; it prints
#   https://<four-random-words>.trycloudflare.com
cloudflared tunnel --url http://127.0.0.1:8480

# Terminal 2: Tor must be running (clientd sends everything through it).
systemctl is-active tor || sudo systemctl start tor

# Terminal 2: the operator and the client, under the URL from terminal 1.
# A quick tunnel gets a NEW URL on every start, and the URL is compiled into
# the client. This one command stops everything, writes new profiles (same
# contracts, same client RPC), rebuilds the client, re-pins its profile (only
# the URL/RPC fields may differ), starts everything and prints the status:
make zkapi-tunnel URL=https://<four-random-words>.trycloudflare.com
#   …or, when the URL did not change (tunnel still running):
make zkapi-up

# Check: public /health 200, note balance, "OpenRouter management key: present".
make zkapi-status

# Terminal 3: Pi with the wallet and zkAPI (on by default).
make demo
```

In Pi:

```
/zkapi status           everything up? note balance? budget?
/zkapi budget 0.10      ten cents is plenty with the cheap models
```

Then either ask for a delegation ("Use zkAPI to ask a stronger model: …"),
or use zkAPI as the model: `/login` → zkAPI, then `/model` → a `· zkAPI` model.

When something is wrong:

| symptom | fix |
|---|---|
| `make zkapi-status`: `public … /health` not 200 | cloudflared stopped or its URL changed: restart it and run `make zkapi-tunnel URL=…` |
| `companion_request_failed` on every call | `make zkapi-status` must say `OpenRouter management key: present`, and the key must be a management key (see "Patches", W2 note). Restart with `make zkapi-down && make zkapi-up` after replacing it |
| a call waits ~5 min, then times out | the previous key is still settling; wait a minute, retry once |
| `zkAPI guard: … budget` | `/zkapi budget <usd>`; models without a price in `models.txt` count at $1 |
| indexer `/health 503` for long | `make zkapi-up INDEXER_RPC=https://ethereum-sepolia-rpc.publicnode.com` |
| `zkapi-clientd serve is not answering` | `make zkapi-up`; the log is `~/.pi/wallet/zkapi/operator/logs/clientd.log` |

Stop everything with `make zkapi-down` (and Ctrl+C in the cloudflared
terminal). The note keeps its balance; `/zkapi withdraw 0x…` takes it back.

### Public URL (decision D13)

The client cannot talk to an operator on `http://127.0.0.1`. zkapi-clientd's
HTTP client is HTTPS-only. Its companion's bridge allows only port 443 and
refuses loopback and private addresses. With `tor://` routing, which delegation
requires, the protocol traffic also goes through Tor, and Tor exits cannot
reach your loopback. So the profiles name one public HTTPS origin, as OA's
deployment does: `operator.mjs` runs a gateway on `127.0.0.1:8480` with OA's
nginx routes (`/health`, `/v1/attestation`, `/v2/*` to serverd, `/v1/tree/*`
to the indexer, everything else 404; 1 MiB bodies; POST rate limit).

You put a public HTTPS name in front of that gateway:

- **Cloudflare quick tunnel** (what we use; no account, works behind
  firewalls that block Tailscale and ngrok):
  `cloudflared tunnel --url http://127.0.0.1:8480`. Its URL changes on every
  start; run `make zkapi-tunnel URL=…` each time (see "Start everything
  again").
- A stable hostname, so the client never needs rebuilding: a named Cloudflare
  Tunnel on your own domain (`cloudflared tunnel create zkapi`,
  `cloudflared tunnel route dns zkapi zkapi.<your-domain>`,
  `cloudflared tunnel run --url http://127.0.0.1:8480 zkapi`), or Caddy/nginx
  on a small VM forwarding to it (phase Z9).

The URL is compiled into your client build and pinned by the client.
`make zkapi-tunnel URL=…` rewrites the profiles, rebuilds the client and
re-pins it in one step (it refuses when anything but the URL/RPC fields
changed). The contracts stay the same.

### Patches in our client build

`build-client.sh` copies `zkapi/zkapi-clientd` (and, for the wallet
companion, the Rust workspace) to a scratch directory, patches the copy and
builds it there. Each patch has to match exactly once, or the build stops.

1. The embedded `deployments/sepolia.json` is replaced with our clientd profile.
2. Our deployment ID is added to the display map ("zkAPI (Pi operator)").
3. (No change to the key-source setting in clientd. clientd requires its
   companion to run with `require_oa_org_key_source=true`; see W.)
4. The local funding requests (deposit approve, resume, address status) wait
   10 minutes instead of 75 s, like the quote and withdrawal requests already do.
5. A payment-RPC read that gets no answer (timeout, connection error, non-200)
   is retried up to 3 times. `eth_sendRawTransaction` is never retried.
6. serve's deposit loop prints why a quote refresh or an approval failed,
   using the handler's own sanitized error.
7. A payment quote stays valid 5 minutes instead of 30 s. The nonce, amount and
   fee-ceiling checks against current fees are unchanged.
8. The deployment check's read-only RPC calls retry like 5.
9. The local API gains `POST /v1/decisions` (`packages/zkapi/scripts/clientd/decisions*.go`,
   copied in, with their Go tests run on every build): one OpenRouter
   Decisions request sent with a zkAPI key, like `/v1/chat/completions`, for
   Decision Hook. Browser origins, bodies over 1 MiB and non-JSON are refused
   before anything is paid; unknown errors are never echoed.
W. `zkapi-walletd` is built into `$ZKAPI_HOME/build/rust-target`, accepting
   direct OpenRouter leases from our own serverd. With
   `require_oa_org_key_source=true` it refused every lease whose key source is
   `openrouter`, which is what our serverd mints from our management key.
   OA-org leases keep every check.
   W2. It also hands such a lease to clientd's bridge (`/oa/v1/lease`)
   without OA key evidence. That evidence is signed by OA's own station and
   org keys and checked against OA's verifier, so no other operator can
   produce it. The lease was already marked verified when parsed as key
   source `openrouter`.

The management key must be an OpenRouter **management** (provisioning) key:
serverd mints and deletes a child key per call through `/api/v1/keys`. An
ordinary `sk-or-v1` API key fails there with `401 Invalid API key`, which
clientd reports only as `companion_request_failed`.

Why 4, 5, 7 and 8: with `tor://` routing every RPC call opens a fresh Tor
circuit (4–7 s, and about 1 in 10 circuits exceeds clientd's 20 s per-call
limit). A deposit approval makes about ten calls, so with stock limits every
approval expired, timed out, or lost one call, and serve retried forever with
the funds waiting at the funding address.

The client's RPC is the free `ethereum-sepolia-rpc.publicnode.com`
(`make zkapi-deploy ZKAPI_PUBLIC_URL=… RPC=…`): Alchemy answers some Tor exits
with HTTP 403, which clientd treats as fatal. Changing the RPC changes the
profile, and clientd pins the profile it was set up with
(`client/zkapi/sepolia/<deployment>/deployment-manifest.json`, never rewritten
by clientd). After checking that only `rpc_url` differs, replace that file with
the new `deployment-public.json` (mode 600) while serve is stopped.

## State and secrets

```
~/.pi/wallet/zkapi/                    700
  operator/                            700
    deployer.key                       600  you create (D1)
    openrouter-management.key          600  you create
    state.seed  clear.seed             600  generated by deploy.mjs; back them up
    deployment.json                    644  finalized manifest
    deployment-id.txt  public-url.txt  644
    trusted.json                       644  serverd --deployment, zkapi db init
    server.db  indexer/  logs/  run/   600/700
  client/                              700  zkapi-clientd --config-dir (wallet, keys)
  bin/                                 700  zkapi-clientd, zkapi-walletd, v2-concession-dev
  deployment-public.json               644  clientd profile
```

Secrets reach forge, `zkapi signing-keys` and serverd through their
environment, never argv. The Pi extension reads from the client's
`config.json` only the listen address, the default model, the relay URL and
`require_api_key`. It sends the local inference key only when the profile
requires it, and only to the numeric loopback address. It never opens the
management credential or `address-funding.json` (that file holds the funding
key).

## Privacy and security

- Unlinkable: which note paid for which call. Delegations also from one
  another (fresh key and fresh Tor identity each). Provider turns and Decision Hook
  checks within one 5-minute key window share a key, so the provider can link
  them to each other (one session), not to you; `ZKAPI_KEY_REUSE=0` at
  `make zkapi-client-config` (or `zkapi-clientd config
  --key-reuse-window-seconds 0` with serve stopped) trades that for ~1 minute
  per request.
- Decision Hook checks with `make demo` are paid from the note, not your
  OpenRouter account.
- Public on Sepolia: the deposit and the withdrawal. With `/zkapi fund`'s
  unshield neither is linked to your 0x. `--public` links them.
- OpenRouter reads every task in plain text. Keep secrets and wallet data out
  of tasks; the guard blocks the obvious ones.
- We are the operator, so we could link our own calls. This setup shows the
  protocol working, not anonymity from a third party. The same client against
  someone else's operator gives third-party unlinkability.
- Dev proving setup (D4): whoever generated it could forge proofs. Test ETH only.
- Real-money ceiling: the OpenRouter credit balance. Keep it at $5–10.
- The challenger is off (D9). It only defends against cheating withdrawals,
  and we are the only depositor.

## Tests

```bash
npm run test:zkapi          # offline: fake daemon, fake CLI, fake Pi, gateway, live.py entry
npm run test:integration    # whole plugin: Decision Hook first, then the zkAPI guard; audit row
ZKAPI_LIVE=1 npm run test:sepolia   # paid: one real delegation on a funded note
```
