# re0

One Pi plugin bundling:

- `contactbook/` — contact book and permission prompts
- `notifications/` — native notifications
- `optimus/` — agent guardrail backed by Jev (OpenRouter Decisions API)
- `pii/` — native TypeScript/ONNX PII guard
- `cybertron/` — filesystem and network sandbox (Cybertron)
- `index.ts` — the single plugin entry point

`wallet/` is the MCP server and shielded signer. `wallet/src/mcp` holds the public EVM wallet and MCP tools; `wallet/src/shielded` holds the Railgun signer. It includes
a common network/token catalog (Sepolia, Ethereum, Base, Arbitrum, Optimism,
Polygon, BSC; WETH, USDC, USDT, DAI, WBTC, LINK, WBNB).

Each feature folder has `src/` and `test/` directories.

```text
re0/
  index.ts
  policy-command.ts
  tsconfig.root.json
  Makefile
  contactbook/
    src/index.ts
    test/contactbook.test.ts
    versions/            # older contact-book revisions
  notifications/
    src/index.ts
    test/notifications.test.ts
  optimus/
    src/index.ts      # Pi extension: tool_call / tool_result / reply hooks
    src/config.ts      # OPTIMUS_* env vars and thresholds
    src/client.ts       # OpenRouter Decisions API client (Jev)
    src/guard.ts         # decision logic, secret scrubbing
    src/state.ts          # session taint flag, conversation buffer, decision log
    test/optimus.test.ts
    README.md
  pii/
    src/index.ts
    src/config.ts
    src/state.ts
    src/degrade.ts
    src/local-client.ts
    src/runtime.ts
    src/engine/
      index.ts
      model.ts
      rules.ts
      anonymize.ts
      config.ts
      types.ts
    test/pii-guard-check.ts
    test/pii-guard-onnx.ts
    test/onnx-engine.test.ts
    scripts/fetch-model.mjs
  wallet/
    src/mcp/          public EVM wallet, MCP tools, Pi approval bridge
    src/shielded/     Railgun signer, policy, Tor transport
    src/cli/          human pi-wallet CLI (same signer core)
    scripts/          devnet, Tor, chain, fake POI, setup, private demo
    test/mcp/         public wallet and MCP tests
    test/shielded/    signer and transport tests
    docs/             integration, ADR, residual-risk notes
    examples/         policy/networks/MCP examples
    README.md
  cybertron/
    index.ts
    src/
    test/
    README.md
```

## Agent guardrail (Optimus)

