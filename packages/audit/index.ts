/**
 * Egress and Jev audit blocks in the session chat, never in the LLM context.
 *
 * Every block is a `custom_message` with `display: true` (visible in the TUI and
 * in `/export`) and `triggerTurn: false` (the agent never reacts to it). Custom
 * messages *are* included in the transcript by default, so the `context` and
 * `context_with_system` handlers strip audit messages before every provider
 * call. That filter is the boundary; without it the rows reach the model.
 *
 * Timing:
 * - `[egress]` buffers every source (Pi provider, wallet MCP JSONL, sandbox,
 *   Jev fetch) and flushes one combined block at the end of the prompt
 *   (`agent_end`), so the table is complete when the turn finishes.
 * - `[decision-hook]` is grouped per assistant turn (`turn_end`), so a burst of Jev
 *   decisions becomes one table instead of several.
 *
 * Display (`EGRESS_CHAT`):
 * - `hidden` (default): the TUI renders nothing, but `display: true` keeps the
 *   full block in `/export`; `ctrl+o` expands it inline.
 * - `collapsed`: visible summary with a `ctrl+o` expand hint.
 * - `full`: visible markdown table.
 *
 * Sources:
 * - Pi provider requests/responses (`before_provider_request` /
 *   `after_provider_response`).
 * - The Decision Hook guard: Jev decisions via `onDecision`, and its outbound fetch
 *   via the sink in `packages/decision-hook/src/client.ts`.
 * - The wallet MCP process, which appends redacted JSONL that `tail.ts` reads.
 * - zkAPI delegations (`packages/zkapi/src/audit-sink.ts`): destination, model, cap and
 *   status per `zkapi_delegate` call; never the task or answer text.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { setDecisionHookEgressSink } from "../decision-hook/src/client.ts";
import { onDecision } from "../decision-hook/src/state.ts";
import { setZkapiEgressSink } from "../zkapi/src/audit-sink.ts";
import {
    EGRESS_HEADERS,
    DECISION_HOOK_HEADERS,
    egressRows,
    decisionHookRows,
    renderEgress,
    renderDecisionHook,
} from "./format.ts";
import { createAuditRenderer, createHiddenRenderer, type AuditDetails } from "./renderer.ts";
import { createEgressTailer } from "./tail.ts";
import type { EgressEvent, DecisionHookDecisionRow } from "./types.ts";

// Resumed sessions may contain retired audit entries. Keep them out of provider requests.
const AUDIT_TYPES = new Set(["egress", "decision-hook", "pii"]);
const MAX_BUFFER = 500;

type ChatMode = "hidden" | "collapsed" | "full";

/** `hidden` (default) keeps the transcript clean; `/export` keeps every row. */
function chatMode(): ChatMode {
    const raw = (process.env.EGRESS_CHAT ?? "hidden").trim().toLowerCase();
    return raw === "collapsed" || raw === "full" ? raw : "hidden";
}

function isAuditMessage(message: { role?: unknown; customType?: unknown }): boolean {
    return message.role === "custom" && typeof message.customType === "string" && AUDIT_TYPES.has(message.customType);
}

function normalizeToolName(name: string): string {
    const normalized = name.trim().toLowerCase();
    const segments = normalized.split("__");
    return segments.length > 1 ? segments[segments.length - 1]! : normalized;
}

function payloadBytes(payload: unknown): number {
    try {
        return Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8");
    } catch {
        return 0;
    }
}

function payloadModel(payload: unknown): string | undefined {
    if (payload && typeof payload === "object" && "model" in payload) {
        const model = (payload as { model?: unknown }).model;
        if (typeof model === "string") return model;
    }
    return undefined;
}

