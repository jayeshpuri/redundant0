# Repository Guidelines

## Project Structure

This repository is a standalone TypeScript Pi plugin. `index.ts` composes the
features. `contactbook/`, `cybertron/`, `wallet/`, `notifications/`,
`optimus/`, `pii/`, and `transaction-mode/` contain isolated extensions and
their tests. `.pi/skills/` documents the tools exposed to Pi. Keep feature
logic and regression tests together in the relevant directory.

Component naming (Transformers): the **sandbox is Cybertron** (`cybertron/`),
the **wallet is** (`wallet/`), the **Jev sentinel is Optimus**
(`optimus/`), **zkapi is Bumblebee** (`bumblebee/`), the **PII guard is** (`pii/`),
**notifications is** (`notifications/`), and **transaction-mode is** (`transaction-mode/`).
Older commits, PRs, and external notes may still use the former directory names
— the mapping is: `sandbox/`→`cybertron/`, `megatron/`→`wallet/`,
`arcee/`→`pii/`, `jazz/`→`notifications/`, `prowl/`→`transaction-mode/`.
When a directory is renamed to its original name, update every path reference
(imports, package.json scripts, Makefile, README, `.pi/skills/`, docs) and keep
user-facing identifiers (`sandbox.json`, `/sandbox` commands, the `pi-wallet`
MCP server name, `WALLET_*` env vars, `~/.pi/wallet/` state, `PI_PII_*` env vars,
`transaction-mode` status labels) unchanged.

`cybertron/` is the filesystem/network sandbox extension. `optimus/` is the
agent guardrail backed by Jev (`typesafe/jev-1.13`) through OpenRouter's
Decisions API; it reuses any OpenRouter credential already configured in Pi
(or `OPENROUTER_API_KEY`), otherwise prompts to connect one, and fails closed
until it has a key. `wallet/` contains the public EVM MCP server, human CLI,
Railgun signer, deployment helpers, documentation, and wallet tests. `pii/`
is the PII guard (ONNX GLiNER + regex rules, placeholder restore policy).
`notifications/` delivers native desktop notifications. `transaction-mode/` gates
transaction tools behind approval flow and spend limits.

## Build, Test, and Development Commands

```bash
npm install                 # install Node dependencies
npm test                    # run the complete test suite
npm run typecheck           # type-check root and feature projects
npm run test:wallet      # run public and shielded wallet tests
npm run test:cybertron       # run Cybertron sandbox tests
npm run test:optimus        # run Optimus guard tests (fetch mocked, no API key needed)
npm run test:pii          # run PII guard tests (rules mode, no model needed)
npm run test:notifications           # run notification tests
npm run test:transaction-mode          # run transaction-mode tests
make demo                   # start the local Anvil wallet demo and Pi
make demo-stop              # stop its Anvil process
```

Node 22.13 or newer is required. Use the narrower test command while iterating,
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
