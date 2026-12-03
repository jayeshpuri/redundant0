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
 * The model can create/pause/resume/delete automations with codemode tools,
 * but it can NEVER create a payment authorization: that requires the modal
 * human permission card in `/automations create payment`.
 */

import { randomBytes } from "node:crypto";

import type {
    AgentToolResult,
    ExtensionAPI,
    ExtensionContext,
    ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { requestPermission } from "../../contactbook/src/index.ts";
import { loadContacts, resolveRecipient } from "../../wallet/src/mcp/contacts.ts";
import { loadConfig as walletConfig } from "../../wallet/src/mcp/config.ts";
import { executeAutomation, type ExecutorDeps } from "./executor.ts";
import { freezeAt, nextDue, parseAt, parseDuration } from "./schedule.ts";
import { findAutomation, mutateStore, readStore, signAuthorization, upsert, verifyAuthorization } from "./store.ts";
import {
    parseAction,
    parseStore,
    parseTrigger,
    type Action,
    type Automation,
    type AutomationStore,
    type PaymentAuthorization,
    type Trigger,
} from "./types.ts";

const TICK_MS = Number(process.env.AUTOMATIONS_TICK_MS) > 0 ? Number(process.env.AUTOMATIONS_TICK_MS) : 1_000;
const ENABLED = process.env.AUTOMATIONS_ENABLED !== "0";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/**
 * Keys a model may never write into an automation's free-form state: they
 * shadow the immutable fields, or the reminder text shown when a human-approved
 * shell automation runs.
 */
export const RESERVED_STATE_KEYS = new Set([
    "action",
    "trigger",
    "authorization",
    "status",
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

const TriggerSchema = Type.Union([
    Type.Object({ type: Type.Literal("at"), at: Type.String({ description: 'ISO time or "in 20 minutes"' }) }),
    Type.Object({
        type: Type.Literal("every"),
        every: Type.String({ description: 'Fixed interval, e.g. "90 seconds"' }),
    }),
    Type.Object({
        type: Type.Literal("cron"),
        cron: Type.String({ description: "Five-field cron, e.g. 0 9 * * 1-5" }),
        tz: Type.Optional(Type.String()),
    }),
    Type.Object({
        type: Type.Literal("event"),
        server: Type.String(),
        event: Type.String(),
        args: Type.Optional(Type.Unknown()),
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
        command: Type.String(),
        args: Type.Optional(Type.Array(Type.String())),
    }),
    Type.Object({
        type: Type.Literal("payment"),
        to: Type.String({ description: "Address, ENS name or saved contact" }),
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

function triggerText(trigger: Trigger): string {
    switch (trigger.type) {
        case "cron":
            return `cron ${trigger.cron}${trigger.tz ? ` (${trigger.tz})` : ""}`;
        case "every":
            return `every ${trigger.every}`;
        case "at":
            return `at ${trigger.at}`;
        case "event":
            return `event ${trigger.server}/${trigger.event}`;
        case "condition":
            return `condition: ${trigger.statement}`;
    }
}

function actionText(action: Action): string {
    switch (action.type) {
        case "prompt":
            return `prompt: ${action.prompt.slice(0, 120)}`;
        case "shell":
            return `shell: ${action.command}${(action.args ?? []).length ? ` ${action.args!.join(" ")}` : ""}`;
        case "code":
            return "code: a Code Mode script handed to the agent";
        case "payment":
            return `payment: up to ${action.amount} ${action.token ?? "ETH"} to ${action.to}`;
    }
}

function describe(record: Automation): string {
    return `${record.id}  ${record.status.padEnd(6)}  ${triggerText(record.trigger)}  ${record.name}`;
}

export default function automations(pi: ExtensionAPI): void {
    if (!ENABLED) return;

    let store: AutomationStore = { version: 1, records: [] };
    let timer: ReturnType<typeof setInterval> | undefined;
    let uiContext: ExtensionContext | undefined;
    const firing = new Set<string>();

    const notify = (message: string, type: "info" | "warning" | "error" = "info"): void => {
        uiContext?.ui.notify(`Automations: ${message}`, type);
    };

    const deps: ExecutorDeps = {
        sendUserMessage: (content, options) => pi.sendUserMessage(content, options),
        exec: (command, args, options) => pi.exec(command, args, options),
        validateAuthorization: (auth) => {
            if (!verifyAuthorization(auth)) return "signature mismatch";
            if (Date.parse(auth.expiresAt) <= Date.now()) return `expired at ${auth.expiresAt}`;
            if (auth.uses >= auth.maxUses) return "no uses left";
            return undefined;
        },
    };

    function makeRecord(input: {
        name: string;
        trigger: Trigger;
        action: Action;
        status?: Automation["status"];
        expires?: string;
        state?: Record<string, unknown>;
        authorization?: PaymentAuthorization;
        now?: number;
    }): Automation | null {
        const now = input.now ?? Date.now();
        if (input.expires && (!Number.isFinite(Date.parse(input.expires)) || Date.parse(input.expires) <= now))
            return null;
        const trigger = freezeAt(input.trigger, "tz" in input.trigger ? input.trigger.tz : undefined, now);
        const due = nextDue(trigger, now);
        if (trigger.type !== "event" && trigger.type !== "condition" && due === null) return null;
        if (input.action.type === "payment" && !input.authorization) return null;
        return {
            id: `aut_${randomBytes(8).toString("hex")}`,
            name: input.name,
            trigger,
            action: input.action,
            status: input.status ?? "active",
            createdAt: new Date(now).toISOString(),
            ...(due !== null ? { nextDueAt: new Date(due).toISOString() } : {}),
            ...(input.expires ? { expires: input.expires } : {}),
            runCount: 0,
            state: input.state ?? {},
            ...(input.authorization ? { authorization: input.authorization } : {}),
        };
    }

    async function add(record: Automation): Promise<void> {
        await mutateStore((current) => upsert(current, record));
        store = readStore();
        if (uiContext) updateStatus(uiContext);
        notify(`created ${record.id} (${record.name})`);
    }

    async function fire(candidate: Automation, source: string): Promise<void> {
        // Always act on the persisted record: a hand-edited authorization must be
        // verified from disk, never from a stale in-memory copy.
        const record = findAutomation(readStore(), candidate.id) ?? candidate;
        if (record.status !== "active" || firing.has(record.id)) return;
        firing.add(record.id);
        try {
            // Remind the human at run time that the consent they gave when this was
            // scheduled is being used now. It is informational, never a second gate.
            if (record.action.type === "payment" && record.authorization) {
                const auth = record.authorization;
                notify(
                    `${record.name}: using the payment permission approved when it was scheduled ` +
                        `(${auth.id}, run ${auth.uses + 1}/${auth.maxUses}).`,
                    "info",
                );
            } else if (record.action.type === "shell" && record.state.humanApprovedAt) {
                notify(
                    `${record.name}: using the shell permission approved when it was scheduled ` +
                        `(${String(record.state.approvalScope ?? record.action.command).slice(0, 120)}).`,
                    "info",
                );
            }
            const now = Date.now();
            let dueAt: number | undefined;
            if (record.nextDueAt) dueAt = Date.parse(record.nextDueAt);
            const result = await executeAutomation(record, deps);
            const updated: Automation = {
                ...record,
                runCount: record.runCount + 1,
                lastRunAt: new Date().toISOString(),
                lastOutcome: dueAt !== undefined && dueAt > 0 && now - dueAt > 5 * 60_000 ? "late" : result.outcome,
                lastOutput: result.output.slice(0, 2_000),
            };

            if (record.authorization && result.outcome === "fired") {
                updated.authorization = { ...record.authorization, uses: record.authorization.uses + 1 };
            }
            if (updated.authorization && updated.authorization.uses >= updated.authorization.maxUses) {
                updated.status = "done";
            }
            if (record.expires && Date.parse(record.expires) <= now) {
                updated.status = "done";
                updated.lastOutcome = "expired";
            } else if (
                record.trigger.type === "at" ||
                record.trigger.type === "every" ||
                record.trigger.type === "cron"
            ) {
                const due = nextDue(record.trigger, now, record.tz);
                if (due !== null) updated.nextDueAt = new Date(due).toISOString();
                else {
                    updated.status = "done";
                    delete updated.nextDueAt;
                }
            }
            await mutateStore((current) => upsert(current, updated));
            store = readStore();
            if (uiContext) updateStatus(uiContext);
            notify(
                `${record.name}: ${updated.lastOutcome} via ${source}${updated.lastOutput ? ` — ${updated.lastOutput.slice(0, 120)}` : ""}`,
                updated.lastOutcome === "failed" ? "warning" : "info",
            );
        } finally {
            firing.delete(record.id);
        }
    }

    async function tick(): Promise<void> {
        const now = Date.now();
        for (const record of store.records) {
            if (record.status !== "active") continue;
            if (record.expires && Date.parse(record.expires) <= now) {
                await mutateStore((current) => {
                    const existing = findAutomation(current, record.id);
                    if (existing) {
                        existing.status = "done";
                        existing.lastOutcome = "expired";
                        existing.lastRunAt = new Date().toISOString();
                    }
                });
                store = readStore();
                if (uiContext) updateStatus(uiContext);
                continue;
            }
            if (record.nextDueAt && Date.parse(record.nextDueAt) <= now) await fire(record, "schedule");
        }
    }

    async function emit(
        server: string,
        event: string,
        args?: Record<string, unknown>,
        data?: unknown,
    ): Promise<number> {
        const matches = store.records.filter(
            (record) =>
                record.status === "active" &&
                record.trigger.type === "event" &&
                (record.trigger.server === "*" || record.trigger.server === server) &&
                record.trigger.event === event,
        );
        for (const record of matches) {
            const updated: Automation = {
                ...record,
                state: {
                    ...record.state,
                    lastEvent: {
                        server,
                        event,
                        at: new Date().toISOString(),
                        ...(args ?? {}),
                        ...(data !== undefined ? { data } : {}),
                    },
                },
            };
            await mutateStore((current) => upsert(current, updated));
            await fire(updated, `event ${server}/${event}`);
        }
        return matches.length;
    }

    async function fulfill(id: string, reason?: string): Promise<boolean> {
        const record = store.records.find(
            (candidate) =>
                candidate.id === id && candidate.status === "active" && candidate.trigger.type === "condition",
        );
        if (!record) return false;
        const updated: Automation = {
            ...record,
            state: { ...record.state, fulfilledBy: reason ?? "agent", fulfilledAt: new Date().toISOString() },
        };
        await mutateStore((current) => upsert(current, updated));
        await fire(updated, "condition");
        return true;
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
        store = readStore();
        if (timer) clearInterval(timer);
        timer = setInterval(() => {
            void tick().catch((error) => notify(`scheduler error: ${String(error)}`, "error"));
        }, TICK_MS);
        timer.unref?.();
        updateStatus(ctx);
    });

    pi.on("session_shutdown", async () => {
        if (timer) clearInterval(timer);
        timer = undefined;
        uiContext = undefined;
    });

    // ---------------------------------------------------------------- tools

    const createTool = {
        name: "automation_create",
        label: "Create automation",
        description:
            "Schedule durable work. Use `every`/`cron` with a `prompt` or `code` action for recurring tasks (no human popup needed); " +
            "each run sees its run number, previous outcome and saved state, which `automation_update` can extend. " +
            "Triggers: at, every, cron, event, condition. Actions: prompt, shell, code, payment. You may create any of them yourself. " +
            "For a payment with a `condition` trigger you MUST supply 'condition' (what you verify before calling " +
            "automation_fulfill); time/event-triggered payments need no condition. A payment or shell automation shows the human " +
            "a popup at scheduling time — that permission is reused on every run. Deny/Esc creates nothing.",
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
            expires: Type.Optional(Type.String({ description: "ISO expiry for the automation itself" })),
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
            const name = printable(input.name);
            const trigger = parseTrigger(input.trigger);
            const action = parseAction(input.action);
            const expires = input.expires === undefined ? undefined : printable(input.expires, 40);
            if (!name || !trigger || !action)
                return toolResult("invalid automation: check name, trigger and action", true);
            if (expires && (!Number.isFinite(Date.parse(expires)) || Date.parse(expires) <= Date.now())) {
                return toolResult("invalid expiry", true);
            }
            const condition = printable(input.condition, 500) || undefined;
            if (action.type === "payment" && trigger.type === "condition" && !condition) {
                return toolResult(
                    "a payment automation with a condition trigger needs 'condition': what you will verify before calling automation_fulfill",
                    true,
                );
            }
            const maxUses = input.maxUses === undefined ? undefined : Number(input.maxUses);
            if (maxUses !== undefined && (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 10)) {
                return toolResult("maxUses must be a whole number between 1 and 10", true);
            }

            // Payment and shell automations need a human in the loop. The popup is
            // shown now, at scheduling time, and explicitly covers every later run.
            const approval = await approveAutomation(ctx, {
                name,
                trigger,
                action,
                condition,
                lifetime: printable(input.lifetime, 64) || undefined,
                maxUses,
            });
            if (!approval) return toolResult("human declined or no UI available; no automation created", true);

            const record = makeRecord({
                name,
                trigger,
                action,
                ...(expires ? { expires } : {}),
                authorization: approval.authorization,
                state: { humanApprovedAt: new Date().toISOString(), approvalScope: actionText(action) },
            });
            if (!record) return toolResult("invalid trigger (unparseable time or interval)", true);
            await add(record);
            return toolResult(
                JSON.stringify(
                    {
                        id: record.id,
                        status: record.status,
                        nextDueAt: record.nextDueAt ?? null,
                        humanApproval: approval.authorization
                            ? "payment authorization signed"
                            : action.type === "shell"
                              ? "shell permission approved"
                              : "not required",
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
        description: "List all saved automations with status, trigger and next due time.",
        parameters: Type.Object({}),
        async execute(): Promise<AgentToolResult> {
            return toolResult(store.records.length ? store.records.map(describe).join("\n") : "no automations");
        },
    };

    function statusTool(name: string, label: string, description: string, target: "active" | "paused") {
        return {
            name,
            label,
            description,
            parameters: Type.Object({ id: Type.String({ description: "automation id (aut_...)" }) }),
            async execute(_id: string, params: unknown): Promise<AgentToolResult> {
                const id = printable((params as { id?: unknown }).id, 64);
                let changed = false;
                await mutateStore((current) => {
                    const record = findAutomation(current, id);
                    if (!record) return;
                    record.status = target;
                    if (target === "paused") delete record.nextDueAt;
                    else if (
                        record.trigger.type === "at" ||
                        record.trigger.type === "every" ||
                        record.trigger.type === "cron"
                    ) {
                        const due = nextDue(record.trigger, Date.now(), record.tz);
                        if (due !== null) record.nextDueAt = new Date(due).toISOString();
                    }
                    changed = true;
                });
                store = readStore();
                if (uiContext) updateStatus(uiContext);
                return toolResult(changed ? `${id}: ${target}` : `no such automation: ${id}`, !changed);
            },
        };
    }

    const pauseTool = statusTool(
        "automation_pause",
        "Pause automation",
        "Pause an automation; scheduled runs stop.",
        "paused",
    );
    const resumeTool = statusTool(
        "automation_resume",
        "Resume automation",
        "Resume a paused automation and recompute its next due time.",
        "active",
    );

    const deleteTool = {
        name: "automation_delete",
        label: "Delete automation",
        description: "Permanently delete an automation (also voids its payment authorization).",
        parameters: Type.Object({ id: Type.String({ description: "automation id (aut_...)" }) }),
        async execute(_id: string, params: unknown): Promise<AgentToolResult> {
            const id = printable((params as { id?: unknown }).id, 64);
            let removed = false;
            await mutateStore((current) => {
                const before = current.records.length;
                current.records = current.records.filter((record) => record.id !== id);
                removed = current.records.length !== before;
            });
            store = readStore();
            return toolResult(removed ? `${id}: deleted` : `no such automation: ${id}`, !removed);
        },
    };

    const updateTool = {
        name: "automation_update",
        label: "Update automation state",
        description:
            "Persist JSON state on an automation so later runs can read it (each prompt/code run receives the saved state). " +
            "Use this inside a scheduled run to remember what was done, e.g. the last processed id. " +
            "Only `state` and `name` can change; trigger, action and payment authorization are immutable.",
        parameters: Type.Object({
            id: Type.String({ description: "automation id (aut_...)" }),
            state: Type.Optional(Type.Unknown({ description: "JSON object merged into the saved state" })),
            name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
        }),
        async execute(_id: string, params: unknown): Promise<AgentToolResult> {
            const input = params as { id?: unknown; state?: unknown; name?: unknown };
            const id = printable(input.id, 64);
            const name = printable(input.name, 120);
            if (
                input.state !== undefined &&
                (typeof input.state !== "object" ||
                    input.state === null ||
                    Array.isArray(input.state) ||
                    JSON.stringify(input.state).length > 8_192)
            ) {
                return toolResult("state must be a JSON object of at most 8192 characters", true);
            }
            if (input.state !== undefined) {
                const existing = findAutomation(readStore(), id);
                if (existing) {
                    let contacts: string[] = [];
                    try {
                        contacts = loadContacts(walletConfig().contactbookFile)
                            .map((contact) => contact.address)
                            .filter((address): address is string => typeof address === "string");
                    } catch {
                        contacts = []; // an unreadable contact book allows no new addresses
                    }
                    const problem = stateWriteProblem(input.state as Record<string, unknown>, existing, contacts);
                    if (problem) return toolResult(`${id}: not updated: ${problem}`, true);
                }
            }
            let changed = false;
            await mutateStore((current) => {
                const record = findAutomation(current, id);
                if (!record) return;
                if (input.state !== undefined)
                    record.state = { ...record.state, ...(input.state as Record<string, unknown>) };
                if (name) record.name = name;
                changed = true;
            });
            store = readStore();
            return toolResult(changed ? `${id}: updated` : `no such automation: ${id}`, !changed);
        },
    };

    const emitTool = {
        name: "automation_emit",
        label: "Emit automation event",
        description:
            "Push an event to every active automation whose trigger is { type: 'event', server, event }. " +
            "Use '*' as the server to match any server. Event data is stored in the automation's state.",
        parameters: Type.Object({
            server: Type.String(),
            event: Type.String(),
            args: Type.Optional(Type.Unknown()),
            data: Type.Optional(Type.Unknown()),
        }),
        async execute(_id: string, params: unknown): Promise<AgentToolResult> {
            const input = params as { server?: unknown; event?: unknown; args?: unknown; data?: unknown };
            const server = printable(input.server, 100);
            const event = printable(input.event, 100);
            if (!server || !event) return toolResult("server and event are required", true);
            const args =
                input.args && typeof input.args === "object" && !Array.isArray(input.args)
                    ? (input.args as Record<string, unknown>)
                    : undefined;
            const count = await emit(server, event, args, input.data);
            return toolResult(JSON.stringify({ matched: count }, null, 2));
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
            const reason = printable(input.reason, 500);
            const done = await fulfill(id, reason || undefined);
            return toolResult(done ? `${id}: condition fulfilled` : `no active condition automation: ${id}`, !done);
        },
    };

    for (const tool of [createTool, listTool, pauseTool, resumeTool, deleteTool, updateTool, emitTool, fulfillTool]) {
        pi.registerTool({ ...tool, exposure: "codemode" } as never);
    }

    // --------------------------------------------------------------- command

    /**
     * One human card for any automation that needs a human in the loop — a
     * payment, or an unattended shell command. The card is shown *when the
     * automation is scheduled*, and says plainly that the same permission is
     * reused on every future run. For payments, accepting also signs the
     * scoped HMAC authorization. Deny/Esc creates nothing.
     */
    async function approveAutomation(
        ctx: ExtensionContext,
        input: {
            name: string;
            trigger: Trigger;
            action: Action;
            condition?: string;
            lifetime?: string;
            maxUses?: number;
        },
    ): Promise<{ authorization?: PaymentAuthorization } | undefined> {
        const needsHuman = input.action.type === "payment" || input.action.type === "shell";
        if (!needsHuman) return {};

        // Pin a saved name to an address *before* showing or signing the series.
        // A later edit to the book must not redirect a recurring payment.
        if (input.action.type === "payment" && !ADDRESS_RE.test(input.action.to) && !/\.eth$/i.test(input.action.to)) {
            const chainId = input.action.chainId ?? Number(process.env.EVM_CHAIN_ID);
            if (!Number.isSafeInteger(chainId) || chainId <= 0) {
                ctx.ui.notify("Specify the chain to resolve a saved payment contact.", "error");
                return undefined;
            }
            const resolved = await resolveRecipient(input.action.to, {
                contacts: loadContacts(walletConfig().contactbookFile),
                chainId,
                addressKind: "evm",
                allowRailgun: false,
            });
            if (resolved.needsClarification || !resolved.address || !ADDRESS_RE.test(resolved.address)) {
                ctx.ui.notify("Select one saved contact with a public address on this chain.", "error");
                return undefined;
            }
            input.action.to = resolved.address;
            input.action.chainId = chainId;
        }
        let authorization: PaymentAuthorization | undefined;
        const approvalReasons = [
            `Runs: ${triggerText(input.trigger)}`,
            `Action: ${actionText(input.action)}`,
            // The key sentence the human must see before they accept a recurring job.
            "This permission will be used throughout: every run of this automation reuses the same scope " +
                "until it expires, runs out of uses, or you delete it with /automations delete.",
            "The model cannot approve this. Deny or Esc creates nothing.",
        ];

        if (input.action.type === "payment") {
            if (input.trigger.type === "condition" && !input.condition) {
                if ("notify" in ctx.ui)
                    ctx.ui.notify(
                        "A payment automation with a condition trigger needs a 'condition' describing what the agent must verify.",
                        "error",
                    );
                return undefined;
            }
            const lifetime = input.lifetime ?? "24 hours";
            const lifetimeMs = parseDuration(lifetime);
            if (lifetimeMs === null) {
                if ("notify" in ctx.ui) ctx.ui.notify("Lifetime must look like '24 hours' or '90 minutes'.", "error");
                return undefined;
            }
            const maxUses = input.maxUses ?? 1;
            const candidate: PaymentAuthorization = {
                id: `payauth_${randomBytes(8).toString("hex")}`,
                to: input.action.to,
                amount: input.action.amount,
                token: input.action.token ?? "ETH",
                ...(input.action.chainId !== undefined ? { chainId: input.action.chainId } : {}),
                ...(input.action.memo ? { memo: input.action.memo } : {}),
                condition: input.condition ?? `the ${input.trigger.type} trigger fires`,
                signedAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + lifetimeMs).toISOString(),
                maxUses,
                uses: 0,
                mac: "",
            };
            approvalReasons.push(
                input.trigger.type === "condition"
                    ? `Condition the agent must verify before releasing: ${input.condition}`
                    : `Released automatically when the ${input.trigger.type} trigger fires; no further condition check`,
                `Expires: ${candidate.expiresAt}`,
                `Max executions: ${maxUses}`,
                ...(input.action.chainId ? [`Chain: ${input.action.chainId}`] : []),
            );
            authorization = candidate;
        }

        const allowed = await requestPermission(ctx, {
            title: authorization ? "Sign a deferred payment automation?" : "Allow a scheduled shell command?",
            description:
                `The agent scheduled "${input.name}". If you allow, this same permission applies to every ` +
                "run of this automation; you are approving the series now, not a single execution. " +
                (authorization
                    ? "The signed wallet policy is still the final gate on any transfer. The model cannot approve this card."
                    : "The command runs in-process without another prompt. The model cannot approve this card."),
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
            details: authorization ? `Authorization ${authorization.id}` : `Automation: ${input.name}`,
        });
        if (!allowed) return undefined;
        return authorization ? { authorization: { ...authorization, mac: signAuthorization(authorization) } } : {};
    }

    async function createFromArgs(args: string, ctx: ExtensionCommandContext): Promise<void> {
        let raw: unknown;
        try {
            raw = JSON.parse(args);
        } catch {
            ctx.ui.notify('Invalid JSON. Expected {"name", "trigger", "action", "expires?"}.', "error");
            return;
        }
        const input = raw as Record<string, unknown>;
        const name = printable(input.name, 120);
        const trigger = parseTrigger(input.trigger);
        const action = parseAction(input.action);
        const expires = input.expires === undefined ? undefined : printable(input.expires, 40);
        if (!name || !trigger || !action) {
            ctx.ui.notify("Invalid name, trigger or action.", "error");
            return;
        }
        const maxUses = input.maxUses === undefined ? undefined : Number(input.maxUses);
        if (maxUses !== undefined && (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 100)) {
            ctx.ui.notify("maxUses must be a whole number between 1 and 100.", "error");
            return;
        }
        const approval = await approveAutomation(ctx, {
            name,
            trigger,
            action,
            condition: printable(input.condition, 500) || undefined,
            lifetime: printable(input.lifetime, 64) || undefined,
            maxUses,
        });
        if (!approval) {
            ctx.ui.notify("Automation not approved; nothing created.", "warning");
            return;
        }
        const record = makeRecord({
            name,
            trigger,
            action,
            ...(expires ? { expires } : {}),
            authorization: approval.authorization,
            state: { humanApprovedAt: new Date().toISOString(), approvalScope: actionText(action) },
        });
        if (!record) {
            ctx.ui.notify("Invalid trigger or expiry.", "error");
            return;
        }
        await add(record);
        ctx.ui.notify(`Created ${record.id} · ${record.name}`, "info");
    }

    async function guidedCreate(ctx: ExtensionCommandContext): Promise<void> {
        const name = (await ctx.ui.input("Automation name", "e.g. pay invoice when CI is green"))?.trim();
        if (!name) return;
        const triggerKind = await ctx.ui.select("Trigger", ["at", "every", "cron", "event", "condition"]);
        if (!triggerKind) return;
        let trigger: Trigger | null = null;
        if (triggerKind === "at") {
            const at = await ctx.ui.input("Time", "2026-12-01T09:00 or 'in 20 minutes'");
            if (at) trigger = parseTrigger({ type: "at", at });
        } else if (triggerKind === "every") {
            const every = await ctx.ui.input("Interval", "90 seconds / 2 hours");
            if (every) trigger = parseTrigger({ type: "every", every });
        } else if (triggerKind === "cron") {
            const cron = await ctx.ui.input("Cron", "0 9 * * 1-5");
            if (cron) {
                const tz = await ctx.ui.input("Time zone (blank = UTC)", "America/New_York");
                trigger = parseTrigger({ type: "cron", cron, ...(tz ? { tz } : {}) });
            }
        } else if (triggerKind === "event") {
            const server = await ctx.ui.input("MCP server", "pi-wallet");
            const event = await ctx.ui.input("Event name", "payment_received");
            if (server && event) trigger = parseTrigger({ type: "event", server, event });
        } else {
            const statement = await ctx.ui.input("Condition the agent will verify", "invoice marked paid in the ERP");
            if (statement) trigger = parseTrigger({ type: "condition", statement });
        }
        if (!trigger) {
            ctx.ui.notify("Invalid trigger.", "error");
            return;
        }

        const actionKind = await ctx.ui.select("Action", ["prompt", "shell", "code", "payment"]);
        if (!actionKind) return;
        let action: Action | null = null;
        let paymentCondition: string | undefined;
        let paymentLifetime: string | undefined;
        if (actionKind === "prompt") {
            const prompt = await ctx.ui.editor("Message for the agent", "");
            if (prompt) action = parseAction({ type: "prompt", prompt });
        } else if (actionKind === "shell") {
            const command = await ctx.ui.input("Shell command", "echo done");
            if (command) action = parseAction({ type: "shell", command });
        } else if (actionKind === "code") {
            const code = await ctx.ui.editor("Code Mode script", "text('hello');");
            if (code) action = parseAction({ type: "code", code });
        } else {
            const to = await ctx.ui.input("Recipient", "0x… / Alice / alice.eth");
            const amount = await ctx.ui.input("Max amount", "25");
            const token = await ctx.ui.input("Token", "USDC");
            const memo = await ctx.ui.input("Memo (optional)", "invoice 42");
            const condition = await ctx.ui.input("Condition to verify before paying", "CI build turns green");
            if (!to || !amount || !condition) return;
            const candidate = parseAction({
                type: "payment",
                to,
                amount,
                ...(token ? { token } : {}),
                ...(memo ? { memo } : {}),
            });
            if (!candidate || candidate.type !== "payment") {
                ctx.ui.notify("Invalid payment fields.", "error");
                return;
            }
            paymentCondition = condition;
            paymentLifetime = (await ctx.ui.input("Authorization lifetime", "24 hours")) ?? "24 hours";
            action = candidate;
        }
        if (!action) {
            ctx.ui.notify("Invalid action.", "error");
            return;
        }

        const expires = await ctx.ui.input("Automation expiry (optional, e.g. '7 days')", "");
        const approval = await approveAutomation(ctx, {
            name,
            trigger,
            action,
            condition: paymentCondition,
            lifetime: paymentLifetime,
        });
        if (!approval) {
            ctx.ui.notify("Automation not approved; nothing created.", "warning");
            return;
        }
        const expiresIso = expires ? parseDuration(expires) : null;
        const record = makeRecord({
            name,
            trigger,
            action,
            authorization: approval.authorization,
            state: { humanApprovedAt: new Date().toISOString(), approvalScope: actionText(action) },
            ...(expiresIso !== null ? { expires: new Date(Date.now() + expiresIso).toISOString() } : {}),
        });
        if (!record) {
            ctx.ui.notify("Invalid trigger or expiry.", "error");
            return;
        }
        await add(record);
        ctx.ui.notify(`Created ${record.id} · ${record.name}`, "info");
    }

    pi.registerCommand("automations", {
        description: "List, create, pause, resume, run or delete scheduled automations and deferred payments",
        handler: async (args, ctx) => {
            if (!ctx.hasUI) return;
            const [verb, ...rest] = (args ?? "").trim().split(/\s+/);
            const id = rest[0];
            const action = verb ?? "";

            if (!action || action === "list") {
                ctx.ui.notify(
                    store.records.length
                        ? `${store.records.length} automation(s):\n${store.records.map(describe).join("\n")}`
                        : "No automations. /automations create payment '{\"name\":...}' or /automations help.",
                    "info",
                );
                return;
            }
            if (action === "help") {
                ctx.ui.notify(
                    "/automations                       list\n" +
                        "/automations show <id>              full record (MAC redacted)\n" +
                        "/automations create                 guided setup\n" +
                        "/automations create <json>          JSON setup; payment needs 'condition'\n" +
                        "                                    payment/shell shows a popup covering every run\n" +
                        "                                    (the agent can also create jobs with automation_create)\n" +
                        "/automations pause|resume <id>      change status\n" +
                        "/automations delete <id>            delete permanently\n" +
                        "/automations run <id>               fire once now\n" +
                        "/automations emit <server> <event>  push an event trigger\n" +
                        "/automations fulfill <id> [reason]  mark a condition met (agent uses automation_fulfill)",
                    "info",
                );
                return;
            }
            if (action === "create") {
                const remainder = (args ?? "").trim().slice("create".length).trim();
                if (remainder.startsWith("{")) await createFromArgs(remainder, ctx);
                else await guidedCreate(ctx);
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
                const status = action === "pause" ? "paused" : "active";
                let changed = false;
                await mutateStore((current) => {
                    const record = findAutomation(current, id);
                    if (!record) return;
                    record.status = status;
                    if (status === "paused") delete record.nextDueAt;
                    else {
                        const due = nextDue(record.trigger, Date.now(), record.tz);
                        if (due !== null) record.nextDueAt = new Date(due).toISOString();
                    }
                    changed = true;
                });
                store = readStore();
                updateStatus(ctx);
                ctx.ui.notify(changed ? `${id}: ${status}` : `No such automation: ${id}`, changed ? "info" : "error");
                return;
            }
            if (action === "delete") {
                if (!id) {
                    ctx.ui.notify("Usage: /automations delete <id>", "error");
                    return;
                }
                let removed = false;
                await mutateStore((current) => {
                    const before = current.records.length;
                    current.records = current.records.filter((record) => record.id !== id);
                    removed = current.records.length !== before;
                });
                store = readStore();
                ctx.ui.notify(removed ? `${id}: deleted` : `No such automation: ${id}`, removed ? "info" : "error");
                return;
            }
            if (action === "run") {
                const record = id ? findAutomation(store, id) : undefined;
                if (!record) {
                    ctx.ui.notify(id ? `No such automation: ${id}` : "Usage: /automations run <id>", "error");
                    return;
                }
                await fire(record, "manual");
                return;
            }
            if (action === "emit") {
                const server = id;
                const event = rest[1];
                if (!server || !event) {
                    ctx.ui.notify("Usage: /automations emit <server> <event>", "error");
                    return;
                }
                const count = await emit(server, event);
                ctx.ui.notify(`${count} automation(s) matched`, "info");
                return;
            }
            if (action === "fulfill") {
                if (!id) {
                    ctx.ui.notify("Usage: /automations fulfill <id> [reason]", "error");
                    return;
                }
                const done = await fulfill(id, rest.slice(1).join(" "));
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
export const __automationsTest = { describe, freezeAt, parseAt, parseDuration, parseStore, verifyAuthorization };
