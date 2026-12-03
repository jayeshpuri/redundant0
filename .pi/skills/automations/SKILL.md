---
name: automations
description: Schedule recurring tasks, timed prompts, cron jobs, event-triggered work, and human-signed deferred payments. Use for ANY request to do something later, repeatedly, on a schedule, in N minutes, every hour/day, weekdays at 9, when an event arrives, when a condition is met, or when the user says "set a task", "remind me", "pay later", "wait and then pay", "set an automation", or asks to list/cancel/modify scheduled work. Covers the automation_* codemode tools and what to do when an automation fires.
---

# Automations: schedule it, then do it when it fires

Durability lives in local state and a scheduler; you talk to it through the
`automation_*` tools **inside `codemode`**. Slash commands (`/automations`) are
for the user — you cannot run them, but you can tell the user to use them to
inspect or cancel a job.

Load the `ethereum-access-layer` skill first when an automation involves the
wallet (payments, balances, recipients). See that skill for
`resolve_recipient`, `prepare_payment` and envelope unwrapping.

## Which tool to call

| Need | Tool (in `codemode`) |
|---|---|
| Schedule anything | `tools.automation_create({ name, trigger, action, ... })` |
| See what is scheduled / its status | `tools.automation_list({})` |
| Stop / restart a job | `tools.automation_pause({ id })` / `tools.automation_resume({ id })` |
| Change its label or saved state | `tools.automation_update({ id, state?, name? })` |
| Cancel permanently | `tools.automation_delete({ id })` |
| Push an `event` trigger | `tools.automation_emit({ server, event, args?, data? })` |
| Mark a `condition` trigger met | `tools.automation_fulfill({ id, reason })` — **condition triggers only** |

Tool names are flat: OpenCode's `tools.automation.create()` is
`tools.automation_create()` here. If a signature is unclear, run
`return await describeTool("automation_create");` inside codemode — do **not**
read the extension source to learn the API.

## Triggers (when it runs)

```js
{ type: "at", at: "in 5 minutes" }                       // once; also ISO "2026-12-01T09:00"
{ type: "every", every: "90 seconds" }                   // repeating interval
{ type: "cron", cron: "0 9 * * 1-5", tz: "America/New_York" } // weekdays 9am local
{ type: "event", server: "pi-wallet", event: "payment_received" }
{ type: "condition", statement: "CI build 918 is green" } // you fulfill it after verifying
```

`at` values are frozen to an absolute time at creation. `cron` is five fields
(minute hour day-of-month month day-of-week); `*/n`, ranges, lists and names
work. `event` supports `server: "*"` to match any server.

## Actions (what it does)

```js
{ type: "prompt", prompt: "Check ETH price and report when above 4000.", deliverAs: "followUp" }
{ type: "code", code: "const s = await tools.mcp__pi_wallet__wallet_status({}); return s;" }
{ type: "shell", command: "echo done", args: [] }
{ type: "payment", to: "0x…", amount: "0.1", token: "ETH", memo?: "invoice 42" }
```

- **`prompt` / `code`: recurring tasks.** No popup. Each run receives its run
  number, previous outcome and saved JSON state. Use `automation_update({
  id, state })` inside a run to carry memory forward (8 KB cap).
- **`shell`: unattended command.** Scheduling shows a human popup once; the
  permission is reused on every run.
- **`payment`: human-signed authorization.** Scheduling shows a popup that
  signs a scoped authorization (recipient, max amount, token, chain, expiry,
  use limit). The card says the permission is reused throughout. The signed
  wallet policy remains the final gate on the actual transfer.

## Rules (always)

1. **Make the trigger match the request.** "In 5 minutes" → `at`. "Every hour"
   → `every`. "Weekdays at 9" → `cron`. "When X happens" → `event` or
   `condition`. Do not use `condition` as a placeholder for a timer.
2. **`condition` is only required for a payment with a `condition` trigger.**
   For `at` / `every` / `cron` / `event` payments omit it — the scheduler
   releases the authorization when it fires. A `condition` string on a
   time-triggered payment is not something you must verify.
3. **`automation_fulfill` is ONLY for `trigger.type === "condition"`.** Never
   call it for `at`, `every`, `cron` or `event` jobs — it returns
   `no active condition automation` because those already fired themselves.
4. **When an automation fires, follow its message exactly, once.** It contains
   the complete instruction and the exact arguments. Do not re-check the
   clock, re-read the schedule, re-list jobs to "confirm" it, or call
   `automation_fulfill`. Do not retry a failed money-moving call — report it.
5. **Names need resolving first.** For a payment automation to a name or ENS,
   call `resolve_recipient({ input, kind: "public" })` and put the returned
   address in `action.to`. For a saved contact you can also pass the name
   and `chainId` to `automation_create`; it resolves the name locally before
   review and signs the address, not the changeable contact label. If multiple
   contacts match, ask which one the user means.
6. **A denied popup stops the task.** If the human declines the card, report
   that nothing was created. Never re-submit the same request to get a second
   prompt.
7. **Recurring state is yours to manage.** If a run should skip work already
   done, write the marker with `automation_update` so the next run sees it.
8. **Tell the user the id and how to cancel.** `automation_create` returns the
   id and next due time; mention `/automations delete <id>` if they may want
   to stop it.

## When a payment automation fires — worked example

The scheduler sends a user message like:

```
Automation "Send Janus 0.1 ETH in 5 minutes" fired.
Trigger: at.
Signed authorization: payauth_…
Scope: up to 0.1 ETH to 0x….
Call tools.mcp__pi_wallet__prepare_payment exactly once with these fields, unchanged: {...}
Do NOT call automation_fulfill now: it only applies to condition triggers...
```

Do exactly this, in one codemode call:

```js
const res = await tools.mcp__pi_wallet__prepare_payment({
  to: "0x…", amount: "0.1", token: "ETH", waitForFinal: true,
});
const text = typeof res === "string" ? res : res?.content?.[0]?.text ?? "";
return JSON.parse(text); // report terminal status and txHash
```

Do **not** call `automation_list`, `date`, or `automation_fulfill` first. The
scheduler already verified the trigger and released exactly one use.

For a **`condition`** payment, the order is instead: verify the condition from
real tool data → `automation_fulfill({ id, reason })` → the fire message arrives
→ perform `prepare_payment` exactly once. Do not call `automation_fulfill`
after the fire message; it already happened.

## Troubleshooting

- **`rg: command not found`** in sandboxed `bash`: use `grep -rn`, or better,
  do not read source at all — this skill and `describeTool(...)` cover the API.
- **Decision Hook asks for review** on an automation tool: answer honestly. Tool
  calls with side effects are judged; that is expected.
- **"no active condition automation"**: you called `automation_fulfill` on a
  time/event job. Ignore it — the job already fired; just do what its message
  says.
- **The user cannot find a job**: tell them `/automations` lists all jobs and
  `/automations show <id>` displays one (the MAC is redacted).

Reference: [`docs/automations.md`](../../../docs/automations.md) for the
full record shape, state files and scheduler limits.
