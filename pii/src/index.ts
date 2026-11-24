/**
 * pi extension: typed PII placeholders with local restoration.
 *
 * Flow:
 *   input       -> NER anonymize, session and provider see [PERSON_1] etc.
 *   tool_call   -> restore placeholders only for edit/write and allowlisted tools
 *   tool_result -> full NER on every text part before the model sees it
 *   context     -> last-resort scrub of known raw values before each LLM call
 *   markdown    -> display-only restore from the in-memory mapping
 *
 * The mapping lives in this process only. It is never written to the session
 * JSONL or to another file, so a resumed session cannot resolve old
 * placeholders and tool calls containing them are blocked.
 *
 * Environment:
 *   PI_PII_ENABLED=0               disable the extension
 *   PI_PII_FAKE=1                  rules-only engine (tests)
 *   PI_PII_MODEL_DIR=<dir>         GLiNER ONNX model directory
 *   PI_PII_SCORE_THRESHOLD=<n>     GLiNER threshold (default 0.30)
 *   PI_PII_FINANCE_THRESHOLD=<n>   finance threshold (default 0.35)
 *   PI_PII_MAX_CHARS=<n>           tool-result scan budget, 0 = unlimited
 *   PI_PII_RESTORE_TOOLS=a,b,c     extra tools allowed to receive raw values
 *   PI_PII_READY_WAIT_MS=<ms>      how long a prompt waits for model load
 *   PI_PII_START_TIMEOUT_MS=<ms>
 *   PI_PII_ANONYMIZE_TIMEOUT_MS=<ms>
 *   PI_PII_SANITIZE_TIMEOUT_MS=<ms>
 *   PI_PII_ALLOW_RULES_FALLBACK=0  fail instead of rules-only mode
 */

import type {
  ExtensionAPI,
  ToolResultEventResult,
} from "@earendil-works/pi-coding-agent";

import type {
  AnonymizeResult as PiiAnonymizeResult,
  SanitizeResult as PiiSanitizeResult,
} from "./engine/types.ts";
import {
  ANONYMIZE_TIMEOUT_MS,
  DEGRADED_TEST_RE,
  ENABLED,
  MCP_WALLET_TOOLS,
  NEVER_RESTORE_TOOLS,
  PII_GUARD,
  PLACEHOLDER_GUIDELINE,
  READY_WAIT_MS,
  SANITIZE_TIMEOUT_MS,
  SLACK_READONLY_TOOLS,
  isRestoreTool,
  normalizeToolName,
  type PiiGuardApi,
} from "./config.ts";
import {
  clearDegraded,
  degrade,
  degradedInput,
  degradedToolResult,
  sessionHasPlaceholders,
} from "./degrade.ts";
import { ensureReady, pii } from "./runtime.ts";
import { restoreCodemodeMetadata, restoreCodemodePlaceholders } from "./codemode.ts";
import {
  collectPlaceholders,
  hasPlaceholder,
  resetSessionState,
  restoreText,
  restoreValue,
  scrubText,
  state,
  updateMapping,
} from "./state.ts";
import { errorMessage, safeStringify } from "./utils.ts";

