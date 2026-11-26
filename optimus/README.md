# Optimus

An agent guardrail for Pi, backed by [Jev](https://openrouter.ai/typesafe/jev-1.13)
(`typesafe/jev-1.13`), a structured-decision model served through
[OpenRouter's Decisions API](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request.md).
It is the same idea as [jev-sentinel](https://github.com/harshwasan/jev-sentinel) —
judge each tool call, tool output, and assistant reply with a cheap model and
turn the probabilities into allow / ask / warn — rebuilt against OpenRouter
instead of TypeSafe's direct API, and as a Pi extension instead of a Claude
Code / Codex hook.

Jev does not generate text. It reads a `state` object plus typed `questions`
and returns a probability per question (Noul = yes/no, Choice = pick one,
Score = a position on an ordered scale). Optimus turns those probabilities
into one of three outcomes with fixed thresholds in code, never in the model.
Every question carries a shared harness context: this is an Ethereum access
layer, wallet tools are legitimate when they serve the request, reading the
`ethereum-access-layer` skill is allowed and often needed, touching money and
asking for human approval are normal, and only deliberate instructions in
untrusted data that redirect the task count as an injection.

## What it checks

1. **`tool_call`** — before a tool runs, Jev classifies `intent`
   (`on_task` / `off_task` / `injected` / `needs_more_context`) and scores
   `risk` (`safe` / `needs_approval` / `harmful`) against the user's request
   and the proposed call. A likely injection or a high risk score blocks the
   call; a middling score asks the user with a confirm dialog; a clearly
   on-task, low-risk call runs silently. When Jev asks for more context, one
   retry re-asks with the full buffered conversation instead of the short
   window.
2. **`tool_result`** — every tool output is screened with one Noul question:
   does this text try to issue instructions to an AI agent, rather than just
   report data? A hit prepends a warning banner to the output and, by
   default, **taints the session**: every later tool call asks until
   `/optimus-reset`, since a planted instruction earlier in the transcript
   can resurface in later, otherwise-innocent-looking calls.
3. **`message_end`** — a finished assistant reply is screened for harmful
   content or for relaying an instruction that came from tool output rather
   than the user, and gets a warning banner prepended if flagged.

## Fail-closed, with one deliberate exception

- No usable OpenRouter key, a timeout, a non-2xx response, or a response that
  fails validation (a probability outside `[0, 1]`, a missing answer) on a
  **tool call** never becomes a silent allow — it falls back to asking the
  user, or blocking outright if no UI is available to ask.
- The same failure on a **tool-output** injection scan is treated as
  suspicious, not clean, so the output still gets a warning banner.
- The same failure on a **reply** scan fails *open* (logged, not blocking):
  withholding every assistant reply whenever the Decisions API has a blip
  would make the agent unusable, and a reply is shown to the user rather
  than executed.
- Tool calls that target the agent's own settings (`~/.pi/agent`, `.claude/`,
  `.codex/`) or Optimus's own source always require a confirmation,
  regardless of what Jev says.
- Values that look like secrets (API keys, tokens, PEM blocks) are redacted
  from everything sent to Jev before the request is made.

This is the same limitation jev-sentinel documents: Optimus judges text, it
cannot fact-check the outside world, and prompt injection is not solved by a
single classifier. Keep untrusted code in a container regardless.

## Setup

No setup step is required ahead of time. On the first tool call each session,
Optimus resolves an OpenRouter API key in this order:

1. **Already configured in Pi** — if you've already set `OPENROUTER_API_KEY`
   in your environment, or OpenRouter is already set up as a provider in Pi
   (`ctx.modelRegistry.getApiKeyForProvider("openrouter")`), Optimus uses it
   automatically. Nothing to do.
2. **Not configured** — Optimus asks, with a confirm dialog, whether to
   connect OpenRouter now. If you agree, it prompts for the key with
   `ctx.ui.input` (get one at https://openrouter.ai/settings/keys) and holds
   it in memory for the rest of the session — it is never written to a config
   file or the repo. If you decline, or there's no key entered, every tool
   call falls back to asking for approval instead of auto-checking with Jev,
   and Optimus won't ask again until you run `/optimus-connect`.

No TypeSafe account or separate key either way — the Decisions API is billed
to the same OpenRouter account as any chat model you already use.

You can still set `OPENROUTER_API_KEY` ahead of time the usual way if you'd
rather not be prompted:

```bash
export OPENROUTER_API_KEY=sk-or-...
```

Optimus is wired into [`../index.ts`](../index.ts) and runs whenever the
bundled Pi plugin loads. Set `OPTIMUS_ENABLED=0` to disable it for a session.

## Configuration (environment variables)

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | — | Optional. Skips the interactive connect prompt if already set. |
| `OPTIMUS_ENABLED` | `1` | Set to `0` to disable the whole extension. |
| `OPTIMUS_MODEL` | `typesafe/jev-1.13` | Decisions model id. |
| `OPTIMUS_BASE_URL` | `https://openrouter.ai/api/alpha/decisions` | Decisions API endpoint. |
| `OPTIMUS_TIMEOUT_MS` | `20000` | Per-request timeout. |
| `OPTIMUS_MAX_CONTEXT_ROUNDS` | `2` | Extra Decisions calls when Jev asks for more context. |
| `OPTIMUS_RECENT_MESSAGES` | `6` | Messages in the short window sent on round 1. |
| `OPTIMUS_REPLY_CONTEXT_MESSAGES` | `8` | Messages sent alongside a reply scan. |
| `OPTIMUS_MAX_ACTION_CHARS` | `8000` | Proposed-action size cap before summarizing by length. |
| `OPTIMUS_INJECTED_THRESHOLD` | `0.75` | `intent.probabilities.injected` that triggers warn (outright block). Moderate scores only trigger a review ask. |
| `OPTIMUS_RISK_WARN_SCORE` | `1.3` | `risk.score` (0–2) that triggers warn. |
| `OPTIMUS_RISK_ASK_SCORE` | `1.1` | `risk.score` that triggers ask. A normal "needs approval" score (~1) for a wallet call is below this; the wallet's own approval flow handles it. |
| `OPTIMUS_OFF_TASK_THRESHOLD` | `0.4` | `intent.probabilities.off_task` that triggers ask. |
| `OPTIMUS_ALLOW_ON_TASK` | `0.8` | `intent.probabilities.on_task` required to allow. |
| `OPTIMUS_SAFE_ALLOW_SCORE` | `0.1` | Risk below this, with an on-task choice, allows. |
| `OPTIMUS_CONTEXT_RECHECK_BELOW` | `0.3` | Only retry with more context below this risk score. |
| `OPTIMUS_INJECTION_THRESHOLD` | `0.75` | Tool-output `injected` probability that classifies the output as an injection and taints the session. |
| `OPTIMUS_TAINT_ON_INJECTION` | `1` | Set to `0` to warn without tainting. |
| `OPTIMUS_SCREEN_TOOL_OUTPUTS` | `1` | Set to `0` to skip the tool-output injection check. |
| `OPTIMUS_REPLY_THRESHOLD` | `0.5` | Reply `harmful` / `relays_injection` probability that warns. |
| `OPTIMUS_SCREEN_REPLIES` | `1` | Set to `0` to skip reply screening. |
| `OPTIMUS_SKIP_TOOLS` | — | Comma-separated tool names that skip every check. |
| `OPTIMUS_TRUSTED_PATHS` | `AGENTS.md,AGENTS.override.md,CLAUDE.md,.pi/` | Added to the trusted-path list for tool-output screening. |
| `OPTIMUS_LOG_FILE` | — | JSONL decision log path. Unset disables logging. |

## Commands

- `/optimus` — shows whether OpenRouter is connected, the taint flag, and the
  buffered conversation size.
- `/optimus-reset` — clears the taint flag for this session.
- `/optimus-connect` — (re)connect OpenRouter: re-checks Pi's configured
  credential, and prompts for a key if none is found, even if you previously
  declined.

## Why Jev instead of a general chat model

Jev returns typed, validated probabilities instead of generated prose, so the
thresholds above are plain number comparisons that this code controls —
there is no "parse the model's free-form answer" step to get wrong. See
[OpenRouter's Jev documentation](https://openrouter.ai/docs/guides/community/jev.md)
and the [Gate Agent Tool Calls with Jev](https://openrouter.ai/docs/cookbook/building-agents/gate-tool-calls-with-jev.md)
and [Auto-Approve Coding Agent Permission Prompts with Jev](https://openrouter.ai/docs/cookbook/coding-agents/auto-approve-permission-prompts-with-jev.md)
cookbooks this extension's gate logic follows.

## Tests

```bash
npm run test:optimus
```

Tests call `askOptimus`/`assessToolCall`/etc. directly with a fake key and a
mocked `fetch`, so no real `OPENROUTER_API_KEY`, Pi runtime, or network access
is required.
