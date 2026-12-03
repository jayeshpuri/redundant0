# Automations — recurring tasks, prompts and scheduled tool calls

A Pi extension that keeps durable automations across sessions and fires them
from a local scheduler. It ports OpenCode's `tools.automation.*` shape
(`{ name, trigger, action, expires? }` plus persisted status/counters/state).
The main use is **recurring work**: "check the price every 90 seconds", "post a
standup summary weekdays at 9", "ping me when this event arrives". Each run can
prompt the agent, run a Code Mode script or a shell command, and carry JSON
state forward to the next run.

Two additions serve this wallet harness:

- a **`condition`** trigger the agent fulfils with `tools.automation_fulfill()`
  after verifying a real-world condition;
- a **`payment`** action backed by a human-signed authorization — *sign now,
  pay later*. This is one use case of the same machinery, not the point of it.

The agent can create any automation itself with `automation_create`. Recurring
`prompt` and `code` jobs need no popup. When a job involves a **payment** or an
unattended **shell** command, the tool shows a human popup at scheduling time
and says explicitly that the same permission is reused on every run. Accepting
signs the scoped authorization (or records the shell consent); Deny/Esc creates
nothing. Humans can also use `/automations create`.

## Quick start

```
/automations                         list all automations
/automations help                    all subcommands
/automations create                  guided setup
/automations create '{"name":"daily","trigger":{"type":"cron","cron":"0 9 * * 1-5"},"action":{"type":"prompt","prompt":"post the standup summary"}}'
/automations show <id>               full record (MAC redacted)
/automations pause <id>
/automations resume <id>
/automations run <id>                fire once now
/automations delete <id>
/automations emit <server> <event>   push an event trigger
/automations fulfill <id> [reason]   mark a condition met (human path)
```

Inside `codemode` the same surface is available as eight tools
(Pi flattens OpenCode's namespace):

```js
await tools.automation_create({
  name: "watch price",
  trigger: { type: "every", every: "90 seconds" },
  action: { type: "prompt", prompt: "Check ETH price; report when above 4000." },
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
the saved JSON state. `automation_update` merges state for the next run (8 KB
limit); trigger, action and authorization are immutable. Recurring `prompt` and
`code` jobs need no human popup.

For `payment`, `condition` is required — it is what you promise to verify before
calling `automation_fulfill`. `lifetime` defaults to 24 hours and `maxUses` to 1
(max 10 for agent-created automations). The human card spells out that the
approval covers every run, and the same card is used by `/automations create`.

### Triggers

| `type` | Fields | Fires |
|---|---|---|
| `at` | `at` (ISO or `"in 20 minutes"`) | once at that instant; relative values are frozen to absolute at creation |
| `every` | `every` (`"90 seconds"`, `"2 hours"`) | fixed interval from the last run |
| `cron` | `cron` (five fields), optional `tz` | matching wall-clock minute in that IANA zone |
| `event` | `server`, `event`, optional `args` | when `automation_emit` pushes that event (or `/automations emit`) |
| `condition` | `statement` | when the agent calls `automation_fulfill` after verifying the statement |

`cron` supports `*`, `*/n`, ranges, lists and step values, month/day names,
and `0`/`7` for Sunday. When both day-of-month and day-of-week are restricted,
either one matches, as in standard cron.

### Actions

| `type` | What happens when it fires |
|---|---|
| `prompt` | `pi.sendUserMessage()` — the agent runs with a self-contained prompt and can call tools |
| `shell` | `pi.exec()` — runs in-process, unattended, 120 s timeout; non-zero exit is recorded as `failed` |
| `code` | the Code Mode script is handed to the agent to execute once with the `codemode` tool |
| `payment` | the signed authorization is verified, then the agent receives an exact `prepare_payment` instruction |

Pi extensions have no host-level "run any tool" API outside a live tool call,
so the tool-using actions going through the agent is deliberate: every call
still passes Decision Hook and the wallet approval bridge. The scheduler and shell
actions do not need an agent turn.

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
recipient, condition, expiry and use limit, and states plainly that the same
permission will be used throughout — every run reuses it until the automation
expires, runs out of uses or is deleted. Deny (or Esc) creates nothing; the
default selection is Deny. When a run fires, a notification reminds you that
the pre-approved permission is being used now. On Accept the
extension writes a `payauth_…` record whose recipient, amount, token, chain,
memo, condition, expiry and use limit are bound by an HMAC. Nothing is sent at
creation time.

Later, the agent verifies the condition from real data and calls
`automation_fulfill`. The scheduler then:

1. re-reads the automation **from disk** and verifies the MAC in constant time;
2. refuses an expired or exhausted authorization;
3. sends the agent the exact, unchanged `prepare_payment` arguments;
4. increments `uses` only after a successful hand-off.

The signed wallet policy is still the final gate on the transfer. For fully
unattended settlement, add a narrow, time-bounded session to the policy with
`/policy edit`; a denied payment is reported, never retried or widened.

## State and configuration

All state is in `~/.pi/wallet/` (override with `AUTOMATIONS_DIR`, or `WALLET_DIR`
for parity with the wallet):

- `automations.json` — records, mode `0600`;
- `automations.key` — 32-byte HMAC key, mode `0600`; the model never sees it.

Writes are serialized in-process and atomic (temp file + rename). Malformed
records are dropped on load; a corrupt file degrades to an empty store.
The scheduler ticks every second (`AUTOMATIONS_TICK_MS`) while a Pi session is
open; `AUTOMATIONS_ENABLED=0` disables the whole extension. Automations do not
run while Pi is closed — on the next `session_start` a due `every`/`cron`
record fires once and is marked `late` when it was more than five minutes overdue.

## Tests

```bash
npm run test:automations
npm run typecheck:automations
```

Coverage includes cron/DST scheduling, MAC tampering, human-deny, event
triggers, scheduler firing, and the full sign-now/fulfil-later payment flow.
