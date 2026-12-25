/**
 * Automation record types and validators.
 *
 * The shape deliberately mirrors OpenCode's `tools.automation.*` surface so a
 * script written there is easy to port: `{ name, trigger, action, expires? }`
 * plus a persisted `status`, run counters and JSON `state`.
 *
 * Pi has two extra triggers/actions that OpenCode does not need:
 *   - `condition`: fired by the agent with `tools.automation_fulfill()` once it
 *     observes that the human's stated condition is met;
 *   - `payment`: a human-signed authorization ("sign now") that the agent is
 *     allowed to execute later ("pay later") when the automation fires.
 *
 * Every validator is fail-closed: malformed or oversized input is rejected
 * before it can reach the scheduler or the wallet.
 */

export type Trigger =
    | { type: "at"; at: string; tz?: string }
    | { type: "every"; every: string }
    | { type: "cron"; cron: string; tz?: string }
    | { type: "event"; server: string; event: string; args?: Record<string, unknown> }
    | { type: "condition"; statement: string };

export type Action =
    | { type: "prompt"; prompt: string; deliverAs?: "steer" | "followUp" }
    | { type: "code"; code: string }
    | { type: "shell"; command: string; args?: string[] }
    | {
          type: "payment";
          to: string;
          amount: string;
          token?: string;
          chainId?: number;
          memo?: string;
          authorizationId?: string;
      };

export type AutomationStatus = "active" | "paused" | "done";

export type Outcome = "fired" | "late" | "skipped" | "disabled" | "failed" | "expired";

/** A human-approved, HMAC-bound payment scope. Never created by the model. */
export interface PaymentAuthorization {
    id: string;
    to: string;
    amount: string;
    token: string;
    chainId?: number;
    memo?: string;
    /** The condition the human was told the agent would check before paying. */
    condition: string;
    signedAt: string;
    expiresAt: string;
    maxUses: number;
    uses: number;
    /** The automation this scope belongs to; MAC-bound so it cannot be moved to another record. */
    automationId?: string;
    /** Canonical JSON of the trigger the human approved; MAC-bound so the schedule cannot be swapped. */
    trigger?: string;
    mac: string;
}

/** Who scheduled an automation. Missing on older records, which are treated as agent-created. */
export type Creator = "human" | "agent";

/** A human approval card accepted when the automation was scheduled. */
export interface Approval {
    approvedAt: string;
    /** The scope text the human saw, e.g. "shell: ./backup.sh". */
    scope: string;
}

export interface Automation {
    id: string;
    name: string;
    trigger: Trigger;
    action: Action;
    status: AutomationStatus;
    createdAt: string;
    createdBy?: Creator;
    approval?: Approval;
    /** Consecutive failed runs; reset by a successful run or a resume. */
    failures?: number;
    /** Absolute ISO time of the next time-based run; absent for event/condition. */
    nextDueAt?: string;
    expires?: string;
    runCount: number;
    lastRunAt?: string;
    lastOutcome?: Outcome;
    lastOutput?: string;
    state: Record<string, unknown>;
    tz?: string;
    /** Set when `action.type === "payment"`. */
    authorization?: PaymentAuthorization;
}

export interface AutomationStore {
    version: 1;
    records: Automation[];
}

const ID_RE = /^aut_[0-9a-f]{16}$/;
const AUTH_RE = /^payauth_[0-9a-f]{16}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ENS_RE = /^(?:[a-z0-9-]+\.)+eth$/i;
const AMOUNT_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const CONTROL_GLOBAL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
export const MAX_STATE_CHARS = 8_192;
export const MAX_OUTPUT_CHARS = 2_000;

/**
 * Display text from an untrusted source (command output, error messages): ANSI escape
 * sequences and control characters are removed so a coloured `ls` cannot make the
 * stored record invalid, then the result is capped.
 */
export function cleanText(value: string, max: number): string {
    return value.replace(ANSI_RE, "").replace(CONTROL_GLOBAL_RE, " ").trim().slice(0, max);
}

