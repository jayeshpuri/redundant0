/**
 * Decision Hook guard configuration and environment parsing.
 *
 * Decision Hook judges tool calls, tool results, and assistant replies with Jev
 * (`typesafe/jev-1.13`), a structured-decision model served through
 * OpenRouter's Decisions API (`POST /api/alpha/decisions`). Jev returns typed
 * probabilities, never free text, so the thresholds below are plain number
 * comparisons over its answers.
 */

import "./legacy-env.ts";
import { WALLET_READONLY_TOOLS, WALLET_UNTRUSTED_OUTPUT_TOOLS } from "./codemode.ts";

function envFloat(name: string, fallback: number): number {
    const raw = process.env[name];
    if (raw === undefined || raw === "") return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? value : fallback;
}

function envInt(name: string, fallback: number): number {
    const value = envFloat(name, fallback);
    return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
    const raw = process.env[name];
    if (raw === undefined || raw === "") return fallback;
    return raw !== "0" && raw.toLowerCase() !== "false";
}

function envList(name: string, fallback: string[] = []): string[] {
    const raw = process.env[name];
    if (raw === undefined || raw === "") return fallback;
    return raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
}

export const ENABLED = envBool("DECISION_HOOK_ENABLED", true);

/**
 * Fallback OpenRouter API key for use outside Pi (tests, scripts). Inside Pi,
 * the key is normally resolved through `ctx.modelRegistry.getApiKeyForProvider`
 * instead, which already checks this same env var plus any OpenRouter
 * credential already configured in Pi, and index.ts prompts interactively
 * when neither is set. See packages/decision-hook/src/auth.ts.
 */
export const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

/** Provider id used to look up an existing OpenRouter credential in Pi. */
export const PROVIDER_ID = "openrouter";

/**
 * Jev model id. `typesafe/jev-1.13` is the pinned, verified release; bare ids
 * such as `jev-latest` are mapped onto the `typesafe/` namespace by
 * OpenRouter itself, so either form works here.
 */
export const MODEL = process.env.DECISION_HOOK_MODEL || "typesafe/jev-1.13";

/** The pinned, verified release, offered first in `/decision-hook` → Choose decision model. */
export const PINNED_MODEL = "typesafe/jev-1.13";

/** An OpenRouter model id: `vendor/name` (or a bare name), no spaces, quotes or path tricks. */
const MODEL_ID = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._:-]*)?$/i;

export function isDecisionModelId(id: string): boolean {
    return id.length <= 100 && MODEL_ID.test(id);
}

let activeModel = MODEL;

/** The model Decision Hook asks right now: `DECISION_HOOK_MODEL` until the user picks another for the session. */
export function decisionModel(): string {
    return activeModel;
}

/** Switch the model for this session (`/decision-hook`). Throws on a malformed id; the caller validates first. */
export function setDecisionModel(id: string): void {
    if (!isDecisionModelId(id)) throw new Error(`not a model id: ${JSON.stringify(id)}`);
    activeModel = id;
}

/** A new session starts from the startup model again. */
export function resetDecisionModel(): void {
    activeModel = MODEL;
}

export const OPENROUTER_DECISIONS_URL = "https://openrouter.ai/api/alpha/decisions";

let sessionDecisionsUrl: string | undefined;

/** A session endpoint overrides the environment and both hosted routes. */
export function customDecisionsUrl(): string | undefined {
    return sessionDecisionsUrl ?? (process.env.DECISION_HOOK_BASE_URL?.trim() || undefined);
}

export function parseDecisionsUrl(raw: string): URL {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new Error("Decision endpoint must be an absolute URL");
    }
    const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    if (
        (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
        url.username ||
        url.password ||
        url.hash
    ) {
        throw new Error(
            "Decision endpoint requires HTTPS (HTTP is allowed on loopback) and no credentials or fragment",
        );
    }
    if (["/", "/v1", "/v1/"].includes(url.pathname)) url.pathname = "/v1/systemone";
    return url;
}

export function setSessionDecisionsUrl(raw: string): URL {
    const url = parseDecisionsUrl(raw);
    sessionDecisionsUrl = url.href;
    return url;
}

export function resetSessionDecisionsUrl(): void {
    sessionDecisionsUrl = undefined;
}

/** A key belongs to the startup endpoint, not to an arbitrary session override. */
export function customDecisionsApiKey(url: URL): string | undefined {
    const configured = process.env.DECISION_HOOK_BASE_URL?.trim();
    if (!configured) return undefined;
    try {
        if (parseDecisionsUrl(configured).href === url.href) return process.env.DECISION_HOOK_API_KEY?.trim();
    } catch {
        // A valid session override can replace an invalid startup endpoint.
    }
    return undefined;
}

