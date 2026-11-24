/**
 * Degraded regex-only mode used when the PII engine is unavailable.
 */

import type { ToolResultEventResult } from "@earendil-works/pi-coding-agent";

import {
  DEGRADED_TEST_RE,
  NUMBERED_TEST_RE,
  WEB3_GLOBAL_RE,
  WEB3_TEST_RE,
  type SessionContextLike,
  type UiLike,
} from "./config.ts";
import { state, scrubText } from "./state.ts";
import { errorMessage } from "./utils.ts";

export function degrade(error: unknown, ctx: { ui: UiLike }): void {
  const message = errorMessage(error);
  state.degradedReason = message;
  ctx.ui.setStatus("pii", "PII: degraded (regex only)");
  if (!state.warnedDegraded) {
    state.warnedDegraded = true;
    ctx.ui.notify(
      `PII models are unavailable (${message}). Only known values and wallet/ENS patterns are redacted; avoid sending other personal data.`,
      "warning",
    );
  }
}

export function clearDegraded(): void {
  state.degradedReason = undefined;
}

export function sessionHasPlaceholders(ctx: SessionContextLike): boolean {
  try {
    return NUMBERED_TEST_RE.test(JSON.stringify(ctx.sessionManager.getBranch()));
  } catch {
    return false;
  }
}

export function degradedInput(text: string, ctx: { ui: UiLike }) {
  if (!WEB3_TEST_RE.test(text)) return { action: "continue" as const };
  ctx.ui.setStatus("pii", "PII: degraded (regex only)");
  return {
    action: "transform" as const,
    text: text.replace(WEB3_GLOBAL_RE, "[CRYPTO_WALLET_ADDRESS]"),
  };
}

export function degradedToolResult(
  event: {
    toolName: string;
    content: Array<{ type: string; text?: string }>;
    details?: unknown;
    structuredContent?: unknown;
  },
  payload: Record<string, unknown>,
  ctx: { ui: UiLike },
): ToolResultEventResult {
  const scrub = (value: unknown): unknown => {
    if (typeof value === "string") {
      return scrubText(value).replace(WEB3_GLOBAL_RE, "[CRYPTO_WALLET_ADDRESS]");
    }
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) out[key] = scrub(item);
      return out;
    }
    return value;
  };

  ctx.ui.setStatus("pii", "PII: degraded (regex only)");
  const sanitized = scrub(payload) as {
    content?: unknown[];
    details?: unknown;
    structuredContent?: unknown;
  };
  const content = event.content.map((part, index) => {
    if (part.type !== "text") return part;
    const text = sanitized.content?.[index];
    return typeof text === "string" ? { ...part, text } : part;
  });
  const patch: {
    content: typeof event.content;
    details?: unknown;
    structuredContent?: unknown;
  } = { content };
  if (event.details !== undefined) patch.details = sanitized.details;
  if (event.structuredContent !== undefined) {
    patch.structuredContent = sanitized.structuredContent;
  }
  return patch as ToolResultEventResult;
}

export { DEGRADED_TEST_RE };
