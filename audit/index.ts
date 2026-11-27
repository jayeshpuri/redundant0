/**
 * Egress / PII / Jev audit blocks in the session chat, never in the LLM context.
 *
 * Every block is a `custom_message` with `display: true` (visible in the TUI and
 * in `/export`) and `triggerTurn: false` (the agent never reacts to it). Custom
 * messages *are* included in the transcript by default, so the `context` and
 * `context_with_system` handlers strip these three types before every provider
 * call. That filter is the boundary; without it the rows reach the model.
 *
 * Timing:
 * - `[egress]` buffers every source (Pi provider, wallet MCP JSONL, sandbox,
 *   Jev fetch) and flushes one combined block at the end of the prompt
 *   (`agent_end`), so the table is complete when the turn finishes.
 * - `[pii]` is emitted immediately when the event happens.
 * - `[optimus]` is grouped per assistant turn (`turn_end`), so a burst of Jev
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
 * - The Optimus guard: Jev decisions via `onDecision`, and its outbound fetch
 *   via the sink in `optimus/src/client.ts`.
 * - The wallet MCP process, which appends redacted JSONL that `tail.ts` reads.
 * - The user prompt, previewed through deterministic rules redaction.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { setOptimusEgressSink } from "../optimus/src/client.ts";
import { onDecision } from "../optimus/src/state.ts";
import { clip, maskedPreview, redactionPreview } from "./redact.ts";
import {
  EGRESS_HEADERS,
  OPTIMUS_HEADERS,
  PII_HEADERS,
  egressRows,
  optimusRows,
  piiRows,
  renderEgress,
  renderOptimus,
  renderPii,
} from "./format.ts";
import { createAuditRenderer, createHiddenRenderer, type AuditDetails } from "./renderer.ts";
import { createEgressTailer } from "./tail.ts";
import type { EgressEvent, OptimusDecisionRow, PiiPair } from "./types.ts";

const AUDIT_TYPES = new Set(["egress", "pii", "optimus"]);
const MAX_BUFFER = 500;

type ChatMode = "hidden" | "collapsed" | "full";

/** `hidden` (default) keeps the transcript clean; `/export` keeps every row. */
function chatMode(): ChatMode {
  const raw = (process.env.EGRESS_CHAT ?? "hidden").trim().toLowerCase();
  return raw === "collapsed" || raw === "full" ? raw : "hidden";
}

/** Wallet tools whose recipient/amount become public on-chain. */
const WALLET_PUBLIC_TOOLS = new Set([
  "prepare_payment",
  "prepare_transfer",
  "shield",
  "private_transfer",
  "unshield",
]);

function isAuditMessage(message: { role?: unknown; customType?: unknown }): boolean {
  return (
    message.role === "custom" &&
    typeof message.customType === "string" &&
    AUDIT_TYPES.has(message.customType)
  );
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

function pushBounded<T>(buffer: T[], row: T): void {
  buffer.push(row);
  if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
}

export function registerAudit(pi: ExtensionAPI): void {
  const egress: EgressEvent[] = [];
  const optimus: OptimusDecisionRow[] = [];
  const tailer = createEgressTailer(process.env.EGRESS_LOG_FILE);
  const mode = chatMode();
  let lastPrompt = "";

  // -------------------------------------------------------------- chat blocks

  const send = (
    customType: "egress" | "pii" | "optimus",
    content: string,
    details: AuditDetails,
  ): void => {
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
    pi.registerMessageRenderer<AuditDetails>("pii", createHiddenRenderer());
    pi.registerMessageRenderer<AuditDetails>("optimus", createHiddenRenderer());
  } else if (mode === "collapsed") {
    pi.registerMessageRenderer<AuditDetails>("egress", createAuditRenderer("egress"));
    pi.registerMessageRenderer<AuditDetails>("pii", createAuditRenderer("pii"));
    pi.registerMessageRenderer<AuditDetails>("optimus", createAuditRenderer("optimus"));
  }

  /** PII rows are emitted as they happen, one block per event. */
  const emitPii = (row: PiiPair): void => {
    const rows = piiRows([row]);
    send("pii", renderPii([row]), { kind: "pii", headers: PII_HEADERS, rows });
  };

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

  // --------------------------------------------------------------- PII preview

  pi.on("before_agent_start", (event) => {
    if (event.messageType !== "user") return;
    lastPrompt = event.prompt;
    const preview = redactionPreview(lastPrompt);
    if (preview.count === 0) return;
    emitPii({
      ts: new Date().toISOString(),
      surface: "llm prompt (preview)",
      userText: clip(maskedPreview(lastPrompt)),
      redactedText: clip(preview.text),
      categories: Object.keys(preview.categories),
      count: preview.count,
      engine: "rules-only",
    });
  });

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

  // The public-chain row is written only once a wallet call has actually run
  // (tool_result without an error). A call blocked by Optimus, Cybertron or
  // the user never executes, so it leaves no row claiming data went public.
  pi.on("tool_result", (event) => {
    const tool = normalizeToolName(event.toolName);
    if (!WALLET_PUBLIC_TOOLS.has(tool) || event.isError) return;
    const input = (event.input ?? {}) as Record<string, unknown>;

    const preview = redactionPreview(lastPrompt);
    // prepare_payment / prepare_transfer name the recipient `to`; the
    // shielded tools name it `recipient`.
    const recipient = input.to ?? input.recipient;
    const publicBits = [
      input.amount !== undefined ? String(input.amount) : "",
      input.token !== undefined ? String(input.token) : "",
      recipient !== undefined ? `→ ${maskedPreview(String(recipient))}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    emitPii({
      ts: new Date().toISOString(),
      surface: `public chain (${tool})`,
      userText: lastPrompt ? clip(maskedPreview(lastPrompt)) : "[prompt not captured]",
      redactedText: clip(
        publicBits
          ? `${preview.text} — public: ${publicBits}`
          : `${preview.text} — recipient/amount become public on-chain`,
      ),
      categories: [...Object.keys(preview.categories), "public_chain"],
      count: preview.count + 1,
      engine: "rules-only",
    });
  });

  // ---------------------------------------------------------------- Optimus/Jev

  setOptimusEgressSink((record) => {
    pushBounded(egress, {
      ts: record.ts ?? new Date().toISOString(),
      dest: record.dest,
      purpose: record.purpose,
      bytes: record.bytes,
      status: record.status,
      detail: record.detail ? clip(record.detail) : undefined,
    });
  });

  const unsubscribeDecisions = onDecision((entry) => {
    pushBounded(optimus, {
      ts: entry.timestamp,
      stage: entry.stage,
      subject: clip(entry.subject),
      outcome: entry.outcome,
      reason: clip(entry.reason),
    });
  });

  // ------------------------------------------------------- end-of-turn flushes

  /** One Jev table per assistant turn, so a burst of decisions is one block. */
  const flushOptimus = (): void => {
    if (optimus.length === 0) return;
    const rows = optimus.splice(0, optimus.length);
    send("optimus", renderOptimus(rows), {
      kind: "optimus",
      headers: OPTIMUS_HEADERS,
      rows: optimusRows(rows),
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

  pi.on("turn_end", () => flushOptimus());
  pi.on("agent_end", () => {
    flushOptimus();
    flushEgress();
  });
  pi.on("session_shutdown", () => {
    flushOptimus();
    flushEgress();
    unsubscribeDecisions();
    setOptimusEgressSink(undefined);
  });
}

export default registerAudit;

/** Test-only hooks. */
export const __egressTest = { isAuditMessage, normalizeToolName };