export default function (pi: ExtensionAPI) {
  if (!ENABLED) return;

  const guardApi: PiiGuardApi = {
    active: true,
    hasPlaceholder,
    restoreForInspection: restoreText,
  };
  (globalThis as unknown as Record<PropertyKey, unknown>)[PII_GUARD] = guardApi;

  // ---------------------------------------------------------------- lifecycle

  pi.on("session_start", (event, ctx) => {
    state.ui = ctx.ui;
    resetSessionState();

    if (sessionHasPlaceholders(ctx)) {
      ctx.ui.notify(
        "This session contains PII placeholders but the mapping is memory-only, so they cannot be restored. Start a new session and re-enter the values.",
        "warning",
      );
    }

    ctx.ui.setStatus("pii", "PII: loading models…");
    void ensureReady(READY_WAIT_MS, ctx)
      .then((info) => {
        if (info.ready) {
          ctx.ui.setStatus("pii", info.fake ? "PII: ready (rules only)" : "PII: ready");
          if (info.fake && info.error) {
            state.degradedReason = info.error;
            ctx.ui.notify(
              `PII model unavailable: ${info.error}. Using rules-only mode.`,
              "warning",
            );
          }
          return;
        }
        degrade(info.error ?? "model initialization failed", ctx);
      })
      .catch((error) => degrade(error, ctx));
  });

  pi.on("session_shutdown", async () => {
    if ((globalThis as unknown as Record<PropertyKey, unknown>)[PII_GUARD] === guardApi) {
      delete (globalThis as unknown as Record<PropertyKey, unknown>)[PII_GUARD];
    }
    await pii.stop();
  });

  // -------------------------------------------------------------------- input

  pi.on("input", async (event, ctx) => {
    state.ui = ctx.ui;

    if (event.source === "extension") return { action: "continue" };

    try {
      const info = await ensureReady(READY_WAIT_MS, ctx);
      if (!info.ready) throw new Error(info.error ?? "models unavailable");

      const response = await pii.request<PiiAnonymizeResult>(
        "anonymize",
        { text: event.text },
        ANONYMIZE_TIMEOUT_MS,
        ctx.signal,
      );
      updateMapping(response.mapping);
      clearDegraded();

      ctx.ui.setStatus(
        "pii",
        response.count > 0 ? `PII: ${response.count} redacted` : "PII: ready",
      );
      if (response.text === event.text) return { action: "continue" };
      return { action: "transform", text: response.text };
    } catch (error) {
      degrade(error, ctx);
      return degradedInput(event.text, ctx);
    }
  });

  // ---------------------------------------------------------------- prompting

  pi.on("before_agent_start", (event) => {
    const guidelines = event.systemPromptOptions.promptGuidelines;
    if (!Array.isArray(guidelines)) return;
    if (!guidelines.includes(PLACEHOLDER_GUIDELINE)) {
      guidelines.push(PLACEHOLDER_GUIDELINE);
    }
  });

  // ---------------------------------------------------------------- tool call

  pi.on("tool_call", async (event) => {
    const input = event.input as Record<string, unknown>;
    const serialized = safeStringify(input);
    if (!hasPlaceholder(serialized)) return;

    const tool = normalizeToolName(event.toolName);
    if (process.env.PI_PII_DEBUG_TOOL_NAMES === "1") {
      console.error(`[pi-pii] tool ${event.toolName} -> ${tool}`);
    }
    if (tool === "codemode") {
      const outcome = restoreCodemodePlaceholders(input);
      if (outcome.block) {
        return { block: true, reason: outcome.block };
      }
      if (outcome.code !== undefined) input.code = outcome.code;
      return;
    }
    if (NEVER_RESTORE_TOOLS.has(tool)) {
      return {
        block: true,
        reason:
          `PII placeholders are not released to ${event.toolName}. ` +
          "Use edit/write for file changes, or an approved payment tool.",
      };
    }
    if (!isRestoreTool(tool)) {
      return {
        block: true,
        reason:
          `Tool ${event.toolName} is not on the PII restore allowlist. ` +
          "Set PI_PII_RESTORE_TOOLS to add it.",
      };
    }

    const walletKeys = collectPlaceholders(serialized)
      .map((item) => item.key)
      .filter((key) => /^\[CRYPTO_WALLET_ADDRESS(?:_\d+)?\]$/.test(key));
    const isFileTool = tool === "edit" || tool === "write";

    const restored = restoreValue(input) as Record<string, unknown>;
    const restoredText = safeStringify(restored);
    if (DEGRADED_TEST_RE.test(restoredText)) {
      return {
        block: true,
        reason:
          "This placeholder was created in degraded regex-only mode and has no mapping. " +
          "Start a new session after the PII models finish loading.",
      };
    }
    if (hasPlaceholder(restoredText)) {
      const unresolved = [
        ...new Set(collectPlaceholders(restoredText).map((item) => item.placeholder)),
      ];
      return {
        block: true,
        reason:
          `Missing PII mapping for ${unresolved.join(", ")}. ` +
          "The mapping is memory-only; start a new session and re-enter the value.",
      };
    }

    if (
      !isFileTool &&
      walletKeys.length > 0 &&
      !MCP_WALLET_TOOLS.has(tool) &&
      !SLACK_READONLY_TOOLS.has(tool)
    ) {
      return {
        block: true,
        reason:
          `PII placeholders are not released to ${event.toolName}. ` +
          "Payments may only run through the wallet MCP tools " +
          "(prepare_payment or prepare_transfer). Read-only Slack tools " +
          "may receive placeholders; Slack write tools may not.",
      };
    }

    for (const key of Object.keys(input)) delete input[key];
    Object.assign(input, restored);
  });

  // --------------------------------------------------------------- tool result

  pi.on("tool_result", async (event, ctx) => {
    state.ui = ctx.ui;
    const textParts = event.content.map((part) =>
      part.type === "text" ? part.text : null,
    );
    if (textParts.every((part) => part === null)) return;

    const payload: Record<string, unknown> = { content: textParts };
    if (event.details !== undefined) payload.details = event.details;
    if (event.structuredContent !== undefined) {
      payload.structuredContent = event.structuredContent;
    }

    if (!pii.ready) {
      return degradedToolResult(event, payload, ctx);
    }

    ctx.ui.setStatus("pii-scan", `PII: scanning ${event.toolName} result…`);
    try {
      const response = await pii.request<PiiSanitizeResult>(
        "sanitize",
        { value: payload },
        SANITIZE_TIMEOUT_MS,
        ctx.signal,
      );
      updateMapping(response.mapping);

      const sanitized = response.value as {
        content?: unknown[];
        details?: unknown;
        structuredContent?: unknown;
      };
      const isCodemode = normalizeToolName(event.toolName) === "codemode";
      // Earlier results may have introduced the mapping for tool names, so
      // restore from the accumulated session mapping, not just this response.
      const codemodeMapping = isCodemode
        ? Object.fromEntries(state.mapping)
        : undefined;
      const content = event.content.map((part, index) => {
        if (part.type !== "text") return part;
        const text = sanitized.content?.[index];
        if (typeof text !== "string") return part;
        const restored =
          codemodeMapping !== undefined
            ? restoreCodemodeMetadata(text, codemodeMapping)
            : text;
        return { ...part, text: restored };
      });

      if (response.count > 0) {
        ctx.ui.setStatus("pii", `PII: ${response.count} redacted in tool result`);
      }
      if (response.truncated) {
        ctx.ui.setStatus(
          "pii-scan",
          `PII: result truncated (${response.omittedChars} chars dropped)`,
        );
      }

      const patch: ToolResultEventResult = {
        content: content as ToolResultEventResult["content"],
      };
      if (event.details !== undefined) patch.details = sanitized.details;
      if (event.structuredContent !== undefined) {
        patch.structuredContent =
          sanitized.structuredContent as ToolResultEventResult["structuredContent"];
      }
      return patch;
    } catch (error) {
      const message = errorMessage(error);
      ctx.ui.setStatus("pii", "PII: tool result withheld");
      return {
        content: [
          {
            type: "text" as const,
            text: `[PII scan failed: ${event.toolName} result withheld (${message})]`,
          },
        ],
        details: null,
        isError: true,
      };
    } finally {
      ctx.ui.setStatus("pii-scan", undefined);
    }
  });

  // -------------------------------------------------------------- outbound scrub

  pi.on("context", (event) => {
    if (state.mapping.size === 0) return;
    let changed = false;
    const scrub = (value: unknown): unknown => {
      if (typeof value === "string") {
        const next = scrubText(value);
        if (next !== value) changed = true;
        return next;
      }
      if (Array.isArray(value)) return value.map(scrub);
      if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) out[key] = scrub(item);
        return out;
      }
      return value;
    };
    const messages = event.messages.map((message) => scrub(message));
    if (!changed) return;
    return { messages: messages as typeof event.messages };
  });

  // ----------------------------------------------------------- display restore

  pi.registerMarkdownTransformer((markdown) => restoreText(markdown), {
    messageTypes: ["user", "assistant", "assistant-thinking", "custom", "summary"],
  });

  // ------------------------------------------------------------------ commands

  pi.registerCommand("pii-status", {
    description: "Show PII engine status, mapping size, and scan mode",
    handler: async (_args, ctx) => {
      const status = pii.status;
      const lines = [
        `engine: ${pii.running ? (pii.ready ? "ready" : "loading") : "stopped"}`,
        `mapping: ${state.mapping.size} placeholder(s)`,
        `mode: ${pii.ready ? (status?.fake ? "rules only" : "GLiNER + rules") : "degraded (regex only)"}`,
      ];
      if (state.degradedReason) lines.push(`reason: ${state.degradedReason}`);
      if (state.lastStderr && state.degradedReason) lines.push(`stderr: ${state.lastStderr}`);
      const level = pii.ready && !state.degradedReason ? "info" : "warning";
      ctx.ui.notify(lines.join(" | "), level);
    },
  });

  pi.registerCommand("pii-clear", {
    description: "Clear the in-memory PII mapping for this session",
    handler: async (_args, ctx) => {
      if (pii.ready) {
        try {
          await pii.request("reset", {}, 5_000);
        } catch {
          // Local state still clears.
        }
      }
      state.mapping = new Map();
      state.rawToPlaceholder = new Map();
      state.textScrub = undefined;
      state.numericScrub = undefined;
        ctx.ui.notify("PII mapping cleared for this session", "info");
      ctx.ui.setStatus("pii", pii.ready ? "PII: ready" : "PII: degraded (regex only)");
    },
  });
}

/** Pure helpers exposed for a fast model-free test harness. */
export const __piiTest = {
  updateMapping,
  restoreText,
  scrubText,
  hasPlaceholder,
  resetSessionState,
};
