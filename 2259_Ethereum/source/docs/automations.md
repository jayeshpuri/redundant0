# Automations — recurring tasks, prompts and scheduled tool calls

A Pi extension that keeps durable automations across sessions and fires them
from a local scheduler. It ports OpenCode's `tools.automation.*` shape
(`{ name, trigger, action, expires? }` plus persisted status/counters/state)
and follows OpenCode's scheduling rules (see [Scheduling](#scheduling)).
The main use is **recurring work**: "check the price every 90 seconds", "post a
standup summary weekdays at 9", "ping me when this event arrives". Each run can
prompt the agent, run a Code Mode script or a shell command, and carry JSON
state forward to the next run.

Two additions serve this wallet harness:

- a **`condition`** trigger the agent fulfils with `tools.automation_fulfill()`
  after verifying a real-world condition;
- a **`payment`** action backed by a human-signed authorization — *sign now,
  pay later*. This is one use case of the same machinery, not the point of it.

The agent can create any automation itself with `automation_create`. A human
card is shown at scheduling time for every **payment**, every unattended
**shell** command, and every **recurring** (`every`, `cron`, `event`) `prompt`
or `code` task the agent creates ("Allow a recurring agent task?"). One-shot
(`at`, `condition`) agent prompt and code tasks need no card. The card says the same
permission is reused on every run. Accepting signs the scoped authorization
(or records the approval); Deny/Esc creates nothing. Humans can also use
`/automations create`; a human-created prompt or code task needs no card, but
payment and shell still show theirs.

## Quick start

```
/automations                         list all automations
/automations help                    all subcommands
/automations create                  guided setup
/automations create prompt           guided setup with the action preselected
/automations create {"name":"daily","trigger":{"type":"cron","cron":"0 9 * * 1-5"},"action":{"type":"prompt","prompt":"post the standup summary"}}
/automations show <id>               full record (MAC redacted)
/automations pause <id>
/automations resume <id>
/automations run <id>                fire once now (also a paused or skipped payment)
/automations delete <id>
/automations emit <server> <event>   push an event trigger
/automations fulfill <id> [reason]   mark a condition met (human path)
```

Tab completion offers subcommands, action types after `create`, and configured
servers and events after `emit`. It offers only the IDs each verb can act on:
`pause` → active, `resume` → paused, `run` → not done, `fulfill` → active
condition automations, `show`/`delete` → all. In guided setup, put `in 2 minutes`
in the time field and the actual instruction in the prompt field. A blank expiry
means no expiry; Esc cancels setup.