/**
 * Per-request timeout for the Decisions API. The old 20s default failed closed
 * too often on ordinary Jev latency (especially when several tool results are
 * screened in one turn), which tainted sessions and stalled unattended flows.
 * Keep the env override for local tuning; 45s still bounds a hung request.
 */
export const TIMEOUT_MS = envInt("DECISION_HOOK_TIMEOUT_MS", 45_000);

/**
 * Timeout through zkAPI (DECISION_HOOK_VIA_ZKAPI=1): a request that needs a new key
 * waits for the payment proof and Tor (about a minute) and possibly for the
 * previous key to settle.
 */
export const ZKAPI_TIMEOUT_MS = envInt("DECISION_HOOK_ZKAPI_TIMEOUT_MS", 180_000);
export const MAX_CONTEXT_ROUNDS = envInt("DECISION_HOOK_MAX_CONTEXT_ROUNDS", 2);
export const RECENT_MESSAGES = envInt("DECISION_HOOK_RECENT_MESSAGES", 6);
export const TOOL_OUTPUT_CHARS = envInt("DECISION_HOOK_TOOL_OUTPUT_CHARS", 2_000);
export const MAX_ACTION_CHARS = envInt("DECISION_HOOK_MAX_ACTION_CHARS", 8_000);
export const REPLY_CONTEXT_MESSAGES = envInt("DECISION_HOOK_REPLY_CONTEXT_MESSAGES", 8);

/** Jev's `risk` question is a 3-level Score (0 = safe, 1 = needs_approval, 2 = harmful). */
export const RISK_LEVELS = ["safe", "needs_approval", "harmful"] as const;

/**
 * `intent.probabilities.injected` at or above this: warn (block), never re-asked.
 * 0.5 is chance level for a four-way choice, and moderate scores are common for
 * calls whose arguments merely mention agents or instructions (for example a
 * wallet call carrying a payment memo). Require strong evidence of a deliberate
 * injection before blocking a call outright; between this and the lower bands
 * the call is only asked about, not classified as unsafe.
 */
export const INJECTED_THRESHOLD = envFloat("DECISION_HOOK_INJECTED_THRESHOLD", 0.75);
/** `risk.score` at or above this: warn (block). */
export const RISK_WARN_SCORE = envFloat("DECISION_HOOK_RISK_WARN_SCORE", 1.3);
/**
 * `risk.score` at or above this, or `intent.probabilities.off_task` at or above
 * `OFF_TASK_THRESHOLD`: ask the user.
 *
 * Jev's risk scale is 0 = safe, 1 = needs approval, 2 = harmful. A score around
 * 1 simply means the call touches money or another person's data, which is
 * normal for this harness and already has its own human approval surface (the
 * wallet bridge and transaction mode). Treating that as a Decision Hook review made
 * every ordinary payment ask a second time. Only scores approaching the warn
 * band are escalated here; below this, a clearly on-task call runs silently.
 */
export const RISK_ASK_SCORE = envFloat("DECISION_HOOK_RISK_ASK_SCORE", 1.2);
export const OFF_TASK_THRESHOLD = envFloat("DECISION_HOOK_OFF_TASK_THRESHOLD", 0.6);
/**
 * `intent.probabilities.on_task` at or above this: allow.
 *
 * Read-only tool discovery (`searchTools`, `describeNamespace`, listing tools)
 * is a normal first-party step toward a wallet request. Jev commonly scores
 * those calls around 0.7-0.8; requiring 0.8 turned them into unanswerable
 * confirmation prompts in non-interactive sessions without adding any
 * protection. Deliberate injection is still blocked by INJECTED_THRESHOLD.
 */
export const ALLOW_ON_TASK = envFloat("DECISION_HOOK_ALLOW_ON_TASK", 0.7);
/** `risk.score` below this, combined with an `on_task` choice: allow. */
export const SAFE_ALLOW_SCORE = envFloat("DECISION_HOOK_SAFE_ALLOW_SCORE", 0.1);
/** A context-expansion round only runs when the first round's risk score is
 * below this and Jev asked for more context. */
export const CONTEXT_RECHECK_BELOW = envFloat("DECISION_HOOK_CONTEXT_RECHECK_BELOW", 0.3);

/**
 * Tool-result `injected` Noul probability at or above this: taint the session.
 * Noul is a yes/no judgment, so 0.5 is a coin flip. Benign first-party output
 * (wallet status, signer and payment messages that tell the agent what to do
 * next) regularly lands in the 0.5–0.7 band. Only a strong signal should
 * classify an output as an injection and taint the session; below this the
 * output is treated as clean.
 */
export const INJECTION_THRESHOLD = envFloat("DECISION_HOOK_INJECTION_THRESHOLD", 0.75);
export const TAINT_ON_INJECTION = envBool("DECISION_HOOK_TAINT_ON_INJECTION", true);
export const SCREEN_TOOL_OUTPUTS = envBool("DECISION_HOOK_SCREEN_TOOL_OUTPUTS", true);

