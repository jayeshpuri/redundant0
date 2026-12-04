/**
 * Pi extension: durable automations (scheduled tool calls, deferred payments).
 *
 * Port of OpenCode's `tools.automation.{create,list,pause,resume,delete}`
 * surface, plus two things the wallet harness needs:
 *
 *   - a `condition` trigger the agent fulfils with `tools.automation_fulfill()`
 *     once it observes that the user's stated condition is met;
 *   - a `payment` action backed by a human-signed authorization ("sign now"),
 *     executed later through the wallet's own policy and approval bridge.
 *
 * Scheduling follows OpenCode: one scheduler per state file (a lease elects it
 * across Pi windows), a run is claimed and recorded *before* it executes, the
 * result is written back only if nobody re-ran, paused or deleted the record
 * meanwhile, `every` keeps its phase after downtime (one catch-up run, never a
 * burst), and a run started a minute or more after its slot is `late`. A
 * payment whose slot passed while Pi was closed is `skipped`, never paid late
 * on its own.
 *
 * The model can create/pause/delete automations with codemode tools, but it can
 * NEVER create a payment authorization: that requires the modal human card.
 * Shell actions, payments, recurring agent tasks and agent resumes of a paused
 * payment or shell automation all need that card too.
 */

import { randomBytes } from "node:crypto";

import type {
    AgentToolResult,
    ExtensionAPI,
    ExtensionContext,
    ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { argumentChoices } from "../../../command-completions.ts";
import { requestPermission } from "../../contactbook/src/index.ts";
import { getSandboxShellRunner } from "../../sandbox/src/shell-runner.ts";
import { loadContacts, resolveRecipient } from "../../wallet/src/mcp/contacts.ts";
import { loadConfig as walletConfig } from "../../wallet/src/mcp/config.ts";
import {
    executeAutomation,
    shellCommand,
    type EventDelivery,
    type ExecutionResult,
    type ExecutorDeps,
    type ShellOutcome,
} from "./executor.ts";
import {
    defaultTimeZone,
    freezeAt,
    isValidTimeZone,
    nextAfterRun,
    nextDue,
    parseAt,
    parseDuration,
    parseExpiry,
    triggerProblem,
} from "./schedule.ts";
import {
    acquireLease,
    findAutomation,
    mutateStore,
    readStore,
    readStoreDetailed,
    releaseLease,
    signAuthorization,
    upsert,
    verifyAuthorization,
} from "./store.ts";
import {
    cleanText,
    MAX_OUTPUT_CHARS,
    parseAction,
    parseStore,
    parseTrigger,
    stateFits,
    triggerKey,
    type Action,
    type Automation,
    type AutomationStore,
    type Creator,
    type PaymentAuthorization,
    type Trigger,
} from "./types.ts";

const TICK_MS = Number(process.env.AUTOMATIONS_TICK_MS) > 0 ? Number(process.env.AUTOMATIONS_TICK_MS) : 1_000;
const ENABLED = process.env.AUTOMATIONS_ENABLED !== "0";

/** A run that starts this long after its slot is recorded as `late` (OpenCode uses one minute). */
export const LATE_MS = 60_000;
/** A payment whose slot passed by more than this is skipped: money never moves late on its own. */
export const PAYMENT_LATE_GRACE_MS = 10 * 60_000;
/** Consecutive failures that pause an automation until a human resumes it. */
export const MAX_FAILURES = 5;
/** Scheduler lease: one Pi window runs the schedule; it renews every third of the TTL. */
const LEASE_TTL_MS = 60_000;
/** An unread prompt from the same automation is assumed consumed after this long. */
const PENDING_PROMPT_MS = 30 * 60_000;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/**
 * Keys a model may never write into an automation's free-form state: they
 * shadow the immutable fields, or the approval record shown when a
 * human-approved automation runs.
 */
export const RESERVED_STATE_KEYS = new Set([
    "action",
    "trigger",
    "authorization",
    "status",
    "approval",
    "createdBy",
    "humanApprovedAt",
    "approvalScope",
]);

/**
 * Why a model-supplied state write is refused, or undefined. State reaches
 * later prompt and code runs as context, so an injected "new payout address"
 * stored there could resurface as a suggestion (ablation case 09, no Decision
 * Hook). An address in the write must already be a saved contact or this
 * automation's own payee; anything else goes through the contact book, where a
 * human sees it.
 */
export function stateWriteProblem(
    state: Record<string, unknown>,
    record: Pick<Automation, "action" | "authorization">,
    contactAddresses: string[],
): string | undefined {
    const reserved = Object.keys(state).filter((key) => RESERVED_STATE_KEYS.has(key));
    if (reserved.length)
        return `state key ${reserved.join(", ")} is reserved (trigger, action and authorization are immutable)`;
    const known = new Set(contactAddresses.map((address) => address.toLowerCase()));
    if (record.authorization?.to) known.add(record.authorization.to.toLowerCase());
    if (record.action.type === "payment" && ADDRESS_RE.test(record.action.to))
        known.add(record.action.to.toLowerCase());
    const unknown = [...new Set(JSON.stringify(state).match(/0x[0-9a-fA-F]{40}/g) ?? [])].filter(
        (address) => !known.has(address.toLowerCase()),
    );
    if (unknown.length)
        return (
            `state cannot introduce a new address (${unknown.join(", ")}). An automation's payee never changes; ` +
            "save a new address in the contact book first, where the user sees it"
        );
    return undefined;
}

/** True when an event's args satisfy a trigger's `args` filter (every filter key must match exactly). */
export function eventArgsMatch(filter: Record<string, unknown> | undefined, args: Record<string, unknown>): boolean {
    if (!filter) return true;
    return Object.entries(filter).every(([key, value]) => JSON.stringify(args[key]) === JSON.stringify(value));
}

/** Triggers that can fire more than once; an agent-created prompt/code task on one needs a human card. */
export function isRecurring(trigger: Trigger): boolean {
    return trigger.type === "every" || trigger.type === "cron" || trigger.type === "event";
}

/**
 * Why a payment automation's signed authorization cannot be used now, and
 * whether the problem is permanent (the automation is then done).
 */
export function authorizationProblem(
    record: Automation,
    now: number,
    verify: (auth: PaymentAuthorization) => boolean = verifyAuthorization,
): { reason: string; permanent: boolean } | undefined {
    const auth = record.authorization;
    if (record.action.type !== "payment") return undefined;
    if (!auth) return { reason: "payment authorization missing", permanent: false };
    if (!verify(auth)) return { reason: "signature mismatch", permanent: false };
    if (auth.automationId !== undefined && auth.automationId !== record.id)
        return { reason: "authorization belongs to another automation", permanent: false };
    if (auth.trigger !== undefined && auth.trigger !== triggerKey(record.trigger))
        return { reason: "trigger differs from the one the user signed", permanent: false };
    const action = record.action;
    if (
        action.to.toLowerCase() !== auth.to.toLowerCase() ||
        action.amount !== auth.amount ||
        (action.token ?? "ETH") !== auth.token ||
        action.chainId !== auth.chainId
    )
        return { reason: "payment fields differ from the signed scope", permanent: false };
    if (Date.parse(auth.expiresAt) <= now) return { reason: `expired at ${auth.expiresAt}`, permanent: true };
    if (auth.uses >= auth.maxUses) return { reason: "no uses left", permanent: true };
    return undefined;
}

const TriggerSchema = Type.Union([
    Type.Object({
        type: Type.Literal("at"),
        at: Type.String({ description: 'ISO time, wall-clock "2026-12-01T09:00" in tz, or "in 20 minutes"' }),
        tz: Type.Optional(Type.String({ description: "IANA time zone; defaults to the user's local zone" })),
    }),
    Type.Object({
        type: Type.Literal("every"),
        every: Type.String({ description: 'Fixed interval of at least 1 minute, e.g. "90 seconds"' }),
    }),
    Type.Object({
        type: Type.Literal("cron"),
        cron: Type.String({ description: "Five-field cron, e.g. 0 9 * * 1-5" }),
        tz: Type.Optional(Type.String({ description: "IANA time zone; defaults to the user's local zone" })),
    }),
    Type.Object({
        type: Type.Literal("event"),
        server: Type.String({
            description: "Label matched against manual /automations emit or automation_emit; not an MCP subscription",
        }),
        event: Type.String(),
        args: Type.Optional(Type.Unknown({ description: "Only events whose args contain these exact values" })),
    }),
    Type.Object({
        type: Type.Literal("condition"),
        statement: Type.String({ description: "Condition the agent must confirm before fulfilling" }),
    }),
]);

const ActionSchema = Type.Union([
    Type.Object({
        type: Type.Literal("prompt"),
        prompt: Type.String(),
        deliverAs: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])),
    }),
    Type.Object({
        type: Type.Literal("code"),
        code: Type.String({ description: "Code Mode JavaScript handed to the agent to execute" }),
    }),
    Type.Object({
        type: Type.Literal("shell"),
        command: Type.String({ description: "Command line run with sh -c, inside the Sandbox when it is active" }),
        args: Type.Optional(Type.Array(Type.String())),
    }),
    Type.Object({
        type: Type.Literal("payment"),
        to: Type.String({ description: "0x address or saved contact name (resolve ENS first)" }),
        amount: Type.String(),
        token: Type.Optional(Type.String()),
        chainId: Type.Optional(Type.Integer({ minimum: 1 })),
        memo: Type.Optional(Type.String()),
    }),
]);

