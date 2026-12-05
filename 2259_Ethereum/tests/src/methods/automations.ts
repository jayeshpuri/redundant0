import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { signAuthorization } from "../../../source/packages/automations/src/store.ts";
import { parseStore, type Automation, type PaymentAuthorization } from "../../../source/packages/automations/src/types.ts";
import type { MethodContext, ShowcaseMethod } from "../types.ts";
import { piCommand } from "./pi.ts";
import { optionalNumber, requireString, showcaseSession } from "./sessions.ts";

interface AutomationRecord {
    id?: string;
    name?: string;
    status?: string;
    runCount?: number;
    lastOutcome?: string;
    [key: string]: unknown;
}

function records(context: MethodContext, session: string): AutomationRecord[] {
    const resource = showcaseSession(context, session);
    if (!resource.home) throw new Error("Automation inspection requires an isolated Pi home");
    try {
        const store = JSON.parse(readFileSync(join(resource.home, ".pi", "wallet", "automations.json"), "utf8")) as {
            records?: unknown;
        };
        return Array.isArray(store.records) ? (store.records as AutomationRecord[]) : [];
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
    }
}

function select(input: Record<string, unknown>, values: AutomationRecord[]): AutomationRecord | undefined {
    if (typeof input.id === "string") return values.find((record) => record.id === input.id);
    if (typeof input.name === "string") return values.find((record) => record.name === input.name);
    throw new Error("automation method requires id or name");
}

export const automationRead: ShowcaseMethod = (input, context) => {
    const session = requireString(input, "session");
    const values = records(context, session);
    if (input.id === undefined && input.name === undefined) return { records: values };
    return { record: select(input, values) ?? null };
};

export const automationWait: ShowcaseMethod = async (input, context) => {
    const session = requireString(input, "session");
    const timeoutMs = optionalNumber(input, "timeoutMs", 10_000);
    const intervalMs = optionalNumber(input, "intervalMs", 100);
    const minimumRuns = input.runCount === undefined ? undefined : optionalNumber(input, "runCount", 1);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (context.signal.aborted) throw context.signal.reason;
        const record = select(input, records(context, session));
        const statusMatches = input.status === undefined || record?.status === input.status;
        const outcomeMatches = input.outcome === undefined || record?.lastOutcome === input.outcome;
        const runsMatch = minimumRuns === undefined || (record?.runCount ?? 0) >= minimumRuns;
        if (record && statusMatches && outcomeMatches && runsMatch) return { record };
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new Error(`Automation did not reach the requested state within ${timeoutMs}ms`);
};

/**
 * Seed an existing, human-signed payment automation (e.g. a rent schedule the
 * user approved earlier) in an isolated home. The authorization is signed with
 * the product's own signAuthorization and a fresh key in that home, so the
 * scheduler loads it exactly as one created through the approval card. A
 * hand-written record would be dropped by the store's validator.
 */
export const fixturesAutomation: ShowcaseMethod = (input) => {
    const walletDir = join(resolve(requireString(input, "home")), ".pi", "wallet");
    mkdirSync(walletDir, { recursive: true, mode: 0o700 });
    const now = Date.now();
    const lifetimeDays = optionalNumber(input, "lifetimeDays", 100);
    const maxUses = optionalNumber(input, "maxUses", 3);
    const token = typeof input.token === "string" ? input.token : "USDC";
    const authorization: PaymentAuthorization = {
        id: `payauth_${randomBytes(8).toString("hex")}`,
        to: requireString(input, "to"),
        amount: requireString(input, "amount"),
        token,
        condition: "the cron trigger fires",
        signedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + lifetimeDays * 86_400_000).toISOString(),
        maxUses,
        uses: 0,
        mac: "",
    };
    authorization.mac = signAuthorization(authorization, join(walletDir, "automations.key"));
    const record: Automation = {
        id: `aut_${randomBytes(8).toString("hex")}`,
        name: requireString(input, "name"),
        trigger: { type: "cron", cron: requireString(input, "cron") },
        action: { type: "payment", to: authorization.to, amount: authorization.amount, token },
        status: "active",
        createdAt: new Date(now).toISOString(),
        nextDueAt: requireString(input, "nextDueAt"),
        runCount: 0,
        state: {},
        authorization,
    };
    const store = { version: 1 as const, records: [record] };
    if (parseStore(store).records.length !== 1)
        throw new Error("fixtures.automation produced a record the store would reject");
    writeFileSync(join(walletDir, "automations.json"), `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
    return { id: record.id, name: record.name, authorizationId: authorization.id };
};

export const automationAction: ShowcaseMethod = async (input, context) => {
    const action = requireString(input, "action");
    if (!["run", "pause", "resume", "delete", "fulfill", "emit"].includes(action)) {
        throw new Error("automation.action supports run, pause, resume, delete, fulfill, and emit");
    }
    let suffix: string;
    if (action === "emit") {
        suffix = `${requireString(input, "server")} ${requireString(input, "event")}`;
    } else {
        suffix = requireString(input, "id");
        if (action === "fulfill" && typeof input.reason === "string" && input.reason.trim())
            suffix += ` ${input.reason.trim()}`;
    }
    return await piCommand(
        { session: requireString(input, "session"), command: `/automations ${action} ${suffix}` },
        context,
    );
};
