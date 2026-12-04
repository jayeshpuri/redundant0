# Changelog

This file records notable changes to the standalone repository.

## 2026-12-04

- `/decision-hook` can switch the decision model for the session (pinned
  `typesafe/jev-1.13`, `jev-latest`, or a typed id) and turn the guard off
  for the session after a confirm; both are audited, and a new session starts
  guarded with `DECISION_HOOK_MODEL`.
- Egress (P7b): an allowed host can no longer receive the address book in short
  pieces. Both the wallet's x402 gate and Decision Hook give each host a quiet
  budget of 256 distinct characters (repeats are free; a window resets it),
  and single-case letter runs of 16+ count as encoded. `failure_analysis.md` §8.
- Saved ENS contacts are pinned on first use (`~/.pi/wallet/ens-pins.json`);
  a later different resolution is refused before any card. New offline
  tests for tool poisoning and a lying RPC (`channels.test.ts`). §17.
- Sandbox: `SANDBOX_DENY_PATHS` adds hard denies from the host environment. The
  E2E harness uses it to seal test sessions off from the repo, scratch copies
  and other test homes, and sessions start in their own home. §15 discloses
  the runs that reached test material (all failed; no result changed).
- Artifact redaction now covers the folders between `$HOME` and the repo, the
  dash-encoded and `/tmp/claude-*` scratch paths, and the base64 transcript
  inside `session.html`; committed results were re-scrubbed and the hygiene
  test checks all of it. §16.

## 2026-11-29

- zkAPI (`packages/zkapi/`): private, unlinkable paid AI calls through our own zkAPI
  vault and operator on Sepolia, on by default in `make demo` once set up
  (`ZKAPI=0` turns it off). Pi gets zkapi-clientd's MCP server
  (`zkapi_delegate`, `zkapi_list_models`) and zkAPI as a model provider:
  `/login` → zkAPI switches the session to a zkAPI model (`/zkapi use`), and
  every turn is paid from the private note over Tor. A spending guard counts
  each call's worst case from the model prices in `models.txt` (cheap models
  only) against a per-session budget, rejects malformed or secret-bearing
  tasks, and fails closed when the daemon is down. Decision Hook sends its Jev
  checks through zkAPI too (`DECISION_HOOK_ZKAPI=0` keeps your OpenRouter key).
  `/zkapi` shows status, funds the note with a Railgun unshield through the
  wallet's policy and approval, withdraws after you approve the quote, lists
  models and sets the budget. Each call adds an `[egress]` row with no text.
  Operator scripts deploy the vault (`make zkapi-deploy`), run indexer,
  serverd, gateway and client (`make zkapi-up`), switch to a new tunnel URL
  (`make zkapi-tunnel`), move the operator to a cloud VM with HTTPS and no
  tunnel (`make zkapi-cloud`), let others run their own client against it
  (`make zkapi-join`), and require a shared testnet password so faucet ETH
  alone cannot buy keys (`make zkapi-password`). The client and wallet helper
  are built from patched scratch copies (`make zkapi-build`); `zkapi/` is
  not modified. New dependency: `@earendil-works/pi-ai` 1.6.0 (already
  installed under Pi). Tests: `npm run test:zkapi` (offline) and an opt-in
  paid live test (`ZKAPI_LIVE=1 npm run test:sepolia`).

- `make demo` sends private transfers, unshields and private swaps through a
  Railgun broadcaster found over Waku, so your 0x is not on them. The fee is
  paid in the sent token and capped at the approved amount; if no broadcaster
  takes the token the draft fails with `no_broadcaster` and nothing is sent
  (never a fallback to self-signing). Waku is raw libp2p and cannot use Tor:
  `make demo` sets the new `WALLET_SIGNER_WAKU_DIRECT=1` opt-in, and the
  approval, disclosure and `privacy_status.wakuPeers` say Waku peers see your
  IP address (not your 0x). `make demo BROADCAST=public_wallet` self-signs as
  before. The library default stays `public_wallet`; shield is always
  self-signed.
- `WALLET_SIGNER_WAKU_FEE_SIGNER` is optional (no trusted fee signer is
  published for Sepolia). The Waku client now loads: it needs ethers 6.14+
  while the repo stays on 6.13.1, so `ethers-waku` (`npm:ethers@6.16.0`) is
  installed and an ESM resolve hook points only the Waku package at it.
  Stopping the client no longer leaves its status poll running (which kept the
  process alive and reconnected a stopped client).
- `npm run test:sepolia` adds live Waku discovery and, with
  `SEPOLIA_TEST_KEY_FILE`, a private transfer sent by a broadcaster.

## 2026-11-28

- Policy updates now happen in Pi. `/policy edit` opens a nested arrow-key menu
  (limits, chains, tokens, sessions, disclosure, agent controls) instead of a
  JSON text box, with human-readable ETH/token amounts and Esc to walk back; it
  shows a field-level diff and re-signs after one human confirmation. When a payment is denied by the signed policy (`per_tx_cap`,
  `daily_cap`, `fee_cap`, `token_disabled`, session caps, or a known chain that
  is not allowed), the MCP posts the structured reason and a narrow change list
  to the token-protected approval bridge; Pi shows the diff and signs only on
  approval, then the wallet re-evaluates the same draft instead of asking the
  user to repeat the payment. Changes are allowlisted (caps and known chains
  only, never lowered), validated again in the host, and refused for reasons a
  cap cannot fix. A declined update is not re-offered until the policy or the
  action changes.