/** Canonical JSON of a trigger, as bound into a payment authorization's MAC. */
export function triggerKey(trigger: Trigger): string {
    const sorted = Object.fromEntries(Object.entries(trigger).sort(([left], [right]) => left.localeCompare(right)));
    return JSON.stringify(sorted);
}

/** True when `state` serializes within the persisted cap. */
export function stateFits(state: Record<string, unknown>): boolean {
    try {
        return JSON.stringify(state).length <= MAX_STATE_CHARS;
    } catch {
        return false;
    }
}

function text(value: unknown, max: number): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > max || CONTROL_RE.test(trimmed)) return null;
    return trimmed;
}

function optionalText(value: unknown, max: number): string | undefined | null {
    if (value === undefined || value === null || value === "") return undefined;
    return text(value, max);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedState(value: unknown): Record<string, unknown> | null {
    if (value === undefined) return {};
    if (!isPlainObject(value)) return null;
    try {
        if (JSON.stringify(value).length > MAX_STATE_CHARS) return null;
    } catch {
        return null;
    }
    return value;
}

function validAmount(value: unknown): value is string {
    if (typeof value !== "string" || !AMOUNT_RE.test(value)) return false;
    const number = Number(value);
    return Number.isFinite(number) && number > 0 && number <= 1e18;
}

function validRecipient(value: unknown): value is string {
    if (typeof value !== "string") return false;
    const candidate = value.trim();
    return (
        candidate.length <= 200 &&
        !CONTROL_RE.test(candidate) &&
        (ADDRESS_RE.test(candidate) || ENS_RE.test(candidate) || /^[A-Za-z][\w .'-]{0,79}$/.test(candidate))
    );
}

export function parseTrigger(input: unknown): Trigger | null {
    if (!isPlainObject(input)) return null;
    switch (input.type) {
        case "at": {
            const at = text(input.at, 64);
            if (!at) return null;
            const tz = optionalText(input.tz, 64);
            return tz === null ? null : { type: "at", at, ...(tz ? { tz } : {}) };
        }
        case "every": {
            const every = text(input.every, 64);
            return every ? { type: "every", every } : null;
        }
        case "cron": {
            const cron = text(input.cron, 64);
            if (!cron) return null;
            const tz = optionalText(input.tz, 64);
            return tz === null ? null : { type: "cron", cron, ...(tz ? { tz } : {}) };
        }
        case "event": {
            const server = text(input.server, 100);
            const event = text(input.event, 100);
            if (!server || !event) return null;
            const args = input.args === undefined ? undefined : boundedState(input.args);
            return args === null ? null : { type: "event", server, event, ...(args ? { args } : {}) };
        }
        case "condition": {
            const statement = text(input.statement, 500);
            return statement ? { type: "condition", statement } : null;
        }
        default:
            return null;
    }
}

export function parseAction(input: unknown): Action | null {
    if (!isPlainObject(input)) return null;
    switch (input.type) {
        case "prompt": {
            const prompt = text(input.prompt, 8_000);
            if (!prompt) return null;
            const deliverAs = input.deliverAs;
            return deliverAs === "steer" || deliverAs === "followUp"
                ? { type: "prompt", prompt, deliverAs }
                : { type: "prompt", prompt };
        }
        case "code": {
            const code = text(input.code, 32_000);
            return code ? { type: "code", code } : null;
        }
        case "shell": {
            const command = text(input.command, 8_000);
            if (!command) return null;
            if (input.args !== undefined) {
                if (
                    !Array.isArray(input.args) ||
                    input.args.length > 64 ||
                    !input.args.every((arg) => typeof arg === "string" && arg.length <= 1_000 && !CONTROL_RE.test(arg))
                ) {
                    return null;
                }
                return { type: "shell", command, args: input.args as string[] };
            }
            return { type: "shell", command };
        }
        case "payment": {
            if (!validRecipient(input.to) || !validAmount(input.amount)) return null;
            const token = optionalText(input.token, 32);
            const memo = optionalText(input.memo, 200);
            const authorizationId = optionalText(input.authorizationId, 64);
            if (token === null || memo === null || authorizationId === null) return null;
            const chainId = input.chainId;
            if (chainId !== undefined && (!Number.isSafeInteger(chainId) || (chainId as number) < 1)) return null;
            return {
                type: "payment",
                to: (input.to as string).trim(),
                amount: input.amount,
                ...(token ? { token } : {}),
                ...(chainId !== undefined ? { chainId: chainId as number } : {}),
                ...(memo ? { memo } : {}),
                ...(authorizationId ? { authorizationId } : {}),
            };
        }
        default:
            return null;
    }
}

/** Fields bound by the authorization MAC. `uses` is deliberately excluded: it changes on spend. */
export function authorizationFields(auth: PaymentAuthorization): Record<string, unknown> {
    return {
        id: auth.id,
        to: auth.to,
        amount: auth.amount,
        token: auth.token,
        ...(auth.chainId !== undefined ? { chainId: auth.chainId } : {}),
        ...(auth.memo ? { memo: auth.memo } : {}),
        condition: auth.condition,
        signedAt: auth.signedAt,
        expiresAt: auth.expiresAt,
        maxUses: auth.maxUses,
        // Older authorizations predate these bindings; when present they are signed, so
        // stripping or editing either one breaks the MAC.
        ...(auth.automationId !== undefined ? { automationId: auth.automationId } : {}),
        ...(auth.trigger !== undefined ? { trigger: auth.trigger } : {}),
    };
}

export function parseAuthorization(input: unknown): PaymentAuthorization | null {
    if (!isPlainObject(input)) return null;
    if (typeof input.id !== "string" || !AUTH_RE.test(input.id)) return null;
    if (!validRecipient(input.to) || !validAmount(input.amount)) return null;
    const token = text(input.token, 32);
    const condition = text(input.condition, 500);
    const signedAt = text(input.signedAt, 40);
    const expiresAt = text(input.expiresAt, 40);
    const mac = text(input.mac, 128);
    if (!token || !condition || !signedAt || !expiresAt || !mac) return null;
    if (!Number.isFinite(Date.parse(signedAt)) || !Number.isFinite(Date.parse(expiresAt))) return null;
    if (!Number.isSafeInteger(input.maxUses) || (input.maxUses as number) < 1 || (input.maxUses as number) > 100)
        return null;
    if (
        !Number.isSafeInteger(input.uses) ||
        (input.uses as number) < 0 ||
        (input.uses as number) > (input.maxUses as number)
    )
        return null;
    const memo = optionalText(input.memo, 200);
    const chainId = input.chainId;
    if (memo === null || (chainId !== undefined && (!Number.isSafeInteger(chainId) || (chainId as number) < 1)))
        return null;
    if (input.automationId !== undefined && (typeof input.automationId !== "string" || !ID_RE.test(input.automationId)))
        return null;
    if (input.trigger !== undefined && (typeof input.trigger !== "string" || input.trigger.length > 2_000)) return null;
    return {
        id: input.id,
        to: (input.to as string).trim(),
        amount: input.amount,
        token,
        ...(chainId !== undefined ? { chainId: chainId as number } : {}),
        ...(memo ? { memo } : {}),
        condition,
        signedAt,
        expiresAt,
        maxUses: input.maxUses as number,
        uses: input.uses as number,
        ...(input.automationId !== undefined ? { automationId: input.automationId as string } : {}),
        ...(input.trigger !== undefined ? { trigger: input.trigger as string } : {}),
        mac,
    };
}

function parseApproval(input: unknown): Approval | undefined | null {
    if (input === undefined) return undefined;
    if (!isPlainObject(input)) return null;
    const approvedAt = text(input.approvedAt, 40);
    const scope = text(input.scope, 500);
    if (!approvedAt || !scope || !Number.isFinite(Date.parse(approvedAt))) return null;
    return { approvedAt, scope };
}

function parseOutcome(value: unknown): Outcome | undefined | null {
    if (value === undefined || value === null) return undefined;
    return value === "fired" ||
        value === "late" ||
        value === "skipped" ||
        value === "disabled" ||
        value === "failed" ||
        value === "expired"
        ? value
        : null;
}

export function parseAutomation(input: unknown): Automation | null {
    if (!isPlainObject(input)) return null;
    if (typeof input.id !== "string" || !ID_RE.test(input.id)) return null;
    const name = text(input.name, 120);
    const trigger = parseTrigger(input.trigger);
    const action = parseAction(input.action);
    const createdAt = text(input.createdAt, 40);
    if (!name || !trigger || !action || !createdAt || !Number.isFinite(Date.parse(createdAt))) return null;

    const status = input.status;
    if (status !== "active" && status !== "paused" && status !== "done") return null;
    const boundedInput = boundedState(input.state);
    if (boundedInput === null) return null;
    const state: Record<string, unknown> = { ...boundedInput };

    const nextDueAt = optionalText(input.nextDueAt, 40);
    const expires = optionalText(input.expires, 40);
    const lastRunAt = optionalText(input.lastRunAt, 40);
    // Display-only and fed by command output: clean it instead of rejecting the whole record.
    const lastOutput =
        typeof input.lastOutput === "string" ? cleanText(input.lastOutput, MAX_OUTPUT_CHARS) || undefined : undefined;
    const tz = optionalText(input.tz, 64);
    const outcome = parseOutcome(input.lastOutcome);
    if ([nextDueAt, expires, lastRunAt, tz, outcome].includes(null)) return null;
    const createdBy = input.createdBy;
    if (createdBy !== undefined && createdBy !== "human" && createdBy !== "agent") return null;
    const failures = input.failures;
    if (failures !== undefined && (!Number.isSafeInteger(failures) || (failures as number) < 0)) return null;

    // Older records kept the approval in free-form state. Only shell and payment actions were
    // ever approved by a card; the keys are dropped from state for every action.
    let approval = parseApproval(input.approval);
    if (approval === null) return null;
    if ("humanApprovedAt" in state || "approvalScope" in state) {
        const { humanApprovedAt, approvalScope } = state;
        if (
            approval === undefined &&
            (action.type === "shell" || action.type === "payment") &&
            typeof humanApprovedAt === "string" &&
            typeof approvalScope === "string"
        ) {
            approval = parseApproval({ approvedAt: humanApprovedAt, scope: approvalScope }) ?? undefined;
        }
        delete state.humanApprovedAt;
        delete state.approvalScope;
    }
    if (
        [nextDueAt, expires, lastRunAt].some(
            (value) => typeof value === "string" && !Number.isFinite(Date.parse(value)),
        )
    )
        return null;
    if (!Number.isSafeInteger(input.runCount) || (input.runCount as number) < 0) return null;

    const authorization = input.authorization === undefined ? undefined : parseAuthorization(input.authorization);
    if (authorization === null) return null;

    return {
        id: input.id,
        name,
        trigger,
        action,
        status,
        createdAt,
        ...(createdBy ? { createdBy: createdBy as Creator } : {}),
        ...(approval ? { approval } : {}),
        ...(failures ? { failures: failures as number } : {}),
        ...(nextDueAt ? { nextDueAt } : {}),
        ...(expires ? { expires } : {}),
        runCount: input.runCount as number,
        ...(lastRunAt ? { lastRunAt } : {}),
        ...(outcome ? { lastOutcome: outcome } : {}),
        ...(lastOutput ? { lastOutput } : {}),
        state,
        ...(tz ? { tz } : {}),
        ...(authorization ? { authorization } : {}),
    };
}

export function parseStore(input: unknown): AutomationStore {
    if (!isPlainObject(input) || input.version !== 1 || !Array.isArray(input.records)) {
        return { version: 1, records: [] };
    }
    const seen = new Set<string>();
    const records: Automation[] = [];
    for (const raw of input.records) {
        const record = parseAutomation(raw);
        if (record && !seen.has(record.id)) {
            seen.add(record.id);
            records.push(record);
        }
    }
    return { version: 1, records };
}