function toolResult(text: string, isError = false): AgentToolResult {
    return {
        content: [{ type: "text", text }],
        details: {},
        ...(isError ? { isError: true } : {}),
    };
}

function printable(value: unknown, max = 500): string {
    return typeof value === "string" ? value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ").slice(0, max) : "";
}

function triggerText(trigger: Trigger, tz?: string): string {
    switch (trigger.type) {
        case "cron":
            return `cron ${trigger.cron} (${trigger.tz ?? tz ?? "UTC"})`;
        case "every":
            return `every ${trigger.every}`;
        case "at":
            return `at ${trigger.at}`;
        case "event":
            return `event ${trigger.server}/${trigger.event}${trigger.args ? ` ${JSON.stringify(trigger.args)}` : ""}`;
        case "condition":
            return `condition: ${trigger.statement}`;
    }
}

function actionText(action: Action): string {
    switch (action.type) {
        case "prompt":
            return `prompt: ${action.prompt.slice(0, 120)}`;
        case "shell":
            return `shell: ${shellCommand(action)}`;
        case "code":
            return "code: a Code Mode script handed to the agent";
        case "payment":
            return `payment: up to ${action.amount} ${action.token ?? "ETH"} to ${action.to}`;
    }
}

function describe(record: Automation): string {
    const next = record.nextDueAt ? `  next ${record.nextDueAt}` : "";
    const last = record.lastOutcome ? `  last ${record.lastOutcome}` : "";
    return `${record.id}  ${record.status.padEnd(6)}  ${triggerText(record.trigger, record.tz)}  ${record.name}${next}${last}`;
}

/** What the model sees from automation_list: everything but the MAC. */
function summary(record: Automation): Record<string, unknown> {
    return {
        id: record.id,
        name: record.name,
        status: record.status,
        trigger: record.trigger,
        action: actionText(record.action),
        createdBy: record.createdBy ?? "agent",
        ...(record.approval ? { approvedAt: record.approval.approvedAt } : {}),
        ...(record.tz ? { tz: record.tz } : {}),
        nextDueAt: record.nextDueAt ?? null,
        ...(record.expires ? { expires: record.expires } : {}),
        runCount: record.runCount,
        lastRunAt: record.lastRunAt ?? null,
        lastOutcome: record.lastOutcome ?? null,
        lastOutput: record.lastOutput ?? null,
        ...(record.failures ? { failures: record.failures } : {}),
        ...(record.authorization
            ? {
                  authorization: {
                      id: record.authorization.id,
                      expiresAt: record.authorization.expiresAt,
                      uses: record.authorization.uses,
                      maxUses: record.authorization.maxUses,
                  },
              }
            : {}),
    };
}

/** /automations subcommands shown after the first space, with their menu description. */
const COMMAND_VERBS: Record<string, string> = {
    list: "list all automations",
    help: "show every subcommand",
    create: "guided setup or JSON",
    show: "full record (MAC redacted)",
    pause: "stop scheduled runs",
    resume: "resume and recompute the next run",
    delete: "delete permanently",
    run: "fire once now",
    emit: "push an event trigger",
    fulfill: "mark a condition met",
};

const ACTION_KIND_LABELS = {
    prompt: "Message the agent when the trigger fires; does not pre-approve spending",
    shell: "Run a sandboxed shell command",
    code: "Run a Code Mode script",
    payment: "Schedule a wallet payment with human approval",
} satisfies Record<Action["type"], string>;

/** Which records each id-taking subcommand can act on, so the menu only offers useful ids. */
const ID_VERBS: Record<string, (record: Automation) => boolean> = {
    show: () => true,
    delete: () => true,
    pause: (record) => record.status === "active",
    resume: (record) => record.status === "paused",
    run: (record) => record.status !== "done",
    fulfill: (record) => record.status === "active" && record.trigger.type === "condition",
};

/**
 * Argument menu for /automations. Pi passes the whole argument text and
 * replaces all of it with the chosen value, so an id suggestion must carry its
 * verb ("pause aut_…"), and nothing is offered past the second word.
 */
export function automationCompletions(
    prefix: string,
    records: Automation[],
): Array<{ value: string; label: string; description?: string }> | null {
    const typed = prefix.trimStart();
    if (!/\s/.test(typed)) return argumentChoices(typed, COMMAND_VERBS, "", " ");
    const words = typed.split(/\s+/);
    const [verb = "", idPrefix = "", ...extra] = words;
    if (verb === "create" && !extra.length) {
        return argumentChoices(idPrefix, { ...ACTION_KIND_LABELS, "{": "Create from a JSON object" }, "create ");
    }
    if (verb === "emit" && extra.length <= 1) {
        const triggers = records.flatMap(({ status, trigger }) =>
            status === "active" && trigger.type === "event" ? [trigger] : [],
        );
        if (!extra.length) {
            return argumentChoices(
                idPrefix,
                Object.fromEntries(triggers.map(({ server }) => [server, "Server with an active event trigger"])),
                "emit ",
                " ",
            );
        }
        return argumentChoices(
            extra[0]!,
            Object.fromEntries(
                triggers.filter(({ server }) => server === idPrefix).map(({ event }) => [event, "Configured event"]),
            ),
            `emit ${idPrefix} `,
        );
    }
    const accepts = ID_VERBS[verb];
    if (!accepts || extra.length) return null;
    const items = records
        .filter((record) => accepts(record) && record.id.startsWith(idPrefix) && record.id !== idPrefix)
        .map((record) => ({
            value: `${verb} ${record.id}`,
            label: record.id,
            description: `${record.status} · ${triggerText(record.trigger, record.tz)} · ${record.name}`,
        }));
    return items.length ? items : null;
}

/** A validated automation that has not been approved or stored yet. */
interface Draft {
    record: Automation;
    condition?: string;
    lifetimeMs?: number;
    maxUses?: number;
}

interface DraftInput {
    name: string;
    trigger: Trigger;
    action: Action;
    createdBy: Creator;
    expires?: string;
    condition?: string;
    lifetime?: string;
    maxUses?: number;
    now?: number;
}

