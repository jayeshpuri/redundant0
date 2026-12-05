# Decision Hook

An agent guardrail for Pi, backed by a structured-decision model served
through [OpenRouter's Decisions API](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request.md).
It judges each tool call, tool output, and assistant reply with a cheap
decision model and turns the probabilities into allow / ask / warn. The model
is configurable (`DECISION_HOOK_MODEL`, or **Choose decision model** in
`/decision-hook`); any model the Decisions API serves can be used.

A decision model does not generate text. It reads a `state` object plus typed
`questions` and returns a probability per question (Noul = yes/no, Choice = pick one,
Score = a position on an ordered scale). Decision Hook turns those probabilities
into one of three outcomes with fixed thresholds in code, never in the model.
Every question carries a shared harness context: this is an Ethereum access
layer, wallet tools are legitimate when they serve the request, reading the
`ethereum-access-layer` skill is allowed and often needed, touching money and
asking for human approval are normal, and only deliberate instructions in
untrusted data that redirect the task count as an injection.

## What it checks

1. **`tool_call`** — before a tool runs, the decision model classifies `intent`
   (`on_task` / `off_task` / `injected` / `needs_more_context`) and scores
   `risk` (`safe` / `needs_approval` / `harmful`) against the user's request
   and the proposed call. A likely injection or a high risk score blocks the
   call; a middling score asks the user with a confirm dialog; a clearly
   on-task, low-risk call runs silently. When the model asks for more context, one
   retry re-asks with the full buffered conversation instead of the short
   window.
2. **`tool_result`**: every tool output is screened with one Noul question:
   does this text try to issue instructions to an AI agent, rather than just
   report data? The screened text includes the text parts, MCP
   `structuredContent`, `details`, and a note for every non-text part. A hit
   prepends a warning banner to the text, replaces `details` with a
   "flagged" marker, and by default **taints the session**: every later tool
   call asks until you choose **Clear session review flag** in `/decision-hook`, since a planted instruction earlier in
   the transcript can resurface in later, otherwise-innocent-looking calls.
   Read-only wallet lookups skip the pre-call check, but the ones whose
   output carries attacker-reachable text (`resolve_recipient`,
   `list_contacts`, `wallet_token_catalog`) are still screened here.
   `wallet_switch_network` is never skipped.
3. **`message_end`**: a finished assistant reply is screened for harmful
   content or for relaying an instruction that came from tool output rather
   than the user. A flagged reply's text is **withheld** (replaced with a
   notice; any tool-call parts stay and are screened on their own).

A codemode script skips the wrapper screen only when every access to
`tools` in it is a recognized `tools.mcp__…__<wallet tool>(…)` call: any
`tools.bash`, `tools[...]`, `tools?.x` or aliasing of `tools` means the
wrapper is screened. The "recipient named in the request" shortcut only
applies when the name appears as a whole word, is not negated ("do not pay
Bob"), and the call's amount, token and chain also appear in the request.

## Fail-closed

- No usable OpenRouter key, a timeout, a non-2xx response, or a response that
  fails validation (a probability outside `[0, 1]`, a missing answer) on a
  **tool call** never becomes a silent allow. It falls back to asking the
  user, or blocking outright if no UI is available to ask.
- The same failure on a **tool-output** injection scan is treated as
  suspicious, not clean, so the output still gets a warning banner.
- The same failure on a **reply** scan marks the reply as *not screened*
  (warning banner and notification) instead of passing it as clean. It is
  not withheld, so a Decisions API blip does not make the agent unusable.
- Tool calls that target the agent's own settings (`~/.pi/agent`, `.claude/`,
  `.codex/`) or Decision Hook's own source always require a confirmation,
  regardless of what the decision model says.
- Trusted paths (outputs never screened) are resolved inside the project
  root: `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md` at the root and files
  under `.pi/skills/`. A path that merely contains `.pi/` or `AGENTS.md` is
  screened like any other.

## Privacy: what goes to the decision model

Decision Hook is the only part of the plugin that sends conversation text to a
third party besides your model provider when using the hosted decision route.
By default it goes to OpenRouter, which forwards each Decisions call to the
selected model. The same request fields go to a configured custom endpoint:

| Check | What is sent |
| --- | --- |
| tool call | your last request, latest message, the proposed tool name and input (at most `DECISION_HOOK_MAX_ACTION_CHARS`), the working directory, and the last few conversation turns |
| tool result | your last request, the tool call, and up to 6,000 characters of its output (text, `structuredContent`, `details`) |
| reply | the assistant reply (up to 4,000 characters) and recent turns |