[`optimus/`](./optimus/README.md) judges tool calls, tool outputs, and
assistant replies with [Jev](https://openrouter.ai/typesafe/jev-1.13), a
structured-decision model served through OpenRouter's Decisions API — the
same idea as [jev-sentinel](https://github.com/harshwasan/jev-sentinel),
rebuilt against OpenRouter instead of TypeSafe's direct API. It is wired into
`index.ts` and runs whenever the plugin loads. It uses whatever OpenRouter
credential Pi already has configured (`OPENROUTER_API_KEY`, or an OpenRouter
provider already set up in Pi); if neither exists, it prompts once per
session to connect one (`/optimus-connect` to retry). Until connected, it
fails closed and asks before every tool call.

```bash
npm run test:optimus
```

See [`optimus/README.md`](./optimus/README.md) for the full threshold
reference and the `/optimus` and `/optimus-reset` commands.

## PII model

PII detection runs fully in Node with `onnxruntime-node` and
[`@lmoe/gliner-onnx`](https://www.npmjs.com/package/@lmoe/gliner-onnx). No
Python sidecar is used at runtime.

Fetch the model once:

```bash
npm run fetch:pii-model
```

The default model is
[`knowledgator/gliner-pii-base-v1.0`](https://huggingface.co/knowledgator/gliner-pii-base-v1.0)
(Apache-2.0, DeBERTa-v3-small). The downloader uses its `quint8` ONNX export
(~188 MB) and stores it as `pii/models/gliner-pii-base-v1.0/onnx/model.onnx`.
It is gitignored. Set `PI_PII_MODEL_DIR` to use a different directory.

The label groups and thresholds mirror the Python pipeline:
identity / medical / context / crypto at `0.30`, finance at `0.35`.
Deterministic rules cover emails, phones, credit cards with Luhn, IBAN,
SSN, IP/MAC addresses, URLs, and crypto wallets/amounts.

If the model is missing, the guard falls back to rules-only mode. Set
`PI_PII_ALLOW_RULES_FALLBACK=0` to fail instead.

### Tool-name normalization

MCP tool names are normalized by taking the segment after the last `__`, so
`mcp__pi-wallet__prepare_payment` becomes `prepare_payment`. Only configure MCP
servers you trust: another server exposing `anything__prepare_payment` would
also normalize to the wallet tool name. Set `PI_PII_DEBUG_TOOL_NAMES=1` to log
each raw and normalized name in a real session.

Generic payment tools (`send_money`, `transfer`, `pay`, …) are deliberately
blocked once a wallet placeholder is present; payments must go through the
wallet MCP tools (`prepare_payment` or `prepare_transfer`). `resolve_recipient`,
`list_contacts`, and the read-only wallet tools are allowed.

Inside `codemode`, placeholders are released only inside arguments to wallet
MCP tool calls (`tools.mcp__pi_wallet__resolve_recipient({ input: "[PERSON_1]" })`).
A placeholder anywhere else in the script (`console.log("[PERSON_1]")`, a
non-wallet tool, a variable) blocks the whole script.

### If ONNX fails

- Missing model files, a missing/incompatible `onnxruntime-node` binding, or
  session creation failure switches to the rules-only engine. Status shows
  `PII: ready (rules only)` and a warning explains why.
- An inference error after a successful load switches to the rules engine,
  preserves the existing placeholder mapping, and warns once. The current
  request is retried on the rules engine.
- With `PI_PII_ALLOW_RULES_FALLBACK=0`, startup fails instead. The guard then
  becomes `PII: degraded (regex only)`; input uses wallet/ENS regexes and tool
  results are withheld rather than released unsanitized.
- Timeouts and aborts never trigger fallback; they return the request error.

See [`pii/COMPARISON.md`](./pii/COMPARISON.md) for the field-by-field
comparison with the Python reference pipeline.

## Run

```bash
npm install

# Load the whole plugin for this session:
pi -e "$PWD/index.ts"

# Or install it:
pi install "$PWD"
```

The sandbox is documented separately in [`cybertron/README.md`](./cybertron/README.md).
The normal EVM wallet MCP server is documented in
[`wallet/README.md`](./wallet/README.md). Create its signed policy once:

```bash
npm run wallet:mcp:init
```

Inside Pi, `/policy` shows the signed policy; `/policy sign` re-signs an
edited `~/.pi/wallet/policy.json` after a permission prompt.

### Local wallet devnet

For a disposable Anvil + MockUSDC + policy + project MCP setup:

```bash
make demo          # public wallet only, then start Pi with the demo contact book
make demo-private  # shielded signer over live Tor; fails closed if Tor is down
make demo-stop     # stop the Anvil process
```

The advanced devnet commands are available directly:
`python3 wallet/scripts/devnet.py {status|reset|logs|token|accounts}`.

`make demo` is the public demo: it sets `WALLET_SIGNER_ENABLED=0`, so shielded
tools are unavailable and no privacy claim is made. It requires the approval
modal for every payment (`autoApproveBelowWei: "0"`) and demo sessions expire
two hours after they are created. `make demo-private` runs the shielded Railgun
demo; it starts Tor first and refuses to launch when Tor cannot be confirmed, so
there is no direct-RPC fallback.

`make demo` uses Anvil account #0 as the wallet and deployer, writes a
disposable wallet to `.demo/wallet`, creates a demo contact book (Alice, Bob,
Carol, and Dave — all confirmed and scoped to the local Anvil chain), enables USDC in the signed
policy, writes `.demo/accounts.json` with the public Anvil private keys, probes
`wallet_status` plus `wallet_token_catalog`, and then starts Pi with the
generated `.demo/env.sh`. That env points the Pi host, `/policy`, the contact
book, and the wallet MCP server at the demo files, so nothing falls back to
`~/.pi/wallet`. To start Pi manually: `source .demo/env.sh && pi -e index.ts`.
Restart Pi after `make demo` if an older session is still open. The Anvil addresses and keys are in `.demo/accounts.json`;
`python3 wallet/scripts/devnet.py accounts` prints them. They are public
test keys and must never be used on a real network.

The generated `.demo/` and `.pi/mcp.json` are gitignored. If Anvil is already
running on the port, the script reuses it; if it starts a fresh chain, it
rotates `ledger.jsonl`/`audit.jsonl` before deploying. Override the port or
chain with `DEMO_PORT=... DEMO_CHAIN_ID=... make demo`.

## Egress, PII, and Jev audit

Every turn can append three audit blocks to the session chat:

- `[egress]` — provider requests/responses, OpenRouter/Jev calls, wallet RPC
  traffic (including shielded Tor/POI/broadcast rows), and sandbox access
  requests.
- `[pii]` — the user-facing prompt next to the rules-only redaction preview,
  plus what a wallet payment publishes on-chain.
- `[optimus]` — every Jev decision: stage, subject, outcome, and reason.

The blocks are `custom_message` entries with `display: true`, so they appear in
the TUI and in `/export` (HTML). They are also stripped from every LLM request
by a `context` / `context_with_system` filter, so the model never sees them.
`triggerTurn: false` means the agent never reacts to a block.

The wallet MCP server runs in a separate process, so it appends redacted JSONL
to `EGRESS_LOG_FILE` (the devnet sets `.demo/egress.jsonl`) and the host tails
it. Set `EGRESS_ENABLED=0` to disable wallet egress logging. With the PII guard
disabled in `index.ts`, the `[pii]` block is explicitly labeled a preview.

## Local skill

[`.pi/skills/pi-integration-tools/`](./.pi/skills/pi-integration-tools/SKILL.md)
is a project skill that documents the harness inventory: built-in Pi tools,
sandbox tools, wallet MCP tools, user-only slash commands, and the PII/payment guardrails
that constrain them. It provides an explicit guide for the agent to distinguish
model-executable tools from human-only slash commands (such as `/policy sign`, `/contactbook`,
`/contact-add`, `/contact-verify`, `/sandbox-allow`, and `/pii-clear`). Load it with
`/skill:pi-integration-tools` or let Pi pick it when a task asks what the harness can do.
Update it when tools or commands change; [`references/source-map.md`](./.pi/skills/pi-integration-tools/references/source-map.md)
maps each surface to its implementation.

## Tests

```bash
npm test                  # all feature tests
npm run test:pii          # guard integration (rules/fake mode)
npm run test:pii-onnx     # ONNX engine + guard integration
npm run test:contactbook
npm run test:notifications
npm run test:cybertron
npm run test:wallet
npm run test:optimus
npm run typecheck         # PII + wallet MCP + sandbox
```