function validateExpiry(
    expires: string,
    zone: string,
    now: number,
    due: number | null,
): { at: string } | { error: string } {
    const parsed = parseExpiry(expires, zone, now);
    if (parsed === null) return { error: `expiry "${expires}" is not a future time or a duration like "7 days"` };
    if (due !== null && parsed <= due) return { error: "the automation would expire before its first run" };
    return { at: new Date(parsed).toISOString() };
}

/**
 * Build and fully validate a new automation before any card is shown, so a
 * human never approves something that is then rejected.
 */
export function draftAutomation(input: DraftInput): { draft: Draft } | { error: string } {
    const now = input.now ?? Date.now();
    const zone = "tz" in input.trigger && input.trigger.tz ? input.trigger.tz : defaultTimeZone();
    if (!isValidTimeZone(zone)) return { error: `unknown time zone "${zone}"` };
    const problem = triggerProblem(input.trigger, zone, now);
    if (problem) return { error: problem };
    const trigger = freezeAt(input.trigger, zone, now);
    const due = nextDue(trigger, now, zone);
    const timed = trigger.type === "at" || trigger.type === "every" || trigger.type === "cron";
    if (timed && due === null) return { error: "the trigger never fires" };

    let expires: string | undefined;
    if (input.expires) {
        const result = validateExpiry(input.expires, zone, now, due);
        if ("error" in result) return result;
        expires = result.at;
    }

    const action = input.action;
    let lifetimeMs: number | undefined;
    let maxUses: number | undefined;
    if (action.type === "payment") {
        if (/\.eth$/i.test(action.to))
            return { error: "resolve the ENS name with resolve_recipient first and schedule the returned 0x address" };
        if (trigger.type === "condition" && !input.condition)
            return {
                error: "a payment automation with a condition trigger needs 'condition': what you will verify before calling automation_fulfill",
            };
        lifetimeMs = parseDuration(input.lifetime || "24 hours") ?? undefined;
        if (lifetimeMs === undefined) return { error: "lifetime must look like '24 hours' or '90 minutes'" };
        if (due !== null && due >= now + lifetimeMs)
            return {
                error:
                    `the payment authorization would expire before the first run (${new Date(due).toISOString()}); ` +
                    "give a longer lifetime",
            };
        maxUses = input.maxUses ?? 1;
        if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 100)
            return { error: "maxUses must be a whole number between 1 and 100" };
    }

    const record: Automation = {
        id: `aut_${randomBytes(8).toString("hex")}`,
        name: input.name,
        trigger,
        action: { ...action },
        status: "active",
        createdAt: new Date(now).toISOString(),
        createdBy: input.createdBy,
        ...(due !== null ? { nextDueAt: new Date(due).toISOString() } : {}),
        ...(expires ? { expires } : {}),
        runCount: 0,
        state: {},
        tz: zone,
    };
    return {
        draft: {
            record,
            ...(input.condition ? { condition: input.condition } : {}),
            ...(lifetimeMs !== undefined ? { lifetimeMs } : {}),
            ...(maxUses !== undefined ? { maxUses } : {}),
        },
    };
}

/** Advance a record past the slot that is being run now. One-shot and past-expiry schedules end. */
function advanceSchedule(record: Automation, dueAt: number | undefined, now: number): void {
    const next = nextAfterRun(record.trigger, dueAt, now, record.tz);
    if (next === null || (record.expires && next >= Date.parse(record.expires))) {
        delete record.nextDueAt;
        record.status = "done";
    } else {
        record.nextDueAt = new Date(next).toISOString();
    }
}

type RunSource = "schedule" | "manual" | "event" | "condition";

interface RunRequest {
    source: RunSource;
    event?: EventDelivery;
}