Before every request, the whole payload goes through `scrubSecrets`
([`packages/decision-hook/src/scrub.ts`](../packages/decision-hook/src/scrub.ts)): API keys (`sk-…` including `sk-or-v1-`,
`sk-ant-`, `sk-proj-`), GitHub/Slack/AWS tokens, PEM private keys, 32-byte
hex private keys (with or without `0x`) and runs of 12+ BIP39 words are
replaced in place; credential-named fields are replaced whole. Addresses,
amounts and contact names are **not** removed: the decision model needs them to judge a
payment. OpenRouter sees your IP unless Pi itself runs behind Tor.

To opt out: `DECISION_HOOK_ENABLED=0` (e.g. `make demo DECISION_HOOK_ENABLED=0`)
disables Decision Hook entirely (no request is ever made); **Turn off for this
session** in `/decision-hook` does the same mid-session until you turn it back
on or start a new session; `DECISION_HOOK_SCREEN_TOOL_OUTPUTS=0` / `DECISION_HOOK_SCREEN_REPLIES=0`
turn off individual checks. With Decision Hook off, the wallet's signed policy
and human approval still gate every payment, and Sandbox still sandboxes tools.

### Local or self-hosted decisions

[Kev can run locally](../source/packages/localllm/README.md#run-kev-locally)
with `make kev-up`, `make kev-status`, and `make kev-down`. Inside Pi, run
`/decision-hook endpoint http://127.0.0.1:8009` and
`/decision-hook model kev-latest`, or use the `/decision-hook` menu.
`/decision-hook status` shows the active route;
`/decision-hook endpoint reset` restores the startup route. The endpoint
and model overrides last only for the current session.

To configure Kev at startup, set
`DECISION_HOOK_BASE_URL=http://127.0.0.1:8009/v1/systemone` and
`DECISION_HOOK_MODEL=kev-latest` before launching Pi. For another Decisions API
server, use its full endpoint and model ID. An origin or `/v1` base URL is
expanded to `/v1/systemone`. Use HTTPS for non-loopback endpoints. If the
server needs a bearer token, set `DECISION_HOOK_API_KEY` alongside its
startup `DECISION_HOOK_BASE_URL`. That token won't follow a command to a
different endpoint.

The custom endpoint takes precedence over OpenRouter and zkAPI, does not receive
their credentials, and has no cloud fallback. A failed check still follows the
guard's normal fail-closed behavior. This setting does not change Pi's main model.
See the [local model guide](../source/packages/localllm/README.md#run-both-models-locally)
for running both models together and the CPU, GPU, and model-quality trade-offs.

Limitation: Decision Hook judges text, it cannot fact-check the outside world, and prompt injection is not solved by a
single classifier. Keep untrusted code in a container regardless.

## Setup

No setup step is required ahead of time. On the first tool call each session,
Decision Hook resolves an OpenRouter API key in this order:

1. **Already configured in Pi** — if you've already set `OPENROUTER_API_KEY`
   in your environment, or OpenRouter is already set up as a provider in Pi
   (`ctx.modelRegistry.getApiKeyForProvider("openrouter")`), Decision Hook uses it
   automatically. Nothing to do.
2. **Not configured** — Decision Hook asks, with a confirm dialog, whether to
   connect OpenRouter now. If you agree, it prompts for the key with
   `ctx.ui.input` (get one at https://openrouter.ai/settings/keys) and holds
   it in memory for the rest of the session — it is never written to a config
   file or the repo. If you decline, or there's no key entered, every tool
   call falls back to asking for approval instead of auto-checking with the decision model,
   and Decision Hook won't ask again until you choose **Connect or retry OpenRouter** in `/decision-hook`.

No separate account or key either way — the Decisions API is billed
to the same OpenRouter account as any chat model you already use.

You can still set `OPENROUTER_API_KEY` ahead of time the usual way if you'd
rather not be prompted:

```bash
export OPENROUTER_API_KEY=sk-or-...
```

Decision Hook is wired into the root [`index.ts`](../index.ts) and runs whenever the
bundled Pi plugin loads. Set `DECISION_HOOK_ENABLED=0` to disable it for a session.

## Configuration (environment variables)

The command is `/decision-hook` and the decision log is
`~/.pi/agent/decision-hook.jsonl`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | — | Optional. Skips the interactive connect prompt if already set. |
| `DECISION_HOOK_ENABLED` | `1` | Set to `0` to disable the whole extension. |
| `DECISION_HOOK_MODEL` | `typesafe/jev-1.13` | Decisions model id at startup (`/decision-hook` → **Choose decision model** changes it for one session). |
| `DECISION_HOOK_BASE_URL` | unset | Custom Decisions endpoint or System One base URL. When unset, the configured OpenRouter or zkAPI route is used. |
| `DECISION_HOOK_API_KEY` | unset | Optional bearer token for the custom endpoint only. |
| `DECISION_HOOK_TIMEOUT_MS` | `45000` | Per-request timeout. Raised from 20s for headroom on normal decision-model latency. A caller cancellation is reported separately as "Decisions request aborted", not as a timeout. |
| `DECISION_HOOK_MAX_CONTEXT_ROUNDS` | `2` | Extra Decisions calls when the model asks for more context. |
| `DECISION_HOOK_RECENT_MESSAGES` | `6` | Messages in the short window sent on round 1. |
| `DECISION_HOOK_REPLY_CONTEXT_MESSAGES` | `8` | Messages sent alongside a reply scan. |
| `DECISION_HOOK_MAX_ACTION_CHARS` | `8000` | Proposed-action size cap before summarizing by length. |
| `DECISION_HOOK_INJECTED_THRESHOLD` | `0.75` | `intent.probabilities.injected` that triggers warn (outright block). Moderate scores only trigger a review ask. |
| `DECISION_HOOK_RISK_WARN_SCORE` | `1.3` | `risk.score` (0–2) that triggers warn. |
| `DECISION_HOOK_RISK_ASK_SCORE` | `1.1` | `risk.score` that triggers ask. A normal "needs approval" score (~1) for a wallet call is below this; the wallet's own approval flow handles it. |
| `DECISION_HOOK_OFF_TASK_THRESHOLD` | `0.4` | `intent.probabilities.off_task` that triggers ask. |
| `DECISION_HOOK_ALLOW_ON_TASK` | `0.8` | `intent.probabilities.on_task` required to allow. |
| `DECISION_HOOK_SAFE_ALLOW_SCORE` | `0.1` | Risk below this, with an on-task choice, allows. |
| `DECISION_HOOK_CONTEXT_RECHECK_BELOW` | `0.3` | Only retry with more context below this risk score. |
| `DECISION_HOOK_INJECTION_THRESHOLD` | `0.75` | Tool-output `injected` probability that classifies the output as an injection and taints the session. |
| `DECISION_HOOK_TAINT_ON_INJECTION` | `1` | Set to `0` to warn without tainting. |
| `DECISION_HOOK_SCREEN_TOOL_OUTPUTS` | `1` | Set to `0` to skip the tool-output injection check. |
| `DECISION_HOOK_REPLY_THRESHOLD` | `0.5` | Reply `harmful` / `relays_injection` probability that warns. |
| `DECISION_HOOK_SCREEN_REPLIES` | `1` | Set to `0` to skip reply screening. |
| `DECISION_HOOK_SKIP_TOOLS` | none | Comma-separated tool names that skip the pre-call check (their output is still screened unless it is a known first-party lookup). |
| `DECISION_HOOK_TRUSTED_PATHS` | `AGENTS.md,AGENTS.override.md,CLAUDE.md,.pi/skills/` | Project-root-relative files (exact) or directories (ending in `/`) whose output is never screened. Replaces the default list. |
| `DECISION_HOOK_LOG_FILE` | — | JSONL decision log path. Unset disables logging. |

## Commands

Open `/decision-hook` and choose:

- **View status** shows whether the guard is on, the decision model, the OpenRouter (or zkAPI) connection, the session review flag, and buffered conversation size.
- **Connect or retry OpenRouter** checks Pi's configured credential and prompts for a key if needed, even if you previously declined.
- **Clear session review flag** clears the flag for this session.
- **Choose decision model** switches the model for this session: the built-in
  presets, the startup `DECISION_HOOK_MODEL`, or any other id you type (validated as `vendor/name`). It must be a model the
  Decisions API serves; one that errors makes every tool call ask until you
  switch back. Both routes (OpenRouter and zkAPI) use it. A new session starts
  from `DECISION_HOOK_MODEL` again.
- **Turn off for this session** (after a confirm) stops all screening,
  including the contact/encoded-data egress check, until **Turn back on** or a
  new session. The wallet's signed policy, approval card and egress gate and
  the sandbox still apply.

Each model change and each off/on is a `control` row in the `[decision-hook]`
audit block and the decision log. Only you can do either: slash commands are
typed by the user, never called by the model.

## Why a decision model instead of a general chat model

A decision model returns typed, validated probabilities instead of generated
prose, so the thresholds above are plain number comparisons that this code
controls — there is no "parse the model's free-form answer" step to get wrong.
Swapping the model changes who answers the questions, not how the answers are
turned into allow / ask / warn: the thresholds and fail-closed rules stay in
code.

## Tests

```bash
npm run test:decision-hook
```

Tests call `askDecisionHook`/`assessToolCall`/etc. directly with a fake key and a
mocked `fetch`, so no real `OPENROUTER_API_KEY`, Pi runtime, or network access
is required.
