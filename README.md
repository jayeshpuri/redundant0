# re0

One Pi plugin bundling:

- `contactbook/` — contact book and permission prompts
- `notifications/` — native notifications
- `pii/` — native TypeScript/ONNX PII guard
- `sandbox/` — filesystem and network sandbox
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
  sandbox/
    index.ts
    src/
    test/
    README.md
```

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
make setup      # npm ci from the committed lockfile; re-runs only when deps change

# Load the whole plugin for this session:
pi -e "$PWD/index.ts"

# Or install it:
pi install "$PWD"
```

The sandbox is documented separately in [`sandbox/README.md`](./sandbox/README.md).
The normal EVM wallet MCP server is documented in
[`wallet/README.md`](./wallet/README.md). Create its signed policy once:

```bash
npm run wallet:mcp:init
```

Inside Pi, `/policy` shows the signed policy; `/policy sign` re-signs an
edited `~/.pi/wallet/policy.json` after a permission prompt.

### Local wallet devnet

For a disposable local setup that uses **this repo's own wallet**:

```bash
make demo               # our wallet (default): new seed, encrypted keystore, private wallet
make demo WALLET=anvil  # the old mode: Anvil test account #0 signs, no private wallet
make demo-stop          # stop Anvil and the x402 demo seller
```

With the default `WALLET=ours`, the wallet is created by our wallet code on the
first run and reused afterwards:

- **Public account:** a fresh seed phrase, never an Anvil test key. Account 0 is
  kept in an encrypted HD keystore (`.demo/wallet/keystore.json`; password in
  `.demo/wallet/password`). The seed phrase is in
  `.demo/wallet/RECOVERY-PHRASE.txt` (demo only).
- **Private (shielded) wallet:** the same seed, so it uses the same 0x address.
  It runs on the **devnet backend**: Railgun isn't deployed on the local chain,
  so the privacy pool is simulated by a local pool account (Anvil #5).
  - Shielding really moves your tokens or ETH into that account.
  - Unshielding really pays the recipient on-chain.
  - Private transfers and private swaps update a private ledger; swaps go
    through the devnet pool.
  - There are no ZK proofs and no privacy. For real proofs use the Sepolia
    fork (`wallet/scripts/demo-private.sh`).
- **Funds:** the address gets 100 test ETH and 10,000 test USDC from Anvil
  account #0 on every start, if low.

Try, in Pi: "send 20 USDC to Alice", "shield 100 USDC", "privately send 10 USDC
to Alice Private", "unshield 5 USDC to Bob", "privately swap 20 USDC to WETH",
"swap 50 USDC to ETH", "deposit 100 USDC into the vault", "buy the weather from
the x402 demo".

You never need to run `npm install` by hand: `make demo` (and
`devnet.py start` on its own) runs `npm ci` whenever `node_modules` is missing
or older than `package.json`/`package-lock.json`.

Besides MockUSDC, the devnet deploys a Uniswap-V2-style pool (USDC/WETH), an
ERC-4626 vault, MetaMask's Delegation Framework (EIP-7702) and a local x402
seller, all signed into the demo policy. Try "swap 50 USDC to ETH", "deposit
100 USDC into the vault" or "buy the weather from the x402 demo"; see
[`wallet/docs/agent-wallet.md`](./wallet/docs/agent-wallet.md).

The advanced devnet commands are available directly:
`python3 wallet/scripts/devnet/devnet.py {status|reset|logs|token|accounts}`.

`make demo` deploys from Anvil account #0, writes the demo wallet to
`.demo/wallet` (`.demo/signer` for the private wallet), creates a demo contact
book (Alice, Bob and Alice Private confirmed, Carol unverified, Dave
mainnet-only), enables USDC in the signed
policy, writes `.demo/accounts.json` with the public Anvil private keys, probes
`wallet_status` plus `wallet_token_catalog`, and then starts Pi with the
generated `.demo/env.sh`. That env points the Pi host, `/policy`, the contact
book, and the wallet MCP server at the demo files, so nothing falls back to
`~/.pi/wallet`. To start Pi manually: `source .demo/env.sh && pi -e index.ts`.
Restart Pi after `make demo` if an older session is still open. The Anvil addresses and keys are in `.demo/accounts.json`;
`python3 wallet/scripts/devnet/devnet.py accounts` prints them. They are public
test keys and must never be used on a real network.

The generated `.demo/` and `.pi/mcp.json` are gitignored. If Anvil is already
running on the port, the script reuses it; if it starts a fresh chain, it
rotates `ledger.jsonl`/`audit.jsonl` before deploying. If port 8545 is taken
by another node (for example the Sepolia fork from `wallet/scripts/chain.sh`),
the devnet moves to the next free port from 8555 and remembers it in
`.demo/state.json`. Override the port or chain with
`DEMO_PORT=... DEMO_CHAIN_ID=... make demo`; an explicit `DEMO_PORT` is never
moved. The startup probe runs with the shielded signer off, so it works while a
Pi session already has the wallet open.

### Future work: zkAPI (`bumblebee/`)

`bumblebee/` is Open Anonymity's zkAPI (ETH vault plus Groth16 proofs for
unlinkable, pay-per-use AI API calls). It is kept as reference source and is
not part of this plugin's build or tests yet. Planned integration: wallet tools
that drive a `zkapi-clientd` binary built from `bumblebee/zkapi-clientd` to
fund a zkAPI note from this wallet under policy and approval, show its status,
list models, make a paid `zkapi_delegate` call, and withdraw (including the
gasless ERC-4337 path on Sepolia).

### Slack demo MCP

[`slack-demo/`](./slack-demo/README.md) is a local, read-only stand-in for the
official Slack MCP. It serves four ETH-payment emails over stdio and exposes
four tools: `slack_list_emails`, `slack_search_emails`, `slack_read_email`, and
`slack_summarize_inbox`. Pi registers it as the `slack` server with codemode
exposure, so the model calls `tools.mcp__slack__<tool>`.

```bash
npm run test:slack
```

The probe verifies both Pi's connection report and a direct stdio call to every
tool. Only the read-only tools are in the PII restore allowlist; Slack write
tools stay blocked. See [`slack-demo/README.md`](./slack-demo/README.md) for the
email data and the path to swap in the official OAuth server.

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
npm run test:wallet
npm run test:sandbox
npm run test:slack        # Slack demo MCP connectivity probe
npm run typecheck         # PII + wallet MCP + sandbox
```
