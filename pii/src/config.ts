/**
 * PII guard configuration, environment parsing, and shared types.
 */

export const PII_GUARD = Symbol.for("pi.pii-guard");

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function optionalEnvInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function envList(name: string): string[] {
  return (process.env[name] ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function normalizeToolName(name: string): string {
  const normalized = name.trim().toLowerCase();
  const segments = normalized.split("__");
  return segments.length > 1 ? segments[segments.length - 1]! : normalized;
}

export const ENABLED = process.env.PI_PII_ENABLED !== "0";
export const READY_WAIT_MS = envInt("PI_PII_READY_WAIT_MS", 120_000);
export const START_TIMEOUT_MS = envInt("PI_PII_START_TIMEOUT_MS", 15 * 60_000);
export const ANONYMIZE_TIMEOUT_MS = envInt("PI_PII_ANONYMIZE_TIMEOUT_MS", 60_000);
export const SANITIZE_TIMEOUT_MS = envInt("PI_PII_SANITIZE_TIMEOUT_MS", 120_000);
export const MAX_CHARS = optionalEnvInt("PI_PII_MAX_CHARS");

export const DEFAULT_RESTORE_TOOLS = new Set([
  "send_money",
  "transfer",
  "send_payment",
  "pay",
  "send_eth",
  "send_token",
  "send_transaction",
  "wallet_send",
  "prepare_transfer",
  "prepare_payment",
  "resolve_recipient",
]);

/**
 * Tools whose own approval surface replaces the local PII payment-approval
 * bridge. The MCP wallet server opens its confirmation window itself.
 */
export const MCP_WALLET_TOOLS = new Set([
  "prepare_transfer",
  "prepare_payment",
  "resolve_recipient",
  "list_contacts",
  "draft_status",
  "transfer_status",
  "wallet_status",
  "wallet_networks",
  "wallet_switch_network",
  "wallet_token_catalog",
  "wallet_disclosure",
  "privacy_status",
  "shield",
  "private_transfer",
  "unshield",
  "private_draft_status",
]);
/**
 * Read-only Slack tools that may receive restored PII placeholders. The demo
 * server exposes list/search/read/summarize only; write and posting tools are
 * deliberately absent, so a placeholder in a write call is blocked before it
 * leaves the process.
 */
export const SLACK_READONLY_TOOLS = new Set([
  "slack_list_emails",
  "slack_search_emails",
  "slack_read_email",
  "slack_summarize_inbox",
]);

/**
 * Tool names whose arguments may receive restored placeholders inside a
 * codemode script: the wallet tools plus read-only Slack tools.
 */
export const CODEMODE_PII_TOOLS = new Set([
  ...MCP_WALLET_TOOLS,
  ...SLACK_READONLY_TOOLS,
]);

export const EXTRA_RESTORE_TOOLS = new Set(envList("PI_PII_RESTORE_TOOLS").map(normalizeToolName));
export const NEVER_RESTORE_TOOLS = new Set([
  "bash",
  "powershell",
  "codemode",
  "tool_search",
  "read",
  "grep",
  "find",
  "ls",
]);

export const PLACEHOLDER_PATTERN = "\\[\\s*([A-Za-z][A-Za-z0-9_]*?)\\s*_\\s*(\\d+)\\s*\\]";
export const NUMBERED_TEST_RE = new RegExp(PLACEHOLDER_PATTERN);
export const EXACT_PLACEHOLDER_RE = /\[\s*[A-Za-z][A-Za-z0-9_]*(?:_\d+)?\s*\]/g;
export const DEGRADED_TEST_RE =
  /\[\s*(?:CRYPTO_WALLET_ADDRESS|CRYPTO_AMOUNT|PERSON|EMAIL_ADDRESS|PHONE_NUMBER|FINANCIAL_AMOUNT|FINANCIAL_IDENTIFIER|MEDICAL_INFORMATION|RELATIONSHIP|PERSONAL_LOCATION|PERSONAL_CIRCUMSTANCE|DATE_TIME)\s*\]/;
export const WEB3_GLOBAL_RE =
  /(?<![\w.])0x[a-fA-F0-9]{40}(?![\w])|(?<![A-Za-z0-9@-])(?:[a-z0-9-]+\.)+eth(?![\w-])/gi;
export const WEB3_TEST_RE = new RegExp(WEB3_GLOBAL_RE.source, "i");

export const PLACEHOLDER_GUIDELINE =
  "Some text contains typed placeholders such as [PERSON_1] or [CRYPTO_WALLET_ADDRESS_1]. Treat each placeholder as an opaque value: pass it through unchanged inside tool arguments, never decode it, never invent a replacement, and never ask for the hidden value.";

export interface UiLike {
  setStatus(key: string, text: string | undefined): void;
  notify(message: string, type?: "info" | "warning" | "error"): void;
}

export interface SessionContextLike {
  ui: UiLike;
  signal?: AbortSignal;
  sessionManager: { getBranch(): unknown[] };
}

export interface PiiGuardApi {
  active: boolean;
  hasPlaceholder(text: string): boolean;
  restoreForInspection(text: string): string;
}

export function isRestoreTool(tool: string): boolean {
  return (
    tool === "edit" ||
    tool === "write" ||
    DEFAULT_RESTORE_TOOLS.has(tool) ||
    EXTRA_RESTORE_TOOLS.has(tool) ||
    SLACK_READONLY_TOOLS.has(tool)
  );
}
