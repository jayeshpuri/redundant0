# Config-driven showcase E2E tests

This directory is deliberately separate from `npm test`. It runs evidence-producing
showcase scenarios against real process/network boundaries and may be slower or need
network access.

Each scenario is exactly one `.yml` file in `cases/`. There is no TypeScript test file
per scenario. Cases use `given`, `when`, and `then` phases and chain reusable methods
from `src/methods/`. The generic runner resolves `${name.path}` references, executes
the phases, cleans up every subprocess even after failure/timeout, and writes a JSON
result under `artifacts/`.

```bash
npm run showcase:test                 # all case files through node:test
npm run showcase:run                  # all case files through the report runner
npm run showcase:run -- public-rpc    # one case by id
npm run showcase:typecheck
```

See `examples/custom-prompt.yml` for a multiline real-model prompt with tool-call
assertions and a Pi HTML export. `examples/malicious-token.yml` demonstrates an
expected adversarial revert, and `examples/automation.yml` chains model creation,
store observation, event delivery, and outcome evidence. Copy an example into
`cases/` when its prerequisites are configured.

`examples/send-1-eth.yml` is a deliberately inactive real-transfer template. Replace
its zero-address placeholder and review the selected network before copying it into
`cases/`; it drives the approval card and will broadcast 1 ETH if accepted.

Example:

```yaml
version: 1
id: example
title: A local chain responds
timeoutMs: 30000
given:
  - use: anvil.start
    with: { chain: local }
    as: chain
when:
  - use: rpc.request
    with:
      url: ${chain.url}
      method: eth_chainId
    as: response
then:
  - use: assert.equal
    with:
      actual: ${response.result}
      expected: "0xaa36a7"
```

`rpc.request` defaults to the public Sepolia RPC already configured by the wallet.
A case can supply `with.url` when it intentionally exercises another configured RPC.
Never put keys, phrases, passwords, approval tokens, or personal endpoints in a case.

## Reusable methods

- `rpc.request` — make an EVM JSON-RPC request.
- `pi.start`, `pi.prompt`, `pi.waitForIdle`, `pi.command`, `pi.export`, `pi.stop`
  — control a real Pi subprocess through its typed RPC client. `pi.start` accepts
  `provider`, `model`, and `thinking`.
- `pi.models`, `pi.setModel`, `pi.setThinking`, `pi.configure`, `pi.state` — inspect
  or change the model and thinking level at runtime; configure auto-retry,
  auto-compaction, steering, and follow-up handling.
- `tui.start`, `tui.command`, `tui.type`, `tui.press`, `tui.resize`, `tui.waitForText`, `tui.screen`,
  `tui.stop` — control a real Pi TUI through a PTY and inspect its rendered screen;
  `tui.start` also accepts `provider`, `model`, and `thinking`.
- `anvil.start`, `anvil.rpc`, `anvil.snapshot`, `anvil.revert`, `anvil.mine`,
  `anvil.increaseTime`, `anvil.stop` — own an isolated local EVM lifecycle and clock.
- `contracts.build`, `contracts.deployDemo` — compile the repository's Foundry
  project and deploy/fund the local USDC, WETH, AMM, vault, price feed, normal token,
  honeypot, and taxed-token fixtures.
- `contract.read`, `contract.write` — invoke deployed fixtures by name. Set
  `expectRevert` to a regular expression for malicious/rejection scenarios.
- `automation.read`, `automation.wait`, `automation.action` — inspect an isolated Pi
  automation store, wait for a named/id automation's status/run/outcome, and invoke
  deterministic `run`, `emit`, `pause`, `resume`, `fulfill`, or `delete` actions.
- `time.wait` — bounded real-time waiting (maximum 60 seconds). Prefer
  `anvil.increaseTime` for chain deadlines and expiry tests.
- `service.start`, `service.waitForOutput`, `service.stop` — manage local API,
  MCP, webhook, or worker processes without a shell, with stdout/HTTP readiness,
  bounded logs, automatic localhost ports (`port: auto` plus `readyPath`), and
  guaranteed cleanup. Scenario files are executable test code and
  must be reviewed before running because `service.start` launches their command.
- `http.request` — call local purchase/API fixtures and capture status plus JSON/text.
- `assert.equal` — deep equality assertion.
- `assert.match` — regular-expression assertion.
- `assert.outputContains`, `assert.toolCalled`, `assert.screenContains` — inspect
  method output, structured Pi events, and terminal rendering.
- `report.note` — add a human-readable note to the scenario result.

Every started Pi or TUI session is automatically stopped when a case passes, fails,
or times out. Anvil receives the same lifecycle guarantee. A scenario has a top-level
`timeoutMs`; any individual step may also set `timeoutMs` for a tighter bound. By
default Pi receives an isolated temporary home and wallet directory.
Sessions are persisted inside that temporary home so `pi.export` can produce evidence;
set `noSession: true` only for cases that do not export.
Set `inheritHome: true` on a start step only for an explicit live evaluation that
needs the user's configured model credentials. Do not use that option in shareable CI.

`pi.command` is intended for non-interactive slash commands such as `/sandbox`.
Commands that wait for a dialog response, and commands backed by `ctx.ui.custom()`
(`/contacts`, `/networks`, `/wallets`, `/tor`), should use the `tui.*` methods so the
configuration can drive their real keyboard UI.

## Models and local wallet configuration

Model selection lives in the same scenario file, so one test never needs a second
case configuration:

```yaml
given:
  - use: pi.start
    with:
      session: agent
      inheritHome: true
      provider: openrouter
      model: anthropic/claude-sonnet-4.5
      thinking: medium
  - use: pi.configure
    with:
      session: agent
      autoRetry: false
      autoCompaction: false
      steeringMode: one-at-a-time
```

For a local wallet flow, start Anvil and deploy the demo suite first, then interpolate
`${chain.url}` and `${demo.contracts.*}` into the Pi environment or prompt. Use chain
ID `11155111` (the default) because the wallet deliberately rejects unknown chains.
The deterministic Anvil mnemonic stays internal to the harness; results expose only
public account and contract addresses. Do not use this fixture mnemonic anywhere
except a disposable local chain.

Automations can be created through normal prompts/tools or `/automations` commands.
Use `/automations run <id>` for deterministic manual firing, `automation.wait` for
persistent outcome evidence, and short real waits only when the scheduler itself is
the behavior under test. Advancing Anvil time changes block time, not the host clock.