- Fixed `make demo` failing with `EINVAL: invalid argument, read` when reading
  the chosen wallet password, and made the handoff cross-platform (including
  native Windows). `live.py` now runs Node with `--import tsx` and passes the
  password over a one-shot loopback socket authenticated by a single-use token:
  no inherited fd, no file, and the password is never in argv or an env var.
- One `/tor` (or `pi-wallet tor`) switch now also routes Pi's own LLM provider
  and Jev guardrail traffic through the same SOCKS5 proxy as the wallet and the
  sandbox. Pi's fetch is replaced at extension load, after its own undici
  dispatcher is installed; loopback stays direct and a dead proxy fails closed.
  Some Pi transports (Codex WebSocket, Bedrock's AWS SDK) bypass fetch, and some
  LLM providers block Tor exits.
- The wallet password is the user's own. `make demo` no longer generates
  `~/.pi/wallet/password` or `signer.passphrase`: on the first run you choose
  one password (10+ characters) for the public wallet and the Railgun signer,
  and later runs ask for it. It is never written to disk (setup hands it to its
  child scripts on a pipe). The wallet server starts locked and Pi shows a
  masked password card after every Accept (payments, x402, signatures, swaps,
  7702, delegations, new accounts); the key is decrypted for that one signature.
  Railgun unlocks on the first private action and still asks for the password
  before each private spend. A wallet whose password Pi generated is moved to
  `~/.pi/wallet/legacy/<time>/` (nothing deleted) and a fresh one is made.
  `/wallets` and `pi-wallet` ask for the password masked instead of writing a
  password file.
- One wallet directory: everything lives in `~/.pi/wallet/` (Railgun signer
  data in `~/.pi/wallet/signer/`); `make demo` moves older
  `~/.pi/wallet-sepolia`, `wallet-signer-sepolia` and `wallet-signer`
  directories in without deleting anything. On a terminal it first asks:
  create or import a wallet, or later continue, switch the signing account,
  add an account or import a different wallet. Live policy caps raised for
  test funds (1 ETH/tx, 5 ETH/day, 10k/50k USDC); every payment still needs
  approval.
- `make demo` always runs through Tor (`demo-private`, `demo-start`, `deploy`
  and `help` targets removed; deploy with `packages/wallet/scripts/live/deploy.ts`).
  The setup's own RPC check and balance lookup, `deploy.ts` and `x402.ts`
  now go through Tor too.
- Everything runs on live Sepolia. `make demo` sets up the wallet, starts the
  x402 paid APIs, signs the policy and opens Pi. The default RPC is built in
  and editable from `/networks`. The Anvil fork, fake POI node, devnet shielded backend, demo swap
  router and stale-fork hints are gone; real POI is the default. Tests run
  offline on an in-process fake Sepolia chain, and `npm run test:sepolia` checks
  the live deployments.

- Removed the PII guard, its commands, and redaction previews. Decision Hook still
  scrubs credentials before sending requests, and old audit entries remain
  excluded from model context.

## 2026-11-27

### Review fixes (judge verdict on b45a853)

- Wallet: the macOS stale-PID check no longer signals unrelated processes;
  the Railgun disclosure says "via Tor" only when Tor routing is installed;
  Waku is refused under Tor; every outbound request is logged centrally in a
  SHA-256 hash-chained egress log; a partly sent batch keeps its outflow;
  delegations always expire, are re-checked after approval and show unsigned
  caveat args; x402 refuses unverified token domains, enforces the per-token
  daily cap and re-checks the policy after approval; the terminal approval
  shows full 0zk addresses; the private demo checks Anvil really uses Tor
  and gives the sandbox the Tor endpoint.
- Decision Hook: real truncation, `structuredContent`/`details` screened,
  project-rooted trusted paths, `wallet_switch_network` and attacker-reachable
  lookups screened, codemode aliasing caught, negation/amount/token-aware
  recipient shortcut, flagged replies withheld, scan failures never pass as
  clean, every OpenRouter payload secret-scrubbed, and the request taken after
  the PII transform.
- PII guard re-enabled (after Decision Hook, before Sandbox) with a Bech32m 0zk
  rule; audit blocks never store raw prompts and log public-chain rows only
  for calls that ran; the approval card keeps warnings, caveats, "Why asked"
  and the full address.
- Sandbox: demo accounts, recovery phrases, keystores, signer DBs and the
  live wallet folders are hard-denied; project-relative deny globs now mask
  files below the project root for bash too.
- Added a composed plugin test, CI on Ubuntu and macOS, an architecture
  diagram, a "who sees what" table, published attack-corpus results, measured
  benchmarks and A/B comparisons, and a demo video script.

## 2026-11-24

### Initial repository migration

- Imported the complete `pi-integration` `shielded-wallet-cli` branch at
  `fe6c071564457ff1e2c42b2666457d7997f1c939` into `re0`.
- Added standalone contributor guidance and shared Git identity configuration.
- Renamed repository-facing package and documentation labels from
  `pi-integration` to `re0`; runtime behavior is otherwise unchanged.