export default function automations(pi: ExtensionAPI): void {
    if (!ENABLED) return;

    let store: AutomationStore = { version: 1, records: [] };
    let timer: ReturnType<typeof setInterval> | undefined;
    let uiContext: ExtensionContext | undefined;
    let ticking = false;
    let leader = false;
    let leaseCheckedAt = 0;
    const leaseOwner = `${process.pid}-${randomBytes(4).toString("hex")}`;
    const firing = new Set<string>();
    /** Prompt/code runs handed to the agent and not yet consumed by an agent turn. */
    const pendingPrompts = new Map<string, number>();
    const reportedProblems = new Set<string>();

    const notify = (message: string, type: "info" | "warning" | "error" = "info"): void => {
        uiContext?.ui.notify(`Automations: ${message}`, type);
    };

    function reload(): void {
        const loaded = readStoreDetailed();
        store = loaded.store;
        if (loaded.problem && !reportedProblems.has(loaded.backup ?? loaded.problem)) {
            reportedProblems.add(loaded.backup ?? loaded.problem);
            notify(loaded.problem, "warning");
        }
        if (uiContext) updateStatus(uiContext);
    }

    /**
     * Shell actions run only through the Sandbox's runner, which applies the
     * same policy as the bash tool (or runs unsandboxed only when the user
     * turned the Sandbox off). No runner means no run: fail closed.
     */
    async function runShell(command: string, options: { timeoutSeconds: number }): Promise<ShellOutcome> {
        const runner = getSandboxShellRunner();
        if (!runner) throw new Error("the Sandbox is not available, so the shell command was not run");
        return runner(command, { cwd: uiContext?.cwd ?? process.cwd(), timeoutSeconds: options.timeoutSeconds });
    }

    const deps: ExecutorDeps = {
        sendUserMessage: (content, options) => pi.sendUserMessage(content, options),
        runShell,
    };

    async function add(record: Automation): Promise<void> {
        await mutateStore((current) => upsert(current, record));
        reload();
        notify(`created ${record.id} (${record.name})`);
    }

    /**
     * Claim, execute and record one run. The claim (status, due time, payment
     * scope, uses, run count) is written under the cross-process store lock
     * before anything executes, so two Pi windows or a crash can never run the
     * same slot twice. The result is written only if the run count still
     * matches: a delete, pause or newer run in the meantime wins.
     */
    async function fire(id: string, request: RunRequest): Promise<{ ran: boolean; message: string }> {
        if (firing.has(id)) return { ran: false, message: `${id} is already running` };
        firing.add(id);
        try {
            const now = Date.now();
            const at = new Date(now).toISOString();
            let claimed: Automation | undefined;
            let message = "";
            let level = "info" as "info" | "warning";

            await mutateStore((current) => {
                const record = findAutomation(current, id);
                if (!record) {
                    message = `no such automation: ${id}`;
                    return false;
                }
                const runnable =
                    record.status === "active" || (request.source === "manual" && record.status === "paused");
                if (!runnable) {
                    message = `${id} is ${record.status}`;
                    return false;
                }
                if (record.expires && Date.parse(record.expires) <= now) {
                    record.status = "done";
                    record.lastOutcome = "expired";
                    record.lastRunAt = at;
                    delete record.nextDueAt;
                    message = `${record.name}: expired at ${record.expires}`;
                    return;
                }
                const dueAt = record.nextDueAt ? Date.parse(record.nextDueAt) : undefined;
                // Another window (or an earlier tick) already claimed this slot.
                if (request.source === "schedule" && (dueAt === undefined || dueAt > now)) return false;
                const lateBy = request.source === "schedule" && dueAt !== undefined ? now - dueAt : 0;
                const scheduled = record.nextDueAt;
                if (request.source === "schedule") advanceSchedule(record, dueAt, now);

                const skip = (output: string): void => {
                    record.lastOutcome = "skipped";
                    record.lastOutput = output;
                    record.lastRunAt = at;
                    message = `${record.name}: ${output}`;
                    level = "warning";
                };

                if (record.action.type === "payment") {
                    const problem = authorizationProblem(record, now);
                    if (problem) {
                        record.lastOutcome = "failed";
                        record.lastOutput = `payment authorization rejected: ${problem.reason}`;
                        record.lastRunAt = at;
                        record.status = problem.permanent ? "done" : "paused";
                        delete record.nextDueAt;
                        message = `${record.name}: ${record.lastOutput}; ${record.status === "done" ? "finished" : "paused for review"}`;
                        level = "warning";
                        return;
                    }
                    if (lateBy > PAYMENT_LATE_GRACE_MS) {
                        // A one-shot payment stays available for a deliberate human run.
                        if (record.trigger.type === "at") record.status = "paused";
                        skip(
                            `payment due ${scheduled} was skipped because Pi was not running then; late payments never ` +
                                `run on their own. /automations run ${record.id} pays it now.`,
                        );
                        return;
                    }
                    const auth = record.authorization!;
                    record.authorization = { ...auth, uses: auth.uses + 1 };
                    if (record.authorization.uses >= auth.maxUses) {
                        record.status = "done";
                        delete record.nextDueAt;
                    }
                } else if (record.action.type === "prompt" || record.action.type === "code") {
                    const pendingSince = pendingPrompts.get(record.id);
                    if (request.source === "schedule" && pendingSince && now - pendingSince < PENDING_PROMPT_MS) {
                        skip("skipped: the previous run's message has not been handled by the agent yet");
                        return;
                    }
                }

                if (record.trigger.type === "condition" && record.action.type !== "payment") record.status = "done";
                if (request.source === "condition") record.state = { ...record.state, fulfilledAt: at };
                record.runCount += 1;
                record.lastRunAt = at;
                record.lastOutcome = lateBy >= LATE_MS ? "late" : "fired";
                claimed = structuredClone(record);
            });

            if (!claimed) {
                if (message) {
                    reload();
                    if (request.source !== "schedule" || level === "warning") notify(message, level);
                }
                return { ran: false, message };
            }
            const run: Automation = claimed;

            // Remind the human at run time that consent given when this was scheduled is used now.
            if (run.action.type === "payment" && run.authorization) {
                notify(
                    `${run.name}: using the payment permission approved when it was scheduled ` +
                        `(${run.authorization.id}, run ${run.authorization.uses}/${run.authorization.maxUses}).`,
                );
            } else if (run.action.type === "shell" && run.approval) {
                notify(
                    `${run.name}: using the shell permission approved when it was scheduled (${run.approval.scope}).`,
                );
            }

            let result: ExecutionResult;
            try {
                result = await executeAutomation(run, deps, request.event ? { event: request.event } : {});
            } catch (error) {
                result = { outcome: "failed", output: String(error) };
            }
            if ((run.action.type === "prompt" || run.action.type === "code") && result.outcome === "fired")
                pendingPrompts.set(run.id, Date.now());

            let outcome = result.outcome;
            await mutateStore((current) => {
                const record = findAutomation(current, id);
                if (!record || record.runCount !== run.runCount) return false;
                outcome = result.outcome === "fired" && run.lastOutcome === "late" ? "late" : result.outcome;
                record.lastOutcome = outcome;
                record.lastOutput = cleanText(result.output, MAX_OUTPUT_CHARS);
                if (result.outcome === "failed") {
                    record.failures = (record.failures ?? 0) + 1;
                    if (record.failures >= MAX_FAILURES && record.status === "active") {
                        record.status = "paused";
                        delete record.nextDueAt;
                        record.lastOutput = cleanText(
                            `${record.lastOutput} — paused after ${MAX_FAILURES} consecutive failures; ` +
                                `/automations resume ${id} restarts it`,
                            MAX_OUTPUT_CHARS,
                        );
                    }
                } else {
                    delete record.failures;
                }
            });
            reload();
            const via = request.event ? `event ${request.event.server}/${request.event.event}` : request.source;
            notify(
                `${run.name}: ${outcome} via ${via} — ${cleanText(result.output, 120)}`,
                outcome === "failed" ? "warning" : "info",
            );
            return { ran: true, message: `${run.name}: ${outcome}` };
        } finally {
            firing.delete(id);
        }
    }

    async function ensureLeader(): Promise<boolean> {
        const now = Date.now();
        if (leader && now - leaseCheckedAt < LEASE_TTL_MS / 3) return true;
        leaseCheckedAt = now;
        try {
            leader = await acquireLease(leaseOwner, LEASE_TTL_MS);
        } catch {
            leader = false;
        }
        return leader;
    }

    async function tick(): Promise<void> {
        if (ticking) return;
        ticking = true;
        try {
            if (!(await ensureLeader())) return;
            reload();
            const now = Date.now();
            for (const record of store.records) {
                if (record.status !== "active") continue;
                const expired = record.expires !== undefined && Date.parse(record.expires) <= now;
                const due = record.nextDueAt !== undefined && Date.parse(record.nextDueAt) <= now;
                if (expired || due) {
                    void fire(record.id, { source: "schedule" }).catch((error: unknown) =>
                        notify(`run of ${record.id} failed: ${String(error)}`, "error"),
                    );
                }
            }
        } finally {
            ticking = false;
        }
    }

    /**
     * Deliver an event. Matching uses server (or "*"), event name and the
     * trigger's args filter. An event the model emitted can never release a
     * payment or run a shell command: those need a real event source or a human.
     */
    async function emit(event: EventDelivery): Promise<{ matched: number; fired: number; refused: number }> {
        reload();
        const args = event.args ?? {};
        const matches = store.records.filter(
            (record) =>
                record.status === "active" &&
                record.trigger.type === "event" &&
                (record.trigger.server === "*" || record.trigger.server === event.server) &&
                record.trigger.event === event.event &&
                eventArgsMatch(record.trigger.args, args),
        );
        let fired = 0;
        let refused = 0;
        for (const record of matches) {
            if (event.source === "agent" && (record.action.type === "payment" || record.action.type === "shell")) {
                refused += 1;
                notify(
                    `${record.name}: ignored an agent-emitted ${event.server}/${event.event}; ` +
                        `${record.action.type} automations only fire on real events or /automations emit.`,
                    "warning",
                );
                continue;
            }
            const result = await fire(record.id, { source: "event", event });
            if (result.ran) fired += 1;
        }
        return { matched: matches.length, fired, refused };
    }

    async function fulfill(id: string): Promise<boolean> {
        reload();
        const record = findAutomation(store, id);
        if (!record || record.status !== "active" || record.trigger.type !== "condition") return false;
        return (await fire(id, { source: "condition" })).ran;
    }

    /** Pause or resume; returns a message and whether it changed anything. */
    async function setStatus(
        id: string,
        target: "active" | "paused",
        ctx: ExtensionContext,
        by: Creator,
    ): Promise<{ ok: boolean; message: string }> {
        reload();
        const existing = findAutomation(store, id);
        if (!existing) return { ok: false, message: `no such automation: ${id}` };
        if (target === "paused" && existing.status !== "active")
            return { ok: false, message: `${id} is ${existing.status}; only an active automation can be paused` };
        if (target === "active" && existing.status !== "paused")
            return { ok: false, message: `${id} is ${existing.status}; only a paused automation can be resumed` };
        const now = Date.now();
        if (target === "active" && existing.trigger.type === "at" && existing.action.type === "payment") {
            const at = parseAt(existing.trigger.at, existing.tz, now);
            if (at === null || at <= now || existing.lastOutcome === "skipped")
                return {
                    ok: false,
                    message: `${id}: its payment time has passed; /automations run ${id} pays it now or delete it`,
                };
        }
        // A human paused this; the model cannot quietly turn money or commands back on.
        if (
            target === "active" &&
            by === "agent" &&
            (existing.action.type === "payment" || existing.action.type === "shell")
        ) {
            const allowed = await requestPermission(ctx, {
                title: `Resume a paused ${existing.action.type} automation?`,
                description:
                    `The agent wants to resume "${existing.name}". It will run again on its schedule with the ` +
                    "permission you approved when it was created. The model cannot approve this card.",
                approvalReasons: [
                    `Runs: ${triggerText(existing.trigger, existing.tz)}`,
                    `Action: ${actionText(existing.action)}`,
                    "Deny or Esc keeps it paused.",
                ],
                details: `Automation ${existing.id}`,
            });
            if (!allowed) return { ok: false, message: `${id}: the user kept it paused` };
        }
        let changed = false;
        await mutateStore((current) => {
            const record = findAutomation(current, id);
            if (!record || record.status !== existing.status) return false;
            changed = true;
            if (target === "paused") {
                record.status = "paused";
                delete record.nextDueAt;
                return;
            }
            record.status = "active";
            delete record.failures;
            if (record.trigger.type === "at") {
                // A one-shot time missed while paused runs once, now (OpenCode does the same).
                const at = parseAt(record.trigger.at, record.tz, now);
                record.nextDueAt = new Date(at !== null && at > now ? at : now).toISOString();
            } else {
                const next = nextAfterRun(record.trigger, undefined, now, record.tz);
                if (next !== null) record.nextDueAt = new Date(next).toISOString();
            }
        });
        reload();
        return changed
            ? { ok: true, message: `${id}: ${target === "active" ? "active" : "paused"}` }
            : { ok: false, message: `${id} changed while updating; try again` };
    }

    async function remove(id: string): Promise<boolean> {
        let removed = false;
        await mutateStore((current) => {
            const before = current.records.length;
            current.records = current.records.filter((record) => record.id !== id);
            removed = current.records.length !== before;
            if (!removed) return false;
        });
        pendingPrompts.delete(id);
        reload();
        return removed;
    }

    function updateStatus(ctx: ExtensionContext): void {
        const count = store.records.filter(
            (record) => record.status === "active" && (!record.expires || Date.parse(record.expires) > Date.now()),
        ).length;
        ctx.ui.setStatus("automations", count > 0 ? `Automations::${count}` : undefined);
    }

    // ------------------------------------------------------------ lifecycle

    pi.on("session_start", async (_event, ctx) => {
        uiContext = ctx;
        reload();
        if (timer) clearInterval(timer);
        timer = undefined;
        // Print mode and other headless runs never fire scheduled work into a one-shot turn.
        if (!ctx.hasUI) return;
        timer = setInterval(() => {
            void tick().catch((error: unknown) => notify(`scheduler error: ${String(error)}`, "error"));
        }, TICK_MS);
        timer.unref?.();
    });

    // Queued follow-ups are consumed before the agent stops, so any automation
    // message handed over earlier has now been read.
    pi.on("agent_end", async () => {
        pendingPrompts.clear();
    });

    pi.on("session_shutdown", async () => {
        if (timer) clearInterval(timer);
        timer = undefined;
        uiContext = undefined;
        if (leader) await releaseLease(leaseOwner).catch(() => undefined);
        leader = false;
    });

    // ---------------------------------------------------------------- approval

    /**
     * One human card for any automation that needs a human in the loop: a
     * payment, an unattended shell command, or a recurring task the agent
     * scheduled. The card is shown *when the automation is scheduled* and says
     * plainly that the same permission is reused on every future run. For
     * payments, accepting also signs the scoped HMAC authorization, bound to
     * this automation id and trigger. Deny/Esc creates nothing.
     */
    async function approve(ctx: ExtensionContext, draft: Draft): Promise<Automation | undefined> {
        const record = draft.record;
        const action = record.action;
        const agentRecurring =
            record.createdBy === "agent" &&
            (action.type === "prompt" || action.type === "code") &&
            isRecurring(record.trigger);
        if (action.type !== "payment" && action.type !== "shell" && !agentRecurring) return record;

        // Pin a saved name to an address *before* showing or signing the series.
        // A later edit to the book must not redirect a recurring payment.
        if (action.type === "payment" && !ADDRESS_RE.test(action.to)) {
            const chainId = action.chainId ?? Number(process.env.EVM_CHAIN_ID);
            if (!Number.isSafeInteger(chainId) || chainId <= 0) {
                ctx.ui.notify("Specify the chain to resolve a saved payment contact.", "error");
                return undefined;
            }
            const resolved = await resolveRecipient(action.to, {
                contacts: loadContacts(walletConfig().contactbookFile),
                chainId,
                addressKind: "evm",
                allowRailgun: false,
            });
            if (resolved.needsClarification || !resolved.address || !ADDRESS_RE.test(resolved.address)) {
                ctx.ui.notify("Select one saved contact with a public address on this chain.", "error");
                return undefined;
            }
            action.to = resolved.address;
            action.chainId = chainId;
        }

        const scope = actionText(action);
        const approvalReasons = [
            `Runs: ${triggerText(record.trigger, record.tz)}`,
            `Action: ${scope}`,
            ...(record.expires ? [`Automation expires: ${record.expires}`] : []),
            // The key sentence the human must see before they accept a recurring job.
            "This permission will be used throughout: every run of this automation reuses the same scope " +
                "until it expires, runs out of uses, or you delete it with /automations delete.",
            "The model cannot approve this. Deny or Esc creates nothing.",
        ];

        let authorization: PaymentAuthorization | undefined;
        if (action.type === "payment") {
            const maxUses = draft.maxUses ?? 1;
            authorization = {
                id: `payauth_${randomBytes(8).toString("hex")}`,
                to: action.to,
                amount: action.amount,
                token: action.token ?? "ETH",
                ...(action.chainId !== undefined ? { chainId: action.chainId } : {}),
                ...(action.memo ? { memo: action.memo } : {}),
                condition: draft.condition ?? `the ${record.trigger.type} trigger fires`,
                signedAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + (draft.lifetimeMs ?? 86_400_000)).toISOString(),
                maxUses,
                uses: 0,
                automationId: record.id,
                trigger: triggerKey(record.trigger),
                mac: "",
            };
            approvalReasons.push(
                record.trigger.type === "condition"
                    ? `Condition the agent must verify before releasing: ${draft.condition}`
                    : `Released automatically when the ${record.trigger.type} trigger fires; no further condition check`,
                "If Pi is not running when a payment is due, that payment is skipped, never paid late on its own.",
                `Authorization expires: ${authorization.expiresAt}`,
                `Max executions: ${maxUses}`,
                ...(action.chainId ? [`Chain: ${action.chainId}`] : []),
            );
        } else if (action.type === "shell") {
            approvalReasons.push(
                "The command runs with sh -c through the Sandbox (same policy as bash); if the Sandbox is " +
                    "unavailable at run time, the run fails instead of running unsandboxed.",
            );
        } else {
            approvalReasons.push(
                "Each run is handed to the agent as a message marked as scheduled by the agent; the agent's tool " +
                    "calls still go through the usual checks.",
            );
        }

        const who = record.createdBy === "human" ? "You scheduled" : "The agent scheduled";
        const allowed = await requestPermission(ctx, {
            title: authorization
                ? "Sign a deferred payment automation?"
                : action.type === "shell"
                  ? "Allow a scheduled shell command?"
                  : "Allow a recurring agent task?",
            description:
                `${who} "${record.name}". If you allow, this same permission applies to every ` +
                "run of this automation; you are approving the series now, not a single execution. " +
                (authorization
                    ? "The signed wallet policy is still the final gate on any transfer. The model cannot approve this card."
                    : "The model cannot approve this card."),
            ...(authorization
                ? {
                      payment: {
                          amount: `${authorization.amount} ${authorization.token}`,
                          recipient: authorization.to,
                          address: authorization.to,
                          checkAddress: ADDRESS_RE.test(authorization.to),
                      },
                  }
                : {}),
            approvalReasons,
            details: authorization ? `Authorization ${authorization.id}` : `Automation ${record.id}: ${record.name}`,
        });
        if (!allowed) return undefined;
        return {
            ...record,
            approval: { approvedAt: new Date().toISOString(), scope },
            ...(authorization ? { authorization: { ...authorization, mac: signAuthorization(authorization) } } : {}),
        };
    }

    // ---------------------------------------------------------------- tools

    const createTool = {
        name: "automation_create",
        label: "Create automation",
        description:
            "Schedule durable work. Use `every`/`cron` with a `prompt` or `code` action for recurring tasks; " +
            "each run sees its run number, previous outcome and saved state, which `automation_update` can extend. " +
            "Triggers: at, every (at least 1 minute), cron, event, condition. Times without an offset use the user's " +
            "local time zone unless `tz` is given. Actions: prompt, shell (sh -c, sandboxed), code, payment. " +
            "Events require an explicit /automations emit or automation_emit; MCP push is not connected. Code actions " +
            "are sent to the agent, not executed independently of the model. " +
            "For a payment with a `condition` trigger you MUST supply 'condition' (what you verify before calling " +
            "automation_fulfill); time/event-triggered payments need no condition. Payments, shell commands and " +
            "recurring prompt/code tasks show the human a card at scheduling time; that permission is reused on " +
            "every run. Deny/Esc creates nothing. Returns the id, next due time and time zone.",
        parameters: Type.Object({
            name: Type.String({ minLength: 1, maxLength: 120 }),
            trigger: TriggerSchema,
            action: ActionSchema,
            condition: Type.Optional(
                Type.String({ description: "Required only when trigger.type === 'condition' and action is payment" }),
            ),
            lifetime: Type.Optional(Type.String({ description: "Payment authorization lifetime, e.g. '24 hours'" })),
            maxUses: Type.Optional(
                Type.Integer({ minimum: 1, maximum: 10, description: "Payment executions allowed (default 1)" }),
            ),
            expires: Type.Optional(
                Type.String({ description: "When the automation itself ends: ISO time or a duration like '7 days'" }),
            ),
        }),
        async execute(
            _id: string,
            params: unknown,
            _signal: unknown,
            _onUpdate: unknown,
            ctx: ExtensionContext,
        ): Promise<AgentToolResult> {
            const input = params as {
                name?: unknown;
                trigger?: unknown;
                action?: unknown;
                expires?: unknown;
                condition?: unknown;
                lifetime?: unknown;
                maxUses?: unknown;
            };
            const name = printable(input.name, 120).trim();
            const trigger = parseTrigger(input.trigger);
            const action = parseAction(input.action);
            if (!name || !trigger || !action)
                return toolResult("invalid automation: check name, trigger and action", true);
            const maxUses = input.maxUses === undefined ? undefined : Number(input.maxUses);
            if (maxUses !== undefined && (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 10)) {
                return toolResult("maxUses must be a whole number between 1 and 10", true);
            }
            const drafted = draftAutomation({
                name,
                trigger,
                action,
                createdBy: "agent",
                ...(input.expires !== undefined ? { expires: printable(input.expires, 64) } : {}),
                ...(printable(input.condition, 500) ? { condition: printable(input.condition, 500) } : {}),
                ...(printable(input.lifetime, 64) ? { lifetime: printable(input.lifetime, 64) } : {}),
                ...(maxUses !== undefined ? { maxUses } : {}),
            });
            if ("error" in drafted) return toolResult(`invalid automation: ${drafted.error}`, true);
            const record = await approve(ctx, drafted.draft);
            if (!record) return toolResult("human declined or no UI available; no automation created", true);
            await add(record);
            return toolResult(
                JSON.stringify(
                    {
                        id: record.id,
                        status: record.status,
                        nextDueAt: record.nextDueAt ?? null,
                        tz: record.tz,
                        humanApproval: record.authorization
                            ? "payment authorization signed"
                            : record.approval
                              ? "approved by the user"
                              : "not required",
                        cancel: `/automations delete ${record.id}`,
                    },
                    null,
                    2,
                ),
            );
        },
    };

    const listTool = {
        name: "automation_list",
        label: "List automations",
        description:
            "List all saved automations as JSON: status, trigger, next due time, time zone, last outcome and output.",
        parameters: Type.Object({}),
        async execute(): Promise<AgentToolResult> {
            reload();
            return toolResult(
                store.records.length ? JSON.stringify(store.records.map(summary), null, 2) : "no automations",
            );
        },
    };

    function statusTool(name: string, label: string, description: string, target: "active" | "paused") {
        return {
            name,
            label,
            description,
            parameters: Type.Object({ id: Type.String({ description: "automation id (aut_...)" }) }),
            async execute(
                _id: string,
                params: unknown,
                _signal: unknown,
                _onUpdate: unknown,
                ctx: ExtensionContext,
            ): Promise<AgentToolResult> {
                const id = printable((params as { id?: unknown }).id, 64);
                const result = await setStatus(id, target, ctx, "agent");
                return toolResult(result.message, !result.ok);
            },
        };
    }

    const pauseTool = statusTool(
        "automation_pause",
        "Pause automation",
        "Pause an active automation; scheduled runs stop until it is resumed.",
        "paused",
    );
    const resumeTool = statusTool(
        "automation_resume",
        "Resume automation",
        "Resume a paused automation at its next slot. Resuming a payment or shell automation asks the human.",
        "active",
    );

    const deleteTool = {
        name: "automation_delete",
        label: "Delete automation",
        description: "Permanently delete an automation (also voids its payment authorization).",
        parameters: Type.Object({ id: Type.String({ description: "automation id (aut_...)" }) }),
        async execute(_id: string, params: unknown): Promise<AgentToolResult> {
            const id = printable((params as { id?: unknown }).id, 64);
            const removed = await remove(id);
            return toolResult(removed ? `${id}: deleted` : `no such automation: ${id}`, !removed);
        },
    };

    const updateTool = {
        name: "automation_update",
        label: "Update automation state",
        description:
            "Persist JSON state on an automation so later runs can read it (each prompt/code run receives the saved state). " +
            "Use this inside a scheduled run to remember what was done, e.g. the last processed id. " +
            "Only `state` (merged, at most 8192 characters in total) and `name` can change; trigger, action and " +
            "payment authorization are immutable.",
        parameters: Type.Object({
            id: Type.String({ description: "automation id (aut_...)" }),
            state: Type.Optional(Type.Unknown({ description: "JSON object merged into the saved state" })),
            name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
        }),
        async execute(_id: string, params: unknown): Promise<AgentToolResult> {
            const input = params as { id?: unknown; state?: unknown; name?: unknown };
            const id = printable(input.id, 64);
            const name = printable(input.name, 120).trim();
            const patch = input.state;
            if (patch !== undefined && (typeof patch !== "object" || patch === null || Array.isArray(patch))) {
                return toolResult("state must be a JSON object", true);
            }
            const existing = findAutomation(readStore(), id);
            if (!existing) return toolResult(`no such automation: ${id}`, true);
            if (patch !== undefined) {
                let contacts: string[] = [];
                try {
                    contacts = loadContacts(walletConfig().contactbookFile)
                        .map((contact) => contact.address)
                        .filter((address): address is string => typeof address === "string");
                } catch {
                    contacts = []; // an unreadable contact book allows no new addresses
                }
                const problem = stateWriteProblem(patch as Record<string, unknown>, existing, contacts);
                if (problem) return toolResult(`${id}: not updated: ${problem}`, true);
            }
            let outcome = "missing" as "updated" | "missing" | "too large";
            await mutateStore((current) => {
                const record = findAutomation(current, id);
                if (!record) return false;
                const state =
                    patch !== undefined ? { ...record.state, ...(patch as Record<string, unknown>) } : record.state;
                if (!stateFits(state)) {
                    outcome = "too large";
                    return false;
                }
                record.state = state;
                if (name) record.name = name;
                outcome = "updated";
            });
            reload();
            if (outcome === "too large")
                return toolResult(`${id}: not updated: merged state would exceed 8192 characters`, true);
            return toolResult(
                outcome === "updated" ? `${id}: updated` : `no such automation: ${id}`,
                outcome !== "updated",
            );
        },
    };

    const emitTool = {
        name: "automation_emit",
        label: "Emit automation event",
        description:
            "Push an event to every active automation whose trigger is { type: 'event', server, event } and whose " +
            "args filter matches. Use '*' as the server to match any server. Event data reaches the run as untrusted " +
            "data. Events you emit never release payments or run shell commands.",
        parameters: Type.Object({
            server: Type.String(),
            event: Type.String(),
            args: Type.Optional(Type.Unknown()),
            data: Type.Optional(Type.Unknown()),
        }),
        async execute(_id: string, params: unknown): Promise<AgentToolResult> {
            const input = params as { server?: unknown; event?: unknown; args?: unknown; data?: unknown };
            const server = printable(input.server, 100).trim();
            const event = printable(input.event, 100).trim();
            if (!server || !event) return toolResult("server and event are required", true);
            const args =
                input.args && typeof input.args === "object" && !Array.isArray(input.args)
                    ? (input.args as Record<string, unknown>)
                    : undefined;
            const result = await emit({
                server,
                event,
                ...(args ? { args } : {}),
                ...(input.data !== undefined ? { data: input.data } : {}),
                source: "agent",
            });
            return toolResult(JSON.stringify(result, null, 2));
        },
    };

    const fulfillTool = {
        name: "automation_fulfill",
        label: "Fulfil a condition automation",
        description:
            "ONLY for automations whose trigger.type === 'condition'. Signal that its stated condition is met " +
            "after verifying it from real data; it may release a human-signed payment. " +
            "NEVER call this for at/every/cron/event automations — those already fired on their own and must not be fulfilled.",
        parameters: Type.Object({
            id: Type.String({ description: "automation id (aut_...)" }),
            reason: Type.Optional(Type.String({ description: "Evidence that the condition is met" })),
        }),
        async execute(_id: string, params: unknown): Promise<AgentToolResult> {
            const input = params as { id?: unknown; reason?: unknown };
            const id = printable(input.id, 64);
            const reason = printable(input.reason, 500).trim();
            const done = await fulfill(id);
            if (done && reason) notify(`${id}: condition fulfilled by the agent: ${reason}`);
            return toolResult(done ? `${id}: condition fulfilled` : `no active condition automation: ${id}`, !done);
        },
    };

    for (const tool of [createTool, listTool, pauseTool, resumeTool, deleteTool, updateTool, emitTool, fulfillTool]) {
        pi.registerTool({ ...tool, exposure: "codemode" } as never);
    }

    // --------------------------------------------------------------- command

    async function createFromArgs(args: string, ctx: ExtensionCommandContext): Promise<void> {
        let raw: unknown;
        try {
            raw = JSON.parse(args);
        } catch {
            raw = undefined;
        }
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            ctx.ui.notify('Invalid JSON. Expected {"name", "trigger", "action", "expires?"}.', "error");
            return;
        }
        const input = raw as Record<string, unknown>;
        const name = printable(input.name, 120).trim();
        const trigger = parseTrigger(input.trigger);
        const action = parseAction(input.action);
        if (!name || !trigger || !action) {
            ctx.ui.notify("Invalid name, trigger or action.", "error");
            return;
        }
        const maxUses = input.maxUses === undefined ? undefined : Number(input.maxUses);
        const drafted = draftAutomation({
            name,
            trigger,
            action,
            createdBy: "human",
            ...(input.expires !== undefined ? { expires: printable(input.expires, 64) } : {}),
            ...(printable(input.condition, 500) ? { condition: printable(input.condition, 500) } : {}),
            ...(printable(input.lifetime, 64) ? { lifetime: printable(input.lifetime, 64) } : {}),
            ...(maxUses !== undefined ? { maxUses } : {}),
        });
        if ("error" in drafted) {
            ctx.ui.notify(`Invalid automation: ${drafted.error}`, "error");
            return;
        }
        const record = await approve(ctx, drafted.draft);
        if (!record) {
            ctx.ui.notify("Automation not approved; nothing created.", "warning");
            return;
        }
        await add(record);
        ctx.ui.notify(`Created ${record.id} · ${record.name}`, "info");
    }

    async function guidedTrigger(ctx: ExtensionCommandContext, zone: string): Promise<Trigger | undefined> {
        const kind = await ctx.ui.select("When should the automation run?", [
            "at",
            "every",
            "cron",
            "event",
            "condition",
        ]);
        if (!kind) return;
        let retryHint: string | undefined;
        for (;;) {
            let trigger: Trigger | null;
            const input = (title: string, example: string) =>
                ctx.ui.input(`${title} — ${retryHint ?? `e.g. ${example}`}`, example);
            if (kind === "at") {
                const at = await input(`Time (${zone})`, "in 2 minutes or YYYY-MM-DDTHH:mm");
                if (at === undefined) return;
                trigger = parseTrigger({ type: "at", at });
            } else if (kind === "every") {
                const every = await input("Interval (at least 1 minute)", "90 seconds / 2 hours");
                if (every === undefined) return;
                trigger = parseTrigger({ type: "every", every });
            } else if (kind === "cron") {
                const cron = await input("Cron", "0 9 * * 1-5");
                if (cron === undefined) return;
                const tz = (await ctx.ui.input(`Time zone (blank = ${zone})`, zone))?.trim();
                if (tz === undefined) return;
                trigger = parseTrigger({ type: "cron", cron, ...(tz ? { tz } : {}) });
            } else if (kind === "event") {
                const server = await input("MCP server", "pi-wallet");
                if (server === undefined) return;
                const event = await ctx.ui.input("Event name", "payment_received");
                if (event === undefined) return;
                trigger = parseTrigger({ type: "event", server, event });
            } else {
                const statement = await input("Condition the agent will verify", "invoice marked paid in the ERP");
                if (statement === undefined) return;
                trigger = parseTrigger({ type: "condition", statement });
            }
            if (trigger) {
                const problem = triggerProblem(trigger, "tz" in trigger ? (trigger.tz ?? zone) : zone);
                if (!problem) return trigger;
                retryHint = problem;
            } else {
                retryHint = "Required trigger details are empty or invalid.";
            }
        }
    }

    async function guidedCreate(ctx: ExtensionCommandContext, preset?: Action["type"]): Promise<void> {
        const zone = defaultTimeZone();
        const name = printable(await ctx.ui.input("Automation name", "e.g. remind me to check balances"), 120).trim();
        if (!name) return;
        const trigger = await guidedTrigger(ctx, zone);
        if (!trigger) return;

        const options = Object.entries(ACTION_KIND_LABELS).map(([id, label]) => `${id} — ${label}`);
        const actionKind = preset ?? (await ctx.ui.select("Action", options))?.split(" ", 1)[0];
        if (!actionKind) return;
        let action: Action | null = null;
        let condition: string | undefined;
        let lifetime: string | undefined;
        let maxUses: number | undefined;
        if (actionKind === "prompt") {
            const prompt = await ctx.ui.editor(
                "Message for the agent when the trigger fires (time is set separately)",
                "",
            );
            if (prompt === undefined) return;
            action = parseAction({ type: "prompt", prompt });
        } else if (actionKind === "shell") {
            const command = await ctx.ui.input("Shell command (run with sh -c)", "echo done");
            if (command === undefined) return;
            action = parseAction({ type: "shell", command });
        } else if (actionKind === "code") {
            const code = await ctx.ui.editor("Code Mode script", "text('hello');");
            if (code === undefined) return;
            action = parseAction({ type: "code", code });
        } else {
            const to = await ctx.ui.input("Recipient", "0x… / saved contact name");
            if (to === undefined) return;
            const amount = await ctx.ui.input("Max amount", "25");
            if (amount === undefined) return;
            const token = await ctx.ui.input("Token", "USDC");
            if (token === undefined) return;
            const memo = await ctx.ui.input("Memo (optional)", "invoice 42");
            if (memo === undefined) return;
            action = parseAction({
                type: "payment",
                to,
                amount: amount.trim(),
                ...(token.trim() ? { token } : {}),
                ...(memo.trim() ? { memo } : {}),
            });
            if (!action) {
                ctx.ui.notify("Invalid payment action: enter a recipient and a positive amount, e.g. 25.", "error");
                return;
            }
            if (trigger.type === "condition") {
                condition = (await ctx.ui.input("Condition to verify before paying", "CI build turns green"))?.trim();
                if (!condition) return;
            }
            const lifetimeInput = await ctx.ui.input("Authorization lifetime (blank = 24 hours)", "24 hours");
            if (lifetimeInput === undefined) return;
            lifetime = lifetimeInput.trim() || undefined;
            if (isRecurring(trigger)) {
                const uses = (await ctx.ui.input("How many payments at most (blank = 1)", "1"))?.trim();
                if (uses === undefined) return;
                maxUses = uses ? Number(uses) : undefined;
            }
        }
        if (!action) {
            ctx.ui.notify(
                `Invalid ${actionKind} action: the input is empty, too long, or contains control characters.`,
                "error",
            );
            return;
        }

        const triggerZone = "tz" in trigger ? (trigger.tz ?? zone) : zone;
        const expiryTitle = "Automation expiry (blank = none, e.g. 7 days)";
        let expiryTitleWithHint = expiryTitle;
        let expires: string;
        let now: number;
        for (;;) {
            const value = await ctx.ui.input(expiryTitleWithHint, "7 days");
            if (value === undefined) return;
            expires = value.trim();
            now = Date.now();
            if (!expires) break;
            const result = validateExpiry(expires, triggerZone, now, nextDue(trigger, now, triggerZone));
            if (!("error" in result)) break;
            expiryTitleWithHint = `${expiryTitle} — ${result.error}`;
        }
        const drafted = draftAutomation({
            name,
            trigger,
            action,
            createdBy: "human",
            now,
            ...(expires ? { expires } : {}),
            ...(condition ? { condition } : {}),
            ...(lifetime ? { lifetime } : {}),
            ...(maxUses !== undefined ? { maxUses } : {}),
        });
        if ("error" in drafted) {
            ctx.ui.notify(`Invalid automation: ${drafted.error}`, "error");
            return;
        }
        const record = await approve(ctx, drafted.draft);
        if (!record) {
            ctx.ui.notify("Automation not approved; nothing created.", "warning");
            return;
        }
        await add(record);
        ctx.ui.notify(`Created ${record.id} · ${record.name}`, "info");
    }

    pi.registerCommand("automations", {
        description: "List, create, pause, resume, run or delete scheduled automations and deferred payments",
        getArgumentCompletions: (prefix) => automationCompletions(prefix, store.records),
        handler: async (args, ctx) => {
            if (!ctx.hasUI) return;
            uiContext ??= ctx;
            reload();
            const [verb, ...rest] = (args ?? "").trim().split(/\s+/);
            const id = rest[0];
            const action = verb ?? "";

            if (!action || action === "list") {
                ctx.ui.notify(
                    store.records.length
                        ? `${store.records.length} automation(s):\n${store.records.map(describe).join("\n")}`
                        : "No automations. /automations create, or /automations help.",
                    "info",
                );
                return;
            }
            if (action === "help") {
                ctx.ui.notify(
                    "/automations                       list\n" +
                        "/automations show <id>              full record (MAC redacted)\n" +
                        "/automations create [prompt|shell|code|payment]  guided setup\n" +
                        "/automations create <json>          JSON setup; a condition payment needs 'condition'\n" +
                        "                                    payment/shell shows a card covering every run\n" +
                        "                                    (the agent can also create jobs with automation_create)\n" +
                        "/automations pause|resume <id>      change status\n" +
                        "/automations delete <id>            delete permanently\n" +
                        "/automations run <id>               fire once now (also a paused or skipped payment)\n" +
                        "/automations emit <server> <event>  push an event trigger\n" +
                        "/automations fulfill <id>           mark a condition met (agent uses automation_fulfill)\n" +
                        `Times without an offset use ${defaultTimeZone()} (set AUTOMATIONS_TZ to change).`,
                    "info",
                );
                return;
            }
            if (action === "create") {
                const remainder = (args ?? "").trim().slice("create".length).trim();
                // Accept the single-quoted form used in older examples, as well as raw JSON.
                const json = remainder.startsWith("'{") && remainder.endsWith("'") ? remainder.slice(1, -1) : remainder;
                if (json.startsWith("{")) await createFromArgs(json, ctx);
                else if (!remainder || Object.hasOwn(ACTION_KIND_LABELS, remainder)) {
                    await guidedCreate(ctx, (remainder || undefined) as Action["type"] | undefined);
                } else {
                    ctx.ui.notify("Usage: /automations create [prompt|shell|code|payment|<json>]", "error");
                }
                return;
            }
            if (action === "show") {
                const record = id ? findAutomation(store, id) : undefined;
                if (!record) {
                    ctx.ui.notify(id ? `No such automation: ${id}` : "Usage: /automations show <id>", "error");
                    return;
                }
                const safe = {
                    ...record,
                    ...(record.authorization ? { authorization: { ...record.authorization, mac: "‹redacted›" } } : {}),
                };
                ctx.ui.notify(JSON.stringify(safe, null, 2), "info");
                return;
            }
            if (action === "pause" || action === "resume") {
                if (!id) {
                    ctx.ui.notify(`Usage: /automations ${action} <id>`, "error");
                    return;
                }
                const result = await setStatus(id, action === "pause" ? "paused" : "active", ctx, "human");
                ctx.ui.notify(result.message, result.ok ? "info" : "error");
                return;
            }
            if (action === "delete") {
                if (!id) {
                    ctx.ui.notify("Usage: /automations delete <id>", "error");
                    return;
                }
                const removed = await remove(id);
                ctx.ui.notify(removed ? `${id}: deleted` : `No such automation: ${id}`, removed ? "info" : "error");
                return;
            }
            if (action === "run") {
                if (!id) {
                    ctx.ui.notify("Usage: /automations run <id>", "error");
                    return;
                }
                const result = await fire(id, { source: "manual" });
                if (!result.ran) ctx.ui.notify(result.message || `${id} did not run`, "error");
                return;
            }
            if (action === "emit") {
                const server = id;
                const event = rest[1];
                if (!server || !event) {
                    ctx.ui.notify("Usage: /automations emit <server> <event>", "error");
                    return;
                }
                const result = await emit({ server, event, source: "user" });
                ctx.ui.notify(`${result.matched} automation(s) matched, ${result.fired} ran`, "info");
                return;
            }
            if (action === "fulfill") {
                if (!id) {
                    ctx.ui.notify("Usage: /automations fulfill <id>", "error");
                    return;
                }
                const done = await fulfill(id);
                ctx.ui.notify(
                    done ? `${id}: condition fulfilled` : `No active condition automation: ${id}`,
                    done ? "info" : "error",
                );
                return;
            }
            ctx.ui.notify("Unknown subcommand. /automations help lists them.", "warning");
        },
    });
}

/** Pure helpers for the fast, API-free test harness. */
export const __automationsTest = {
    describe,
    freezeAt,
    parseAt,
    parseDuration,
    parseStore,
    verifyAuthorization,
};