function clip(value: string, max = 160): string {
    const oneLine = value.replace(/\s+/g, " ").trim();
    return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

function pushBounded<T>(buffer: T[], row: T): void {
    buffer.push(row);
    if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
}

export function registerAudit(pi: ExtensionAPI): void {
    const egress: EgressEvent[] = [];
    const decisionHook: DecisionHookDecisionRow[] = [];
    const tailer = createEgressTailer(process.env.EGRESS_LOG_FILE);
    const mode = chatMode();

    // -------------------------------------------------------------- chat blocks

    const send = (customType: "egress" | "decision-hook", content: string, details: AuditDetails): void => {
        try {
            pi.sendMessage(
                {
                    customType,
                    content,
                    // `display: true` keeps the block in `/export` by default. In hidden
                    // mode the renderer draws nothing, so the chat stays clean.
                    display: true,
                    details,
                },
                { triggerTurn: false },
            );
        } catch {
            // Best effort: never let an audit block break the turn or shutdown.
        }
    };

    if (mode === "hidden") {
        pi.registerMessageRenderer<AuditDetails>("egress", createHiddenRenderer());
        pi.registerMessageRenderer<AuditDetails>("decision-hook", createHiddenRenderer());
    } else if (mode === "collapsed") {
        pi.registerMessageRenderer<AuditDetails>("egress", createAuditRenderer("egress"));
        pi.registerMessageRenderer<AuditDetails>("decision-hook", createAuditRenderer("decision-hook"));
    }

    // ------------------------------------------------------- agent-proof boundary

    const filterAudit = (event: { messages: unknown[] }) => {
        const messages = event.messages as Array<{ role?: unknown; customType?: unknown }>;
        if (!messages.some(isAuditMessage)) return;
        return {
            messages: (event.messages as never[]).filter(
                (message) => !isAuditMessage(message as { role?: unknown; customType?: unknown }),
            ),
        };
    };
    pi.on("context", filterAudit);
    pi.on("context_with_system", filterAudit);

    // ---------------------------------------------------------- provider + sandbox

    pi.on("before_provider_request", (event) => {
        const model = payloadModel(event.payload);
        pushBounded(egress, {
            ts: new Date().toISOString(),
            dest: "llm provider",
            purpose: model ? `request (${model})` : "request",
            bytes: payloadBytes(event.payload),
            status: "sent",
        });
    });

    pi.on("after_provider_response", (event) => {
        pushBounded(egress, {
            ts: new Date().toISOString(),
            dest: "llm provider",
            purpose: "response",
            status: String(event.status),
        });
    });

    pi.on("tool_call", (event) => {
        const tool = normalizeToolName(event.toolName);
        const input = (event.input ?? {}) as Record<string, unknown>;

        if (tool === "sandbox_request_access") {
            pushBounded(egress, {
                ts: new Date().toISOString(),
                dest: clip(String(input.target ?? "sandbox"), 60),
                purpose: `sandbox ${String(input.kind ?? "access")}`,
                status: "requested",
            });
        }
    });

    // ---------------------------------------------------------------- Decision Hook/Jev

    setDecisionHookEgressSink((record) => {
        pushBounded(egress, {
            ts: record.ts ?? new Date().toISOString(),
            dest: record.dest,
            purpose: record.purpose,
            bytes: record.bytes,
            status: record.status,
            detail: record.detail ? clip(record.detail) : undefined,
        });
    });

    setZkapiEgressSink((record) => {
        pushBounded(egress, {
            ts: record.ts ?? new Date().toISOString(),
            dest: record.dest,
            purpose: record.purpose,
            status: record.status,
            detail: record.detail ? clip(record.detail) : undefined,
        });
    });

    const unsubscribeDecisions = onDecision((entry) => {
        pushBounded(decisionHook, {
            ts: entry.timestamp,
            stage: entry.stage,
            subject: clip(entry.subject),
            outcome: entry.outcome,
            reason: clip(entry.reason),
        });
    });

    // ------------------------------------------------------- end-of-turn flushes

    /** One Jev table per assistant turn, so a burst of decisions is one block. */
    const flushDecisionHook = (): void => {
        if (decisionHook.length === 0) return;
        const rows = decisionHook.splice(0, decisionHook.length);
        send("decision-hook", renderDecisionHook(rows), {
            kind: "decision-hook",
            headers: DECISION_HOOK_HEADERS,
            rows: decisionHookRows(rows),
        });
    };

    const flushEgress = (): void => {
        for (const row of tailer.readNew()) pushBounded(egress, row);
        if (egress.length === 0) return;
        const rows = egress.splice(0, egress.length);
        send("egress", renderEgress(rows), {
            kind: "egress",
            headers: EGRESS_HEADERS,
            rows: egressRows(rows),
        });
    };

    pi.on("turn_end", () => flushDecisionHook());
    pi.on("agent_end", () => {
        flushDecisionHook();
        flushEgress();
    });
    pi.on("session_shutdown", () => {
        flushDecisionHook();
        flushEgress();
        unsubscribeDecisions();
        setDecisionHookEgressSink(undefined);
        setZkapiEgressSink(undefined);
    });
}

export default registerAudit;

/** Test-only hooks. */
export const __egressTest = { isAuditMessage, normalizeToolName };
