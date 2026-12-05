# Repository Guidelines

## Project Structure

This repository is a TypeScript Pi plugin monorepo. The root `index.ts`
composes the packages; root `package.json` and `Makefile` own dependencies and
commands. `packages/` contains the first-party extensions and services, each
with its regression tests. Root `tests/` contains cross-package integration
tests and the E2E security showcase; `docs/` contains design and operational
notes. `packages/contactbook/`, `packages/sandbox/`, `packages/audit/`,
`packages/wallet/`, `packages/notifications/`, `packages/decision-hook/`,
`packages/automations/`, `packages/localllm/`, and `packages/zkapi/` contain isolated
extensions and their tests.
`packages/automations/` holds the scheduler and the human-signed deferred-payment
authorizations (state in `~/.pi/wallet/automations.json`, HMAC key in
`~/.pi/wallet/automations.key`, both 0600). The
wallet's signed policy and human approval are authoritative for payments.
The scheduler uses a cross-process lease and claims runs before executing them;
shell actions go through Sandbox (fail closed if its runner is unavailable).
Payments, shell actions and recurring agent-created tasks need a human card at
scheduling; a deferred-payment HMAC does not pre-sign a wallet transaction.
`packages/audit/` shows `[egress]` and `[decision-hook]` audit blocks in `/export`;
its `context` filter keeps them out of every LLM request. `packages/sandbox/` is the
filesystem/network sandbox extension.
`packages/decision-hook/` is the agent guardrail backed by a structured-decision model (any model the Decisions API serves) through
OpenRouter's Decisions API; it reuses any OpenRouter credential already
configured in Pi (or `OPENROUTER_API_KEY`), otherwise prompts to connect one,
and fails closed until it has a key. `packages/wallet/` contains the public EVM MCP
server, human CLI, Railgun signer, deployment helpers, documentation, and
wallet tests. `packages/notifications/` delivers native desktop notifications.
`packages/zkapi/` is private, unlinkable paid AI calls through our own zkAPI vault and
operator on Sepolia. Its Pi extension guards `zkapi_delegate` (from
zkapi-clientd's own MCP server) with a per-session budget, a human confirm and
fail-closed checks, adds `/zkapi` (status, fund through the wallet,
withdraw, models, budget), and registers zkAPI as a Pi provider (`/login`,
`/model`) whose turns run through clientd under the same budget. With
`make demo` (zkAPI is on by default; `ZKAPI=0` turns it off), Decision Hook also sends its checks through clientd
(`DECISION_HOOK_VIA_ZKAPI=1`, `POST /v1/decisions` from our client patch 9), paid
from the note instead of the user's OpenRouter account. Prices for
the budget come from `~/.pi/wallet/zkapi/models.txt`. Its scripts deploy the contracts
(`scripts/deploy.mjs`), run the operator (`scripts/operator.mjs`: indexer,
serverd, an nginx-like gateway, `zkapi-clientd serve`) and build our client
from a patched scratch copy of `zkapi/zkapi-clientd`
(`scripts/build-client.sh`). `zkapi/` is a git submodule pinned to
`github.com/ethereum/zkapi` at `6fb229af` (fetched on first build) and is never
modified. State and
secrets live in `~/.pi/wallet/zkapi/` (0700; key files 0600) and reach child
processes through the environment, never argv. clientd reaches the operator
only through a public HTTPS name in front of the gateway (`ZKAPI_PUBLIC_URL`).
`.pi/skills/` documents the tools exposed to Pi: `ethereum-access-layer` for
wallet work, `automations` for scheduling, recurring prompts and deferred
payments, and `zkapi` for paid delegation. Keep feature logic and regression tests together in the relevant
directory.

Keep user-facing identifiers (`sandbox.json`, `/sandbox` commands, the
`pi-wallet` MCP server name, `WALLET_*` env vars, `~/.pi/wallet/` state)
unchanged.

## Build, Test, and Development Commands

```bash
make setup                  # npm ci from the lockfile (auto-run by make demo)
npm test                    # run the complete test suite
npm run typecheck           # type-check root and feature projects
npm run lint                # ESLint (flat config, zkapi/ and contracts excluded)
npm run lint:fix            # ESLint with --fix
npm run format              # Prettier --write (4 spaces, printWidth 120)
npm run format:check        # verify formatting without writing
npm run test:wallet         # run public and shielded wallet tests
npm run test:audit          # run the egress/Decision Hook audit tests
npm run test:sandbox      # run Sandbox tests
npm run test:decision-hook        # run Decision Hook guard tests (fetch mocked, no API key needed)
npm run test:automations    # run scheduler, trigger and deferred-payment tests
npm run test:integration    # whole plugin (root index.ts) composed on one fake Pi
npm run test:notifications  # run notification tests
npm run test:zkapi         # zkAPI guard, /zkapi, gateway, live.py entry (offline, fake daemon)
npm run test:sepolia        # live Sepolia checks (SEPOLIA_TEST_KEY_FILE=<funded key> adds spends)
make demo                   # live Sepolia wallet + real Railgun ZK + Pi (uses your running Tor, else asks: set Tor up (sudo may ask) or continue without it = /tor off, zkAPI skipped; TOR=1/TOR=0 answer without asking)
make demo BROADCAST=public_wallet  # self-sign private sends instead of the Waku broadcaster
make zkapi-build            # zkAPI operator binaries; our patched zkapi-clientd once profiles exist
make zkapi-deploy           # zkAPI vault on Sepolia (deployer.key), then profiles (ZKAPI_PUBLIC_URL=https://…)
make zkapi-up / zkapi-down  # indexer + serverd (openrouter-management.key) + gateway + clientd serve
make zkapi-status           # operator health, note balance, management key present?
make zkapi-tunnel URL=https://….trycloudflare.com  # new tunnel URL: profiles, client rebuild, re-pin, restart
make zkapi-cloud HOST=ubuntu@<ip>  # move the operator to an Ubuntu 24.04 VM (Caddy, <ip>.sslip.io, systemd); laptop keeps the client
make zkapi-password         # operator requires a shared testnet password (0600, never printed; make zkapi-password-show)
make demo ZKAPI_JOIN=1      # new machine: set zkAPI up without asking (make demo otherwise offers it once)
make zkapi-join             # another machine: client + own wallet against the cloud operator (packages/zkapi/deployments/sepolia-pi.json)
make demo ZKAPI=0           # demo without zkAPI (on by default once deployed and configured)
make llm-up                 # build the TurboQuant llama.cpp fork, download a local model, serve it and register in Pi
make llm-status / llm-down  # inspect or stop the managed local server
```

The demo runs on live Sepolia (11155111); it has no local fork or Anvil. Tests
never touch Sepolia: `npm test` uses the in-process fake chain plus Anvil for
`smart-account-anvil.test.ts`, and the E2E suite runs on local Anvil.
The default RPC is `DEFAULT_SEPOLIA_RPC_URL` in `packages/wallet/src/chains.ts` (mirrored
in `packages/wallet/scripts/live/live_lib.py`); users change
it with `/networks` in Pi or `make demo RPC=<url>`. All wallet state lives in
one directory, `~/.pi/wallet/` (Railgun signer data in `~/.pi/wallet/signer/`);
`live.py` moves older `~/.pi/wallet-sepolia/`, `wallet-signer-sepolia/` and
`wallet-signer/` directories into it without deleting anything. On a terminal,
`make demo` first asks to create or import a wallet (or continue, switch the
signing account, add an account, or import a different wallet).

`make demo` sends private transfers, unshields and private swaps through a
Railgun broadcaster over Waku (`WALLET_SIGNER_BROADCAST=waku`); the library
default in `packages/wallet/src/shielded/config.ts` stays `public_wallet`. No
broadcaster means the send fails: never add a fallback to self-signing, which
links the user's 0x. Waku cannot go through Tor, so `make demo` sets
`WALLET_SIGNER_WAKU_DIRECT=1` (Waku peers see the IP address, not the 0x);
without it Waku under Tor is refused. The Waku client needs ethers 6.14+ while
the tree stays on 6.13.1: it gets `ethers-waku` through
`packages/wallet/src/shielded/wallet/waku-ethers-hook.mjs`.

Node 22.18 or newer is required (`.nvmrc`), and the contract tests need
Foundry's `forge` on PATH; `npm test` checks both first
(`packages/wallet/scripts/check-env.mjs`), and `bash packages/wallet/scripts/with-node22.sh npm test`
picks them up from nvm and `~/.foundry/bin`. `package-lock.json` is committed;
change dependencies with `npm install <pkg>` and commit both files. Use the narrower test command while iterating,
then run the full affected suite before handing off changes.

## Coding and Testing Conventions

Use four-space indentation (Prettier: `tabWidth: 4`, `useTabs: false`,
`printWidth: 120`; `.editorconfig` mirrors it), ESM imports, `camelCase`
variables/functions, `PascalCase` types/classes, and `const` by default. ESLint
lives in `eslint.config.mjs` (flat config: `@eslint/js`, `typescript-eslint`,
`eslint-config-prettier` last) and ignores the `zkapi/` submodule and
Solidity contracts. Run `npm run format` and `npm run lint` before handing off;
do not hand-wrap code that Prettier would reflow. Match adjacent code and keep
security decisions explicit. Tests use Node's test runner and follow
`*.test.ts`; add success, denial, malformed-input, and lifecycle coverage for
payment, privacy, or sandbox changes. `npm test` stays offline: use local fake
providers (`packages/wallet/tests/mcp/helpers/fake-chain.ts`, an in-process fake Sepolia
node with balances, nonces, receipts and ERC-20/EIP-3009 transfers). Behavior
that needs real contract execution belongs in `packages/wallet/tests/sepolia/`
(`npm run test:sepolia`), with spending steps gated on `SEPOLIA_TEST_KEY_FILE`.

## Git and Pull Requests

Agents may commit only when explicitly requested. Never push without separate
explicit approval, and list every commit to be pushed first. Never add Codex,
Claude, OpenCode, or any AI identity as author, committer, co-author, trailer,
or attribution. Every commit must use `.gitconfig.shared` via
`git config --local include.path ../.gitconfig.shared`, preserving the configured
signing setup. Pull requests must summarize behavior, privacy/security impact,
tests, linked issues, and dependency changes.

## Security and Local Configuration

Never commit secrets, wallet keys, contact books, policies, `.env` files,
generated `.pi/mcp.json` or `.pi/sandbox.json`, model caches, demo state, or test
artifacts. Treat recipient resolution, approval state, transaction completion,
and sandbox grants as security boundaries.
