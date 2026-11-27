# Repository Guidelines

## Project Structure

This repository is a standalone TypeScript Pi plugin. `index.ts` composes the
features. `contactbook/`, `cybertron/`, `audit/`, `wallet/`, `notifications/`,
`optimus/`, and `pii/` contain isolated extensions and their tests. The
wallet's signed policy and human approval are authoritative for payments.
`audit/` shows `[egress]`, `[pii]`, and `[optimus]` audit blocks in `/export`;
its `context` filter keeps them out of every LLM request. `cybertron/` is the
filesystem/network sandbox extension.
`optimus/` is the agent guardrail backed by Jev (`typesafe/jev-1.13`) through
OpenRouter's Decisions API; it reuses any OpenRouter credential already
configured in Pi (or `OPENROUTER_API_KEY`), otherwise prompts to connect one,
and fails closed until it has a key. `wallet/` contains the public EVM MCP
server, human CLI, Railgun signer, deployment helpers, documentation, and
wallet tests. `pii/` is the deterministic rules-based PII guard (placeholder
restore policy), loaded by `index.ts` after Optimus and before Cybertron;
`PI_PII_ENABLED=0` turns it off. `notifications/` delivers native desktop notifications.
`apis/` is the cumulative folder of local x402 paywalled HTTP APIs (weather,
Hacker News blogs, future AI services) that `make demo` serves to exercise the
wallet's approval and payment layer; a new paid API is one file in
`apis/src/endpoints/` plus one line in `apis/src/registry.mjs`.
`.pi/skills/` documents the tools exposed to Pi. Keep feature logic and
regression tests together in the relevant directory.

Older commits, PRs, and external notes may still use codename directories — the
mapping is: `sandbox/`→`cybertron/`, `megatron/`→`wallet/`, `arcee/`→`pii/`,
`jazz/`→`notifications/`. Keep user-facing identifiers (`sandbox.json`,
`/sandbox` commands, the `pi-wallet` MCP server name, `WALLET_*` env vars,
`~/.pi/wallet/` state, `PI_PII_*` env vars) unchanged.

## Build, Test, and Development Commands

```bash
make setup                  # npm ci from the lockfile (auto-run by make demo)
npm test                    # run the complete test suite
npm run typecheck           # type-check root and feature projects
npm run test:wallet         # run public and shielded wallet tests
npm run test:audit          # run the egress/PII/Jev audit tests
npm run test:cybertron      # run Cybertron sandbox tests
npm run test:optimus        # run Optimus guard tests (fetch mocked, no API key needed)
npm run test:integration    # whole plugin (root index.ts) composed on one fake Pi
npm run test:pii            # run PII guard tests (rules mode, no model needed)
npm run test:notifications  # run notification tests
npm run test:apis          # run the x402 paid-APIs tests (offline, no RPC needed)
make demo                   # Sepolia fork + real Railgun ZK wallet demo and Pi (demo-private: + Tor)
make demo-stop              # stop its Anvil process
```

Node 22.18 or newer is required (`.nvmrc`), and the tests need Foundry (`forge`,
`anvil`) on PATH; `npm test` checks both first (`wallet/scripts/check-env.mjs`),
and `bash wallet/scripts/with-node22.sh npm test` picks them up from nvm and
`~/.foundry/bin`. `package-lock.json` is committed;
change dependencies with `npm install <pkg>` and commit both files. Use the narrower test command while iterating,
then run the full affected suite before handing off changes.

## Coding and Testing Conventions

Use two-space indentation, ESM imports, `camelCase` variables/functions,
`PascalCase` types/classes, and `const` by default. Match adjacent code and keep
security decisions explicit. Tests use Node's test runner and follow
`*.test.ts`; add success, denial, malformed-input, and lifecycle coverage for
payment, privacy, or sandbox changes. Prefer local fake providers and Anvil over
live services.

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
PII restoration, and sandbox grants as security boundaries.