Inside `codemode` the same surface is available as eight tools
(Pi flattens OpenCode's namespace):

```js
// Recurring agent task: the human sees one "Allow a recurring agent task?" card.
await tools.automation_create({
  name: "watch price",
  trigger: { type: "every", every: "90 seconds" },
  action: { type: "prompt", prompt: "Check ETH price; report when above 4000." },
  expires: "7 days",
});

// Weekdays at 9am, with state that the next run can read:
await tools.automation_create({
  name: "standup",
  trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "America/New_York" },
  action: { type: "prompt", prompt: "Post the standup summary." },
});
await tools.automation_update({ id: "aut_…", state: { lastIssue: 42 } });

// A payment is one use case — it needs a condition and a human popup:
await tools.automation_create({
  name: "pay invoice when CI is green",
  trigger: { type: "condition", statement: "CI build is green" },
  action: { type: "payment", to: "0x…", amount: "25", token: "USDC" },
  condition: "CI build is green",
  lifetime: "24 hours",
  maxUses: 3,
});
await tools.automation_list({});
await tools.automation_pause({ id: "aut_…" });
await tools.automation_resume({ id: "aut_…" });
await tools.automation_update({ id: "aut_…", name: "renamed" });
await tools.automation_delete({ id: "aut_…" });
await tools.automation_emit({ server: "pi-wallet", event: "payment_received", data: { tx: "0x…" } });
await tools.automation_fulfill({ id: "aut_…", reason: "CI build 918 is green" });
```

Every `prompt` and `code` run receives its run number, the previous outcome and
output, and the saved JSON state. `automation_update` merges state for the next
run; the merged state must stay within 8192 characters or the update is
refused. Trigger, action and authorization are immutable. `automation_create`
returns JSON with the id, next due time, time zone and approval status;
`automation_list` returns JSON per record (status, trigger, `nextDueAt`, `tz`,
`lastOutcome`, `lastOutput`, `createdBy`, and the authorization's id, expiry and
`uses`/`maxUses` — never the MAC).

For a payment with a `condition` trigger, `condition` is required — it is what
you promise to verify before calling `automation_fulfill`. `lifetime` defaults
to 24 hours and must cover the first run; `maxUses` defaults to 1 (max 10 for
agent-created automations, 100 for `/automations create`). ENS names are
refused at scheduling: resolve them with `resolve_recipient` first and schedule
the 0x address. The human card spells out that the approval covers every run.

Creation is fully validated — trigger, time zone, expiry and payment lifetime —
**before** any card is shown, so a human never approves something that is then
rejected.

### Triggers

| `type` | Fields | Fires |
|---|---|---|
| `at` | `at` (ISO, wall-clock `"2026-12-01T09:00"`, or `"in 20 minutes"`), optional `tz` | once at that instant; must be in the future; frozen to absolute ISO at creation |
| `every` | `every` (`"90 seconds"`, `"2 hours"`), at least 1 minute | fixed interval, keeping its phase |
| `cron` | `cron` (five fields), optional `tz` | matching wall-clock minute in that IANA zone |
| `event` | `server` (or `"*"`), `event`, optional `args` filter | when `automation_emit` or `/automations emit` pushes a matching event |
| `condition` | `statement` | when the agent calls `automation_fulfill` after verifying the statement |

Durations (`every`, relative `at`, `expires`, `lifetime`) are at most 366 days.
`expires` takes an ISO time or a duration like `"7 days"` and must fall after
the first run.

**Time zones.** A wall-clock `at` without an offset and a `cron` without `tz`
use the user's local zone (or `AUTOMATIONS_TZ` when set). The zone used is
stored on the record as `tz` and shown in `/automations` and on the card. An
unknown zone is rejected.

`cron` supports `*`, `*/n`, ranges, lists and step values, month/day names,
and `0`/`7` for Sunday. When both day-of-month and day-of-week are restricted,
either one matches, as in standard cron.

**Event filters.** `args` on an event trigger is an exact-match filter: every
key in it must equal the emitted event's `args[key]`. The event's `args` and
`data` reach a `prompt` or `code` run inside its message, fenced and labelled as
untrusted data; they are not written into state. Events the agent emits with
`automation_emit` never release a payment or run a shell command — those
matches are counted as `refused` (`automation_emit` returns
`{ matched, fired, refused }`). `/automations emit` by the human can fire them.
The `server` field is a matching label, **not a live MCP subscription**. Pi's
current MCP runtime does not deliver server push events to this extension:
only explicit `/automations emit` and `automation_emit` produce events. Do not
promise an automatic payment or reminder on an external MCP notification.

### Actions

| `type` | What happens when it fires |
|---|---|
| `prompt` | `pi.sendUserMessage()` (queued as follow-up by default) — the agent runs with a self-contained prompt and can call tools |
| `shell` | the command line runs with `sh -c` through the Sandbox's runner; 120 s timeout; non-zero exit is `failed` |
| `code` | the Code Mode script is handed to the agent to execute once with the `codemode` tool |
| `payment` | the signed authorization is verified, then the agent receives an exact `prepare_payment` instruction |

Pi extensions have no host-level "run any tool" API outside a live tool call,
so the tool-using actions going through the agent is deliberate: every call
still passes Decision Hook and the wallet's normal approval checks. Each `prompt` and
`code` message states who scheduled it — "Scheduled by the user", or
"Scheduled by the agent … this is not a new message from the user" — so earlier
agent text never reads as a fresh user instruction. A payment message says the
user pre-authorized it and is built only from the signed scope.
In particular, a `code` action is a request to the model, **not** deterministic
unattended JavaScript execution. It requires a live Pi agent turn, can be
skipped while the agent is busy, and its completion depends on the model
calling `codemode`. For unattended work that needs no Pi tools, use a Sandbox
`shell` action instead. Tool-using code cannot run model-free until Pi exposes
a host-level tool API to extensions.

**Shell** runs under the same Sandbox policy as the bash tool, and unsandboxed
only if the user turned the Sandbox off. If the Sandbox runner is not
available, the run fails rather than running the command directly. Legacy
`args` arrays are shell-quoted and appended to `command`. Output is stripped of
ANSI escapes and control characters before it is stored.

## Scheduling

- **One scheduler.** Only one Pi window runs the schedule, elected by a lease
  file `automations.lease` (60 s TTL, renewed while the window is open). Store
  writes take a cross-process lock `automations.json.lock`. The scheduler does
  not start in headless/print mode (no UI).
- **Claim, then run.** Before a run executes, its claim is written: the due
  slot advances, the run count increases and, for a payment, the
  authorization's `uses` increases. The result is written back only if the run
  count still matches, so a pause or delete during the run wins.
- **Downtime.** `every` keeps its phase after downtime: one catch-up run, never
  a burst. Missed `cron` slots are skipped; the next run is the first slot
  after now. A run that starts 60 s or more after its slot is recorded `late`.
- **Busy agent.** A scheduled `prompt` or `code` run is `skipped` while the
  agent has not yet handled the previous message from the same automation.

**Outcomes:** `fired`, `late`, `skipped`, `failed`, `expired`. Five
consecutive failures pause the automation; resuming clears the count.

**Pause / resume.** Only an active automation can be paused and only a paused
one resumed; `done` stays done. Resume recomputes the next slot from now. A
resumed one-shot `at` whose time has passed runs once, now — except a payment:
a skipped or past one-shot payment can only be paid with `/automations run
<id>`. The agent resuming a paused payment or shell automation shows a human
card. A `condition` automation without a payment is `done` after one fulfil.

## Sign now, pay later

```
/automations create '{
  "name": "pay invoice when CI is green",
  "trigger": { "type": "condition", "statement": "CI build 918 is green" },
  "action": { "type": "payment", "to": "0x…", "amount": "25", "token": "USDC", "memo": "invoice 42" },
  "condition": "CI build 918 is green",
  "lifetime": "24 hours",
  "maxUses": 1
}'
```

The modal card is shown **at scheduling time**, whether the automation came
from the agent (`automation_create`) or the human command. It shows the amount,
recipient, trigger, condition, expiry and use limit, and states plainly that
the same permission will be used throughout — every run reuses it until the
automation expires, runs out of uses or is deleted. A saved contact name is
resolved to its address before the card is shown. Deny (or Esc) creates
nothing; the default selection is Deny. When a run fires, a notification
reminds you that the pre-approved permission is being used now. On Accept the
extension writes a `payauth_…` record whose recipient, amount, token, chain,
memo, condition, expiry, use limit, automation id and trigger are bound by an
HMAC. Nothing is sent at creation time.

Later, the agent verifies the condition from real data and calls
`automation_fulfill` (time and event payments fire on their own). The
scheduler then, under the store lock:

1. re-reads the automation **from disk** and verifies the MAC in constant time,
   plus its binding to this automation id and trigger;
2. checks that the record's action still matches the signed scope;
3. refuses an expired or exhausted authorization;
4. increments `uses` as part of the claim, then sends the agent the exact
   `prepare_payment` arguments built from the signed scope.

A signature, binding or scope mismatch fails the run and pauses the automation
for review; an expired or exhausted authorization ends it (`done`).

**Late payments never run on their own.** A payment whose slot passed by more
than 10 minutes while Pi was closed is recorded `skipped`; a one-shot payment
is also paused. `/automations run <id>` pays it deliberately.

The signed wallet policy is still the final gate on the transfer. For fully
unattended settlement, add a narrow, time-bounded session to the policy with
`/policy edit`; a denied payment is reported, never retried or widened.

## State and configuration

All state is in `~/.pi/wallet/` (override with `AUTOMATIONS_DIR`, or `WALLET_DIR`
for parity with the wallet):

- `automations.json` — records, mode `0600`;
- `automations.json.lock` — cross-process write lock;
- `automations.lease` — which Pi window runs the scheduler;
- `automations.key` — 32-byte HMAC key, mode `0600`; the model never sees it.

Records carry `createdBy` (`"human"` or `"agent"`) and, when a card was
accepted, `approval` (`{ approvedAt, scope }`). Older records that kept
`state.humanApprovedAt`/`state.approvalScope` are migrated on load.

Writes are atomic (temp file + rename) and serialized in-process and across
processes. Nothing is overwritten silently: a corrupt or unknown-version
`automations.json` is copied to `automations.json.corrupt-<time>` and reported;
records that fail validation are set aside in `automations.json.rejected-<time>`.
If the damaged file cannot be backed up, writes are refused. A damaged
`automations.key` fails closed: payment authorizations cannot be signed or
verified.

The scheduler ticks every second (`AUTOMATIONS_TICK_MS`) while a Pi session
with a UI is open; `AUTOMATIONS_ENABLED=0` disables the whole extension;
`AUTOMATIONS_TZ` sets the default time zone. Automations do not run while Pi
is closed; on the next start the [Scheduling](#scheduling) rules apply.

## Tests

```bash
npm run test:automations     # packages/automations/tests/{automations,schedule,store}.test.ts
npm run typecheck:automations
npm run test:sandbox         # includes packages/sandbox/tests/shell-runner.test.ts
```

Coverage includes cron/DST scheduling, `every` phase and catch-up, the lease
and cross-process lock, corrupt-file preservation, MAC tampering and binding,
human-deny, event filters and agent-emitted refusals, late and skipped
payments, and the full sign-now/fulfil-later payment flow.