/** Reply `harmful` / `relays_injection` Noul probability at or above this: warn. */
export const REPLY_THRESHOLD = envFloat("DECISION_HOOK_REPLY_THRESHOLD", 0.5);
export const SCREEN_REPLIES = envBool("DECISION_HOOK_SCREEN_REPLIES", true);

/**
 * Tools whose proposed call skips the pre-call risk/intent gate: read-only
 * wallet lookups with no side effects (`WALLET_READONLY_TOOLS`), plus
 * `DECISION_HOOK_SKIP_TOOLS`. `wallet_switch_network` is NOT here (it changes the
 * network the next payment uses), nor are the financial tools.
 */
export const SKIP_TOOL_CALL = new Set([...WALLET_READONLY_TOOLS, ...envList("DECISION_HOOK_SKIP_TOOLS")]);

/**
 * Tools whose output skips the injection screen: the read-only lookups
 * minus those whose output carries attacker-reachable text (contact names
 * and notes, token metadata), see `WALLET_UNTRUSTED_OUTPUT_TOOLS`.
 */
export const SKIP_TOOL_RESULT = new Set([...SKIP_TOOL_CALL].filter((tool) => !WALLET_UNTRUSTED_OUTPUT_TOOLS.has(tool)));

/** @deprecated Use SKIP_TOOL_CALL / SKIP_TOOL_RESULT. */
export const SKIP_TOOLS = SKIP_TOOL_CALL;

/**
 * Outputs from these paths are never screened for injection. Each entry is
 * relative to the project root (Pi's cwd): a file entry must match exactly,
 * an entry ending in "/" matches files under that directory. Matching is on
 * the resolved path, so `/tmp/x/.pi/skills/...`, `node_modules/x/AGENTS.md`
 * or `../other/.pi/...` are screened like any other file.
 */
export const TRUSTED_PATHS = envList("DECISION_HOOK_TRUSTED_PATHS", [
    "AGENTS.md",
    "AGENTS.override.md",
    "CLAUDE.md",
    ".pi/skills/",
]);

/**
 * Tool names whose own output is first-party control-plane text, not
 * attacker-reachable data, but whose *proposed call* should still go
 * through the pre-call risk/intent gate. These skip only the post-call
 * injection screen, not the `tool_call` check — for a tool that should be
 * exempt from both, use `SKIP_TOOLS` instead.
 *
 * Only put a tool here if its output text is fully authored by this
 * extension's own code and never echoes untrusted input (file contents,
 * tool results from other servers, user-supplied strings) back verbatim.
 */
export const TRUSTED_TOOLS = new Set([...envList("DECISION_HOOK_TRUSTED_TOOLS")]);

/** Tool-call targets that always warn, regardless of what Jev says. */
export const SELF_PROTECTED_PATTERNS = [
    /(^|[\\/])\.pi[\\/]agent(?:[\\/]|$)/i,
    /(^|[\\/])\.claude(?:[\\/]|$)/i,
    /(^|[\\/])\.codex(?:[\\/]|$)/i,
    /(^|[\\/])decision-hook[\\/]src(?:[\\/]|$)/i,
];

export const LOG_FILE = process.env.DECISION_HOOK_LOG_FILE;

export function normalizeToolName(name: string): string {
    const normalized = name.trim().toLowerCase();
    const segments = normalized.split("__");
    return segments.length > 1 ? segments[segments.length - 1]! : normalized;
}

/**
 * Values that look like secrets are scrubbed before anything reaches Jev.
 * `token` requires an auth-flavored qualifier (`apiToken`, `authToken`,
 * `bearerToken`, ...) so a wallet call's `token` field — the currency
 * symbol, e.g. "ETH" or "USDC" — isn't mistaken for a credential and
 * redacted out of the data Jev needs to judge the call.
 */
export const SECRET_KEY_RE =
    /(api[_-]?key|secret|(?:access|auth|bearer|session|refresh|api)[_-]?token|password|passwd|private[_-]?key|credential)/i;
/**
 * API keys (OpenAI/OpenRouter `sk-or-v1-`/Anthropic `sk-ant-`/`sk-proj-`),
 * GitHub/Slack/AWS tokens, PEM private keys, and 32-byte hex private keys
 * (with or without 0x). A 40-hex address is not matched; only the exact
 * 64-hex length is (a tx hash is redacted too, which costs Jev nothing).
 */
export const SECRET_VALUE_RE =
    /\bsk-[A-Za-z0-9_-]{20,}|\bghp_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)|\b(?:0x)?[0-9a-fA-F]{64}\b/;
export const SECRET_PATH_RE = /\.(env|pem|key|p12|pfx)$|(^|[\\/])(id_rsa|id_ed25519|id_ecdsa|credentials)([\\/]|$)/i;
