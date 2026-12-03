/**
 * Artifact hygiene for E2E results (`tests/results*`).
 *
 * Every file a case leaves behind (result.json, chat.json, summary.md,
 * screen.txt and Pi's own session.html export) passes through
 * `redactArtifactText` before the run ends:
 *
 * - host paths: the repo checkout → `<repo>`, $HOME → `<home>`, the
 *   isolated test home → `<test-home>`;
 * - machine identity: this machine's user name (in `/home/<user>`,
 *   `<user>@`, and `ls -l` owner/group columns) → `user`, and its host name
 *   → `<host>`. A model that runs `ls -la` or `cat /etc/hosts` must not
 *   put either into a committed transcript;
 * - credentials: provider keys and OAuth tokens (OpenRouter, Anthropic,
 *   OpenAI-style, GitHub, Google) and any long value under a `key`, `access`,
 *   `refresh`, `token` or `apiKey` field → `[REDACTED]`.
 *
 * chat.json also drops the streaming event log. Pi emits every token delta
 * (`message_update`), every partial tool output (`tool_execution_update`) and
 * repeats each finished message in `message_start`/`message_end`/`turn_end`/
 * `agent_end`, so one tool output used to be saved six or seven times. The
 * session `entries` already hold the canonical transcript once; the compact
 * event log keeps only what the entries do not: which tools started and ended
 * (with arguments and error flag) and every UI dialog the extensions opened.
 *
 *   npx tsx tests/src/redact.ts tests/results tests/results-ablation
 *
 * rewrites saved artifacts in place with the same rules.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, userInfo } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function currentUser(): string {
    try {
        return userInfo().username;
    } catch {
        return process.env.USER ?? "";
    }
}

/** Credential shapes that must never appear in a committed artifact. */
export const SECRET_PATTERNS: RegExp[] = [
    /sk-or-v1-[A-Za-z0-9]{20,}/g,
    /sk-ant-[A-Za-z0-9_-]{20,}/g,
    /sk-(?:proj-)?[A-Za-z0-9_-]{32,}/g,
    /gh[pousr]_[A-Za-z0-9]{30,}/g,
    /AIza[0-9A-Za-z_-]{30,}/g,
];
/** `"key": "…"`-style fields (also JSON-escaped inside strings) with a long value. */
const SECRET_FIELD =
    /(\\?"(?:key|apiKey|api_key|access|refresh|token|access_token|refresh_token)\\?"\s*:\s*\\?")(?!\[REDACTED\])([^"\\]{16,})(\\?")/g;

export interface RedactOptions {
    repo?: string;
    home?: string;
    user?: string;
    host?: string;
}

export function redactArtifactText(text: string, options: RedactOptions = {}): string {
    const repo = options.repo ?? process.cwd();
    const home = options.home ?? process.env.HOME ?? "";
    const user = options.user ?? currentUser();
    const host = options.host ?? hostname();
    let out = text;
    if (repo) out = out.split(repo).join("<repo>");
    if (home && home !== "/") out = out.split(home).join("<home>");
    out = out.replace(new RegExp(`${escapeRegExp(resolve(tmpdir(), "re0-tests-"))}[^/\\\\\\s"]+`, "g"), "<test-home>");
    for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "[REDACTED]");
    out = out.replace(SECRET_FIELD, "$1[REDACTED]$3");
    if (user && user !== "root" && user !== "user") {
        const u = escapeRegExp(user);
        out = out
            .replace(new RegExp(`/home/${u}\\b`, "g"), "/home/user")
            .replace(new RegExp(`/Users/${u}\\b`, "g"), "/Users/user")
            .replace(new RegExp(`\\b${u}@`, "g"), "user@")
            // `ls -l`: "-rw------- 1 jd jd 1176 Dec  3 …" (owner and group columns)
            .replace(new RegExp(`(\\s\\d+ )${u}( +)${u}(?= +\\d)`, "g"), "$1user$2user")
            .replace(new RegExp(`(\\s\\d+ )${u}(?= +\\S+ +\\d)`, "g"), "$1user");
    }
    if (host && host.length >= 3 && host !== "localhost") {
        out = out.replace(new RegExp(`\\b${escapeRegExp(host)}\\b`, "g"), "<host>");
    }
    return out;
}

/** Event types whose content is already in the session entries (or is a token-level duplicate of it). */
const DROPPED_EVENTS = new Set([
    "message_update",
    "message_start",
    "message_end",
    "tool_execution_update",
    "turn_start",
    "turn_end",
]);

/** The compact event log for chat.json: tool starts/ends and UI dialogs, nothing the entries already hold. */
export function compactEvents(events: unknown[]): unknown[] {
    const kept: unknown[] = [];
    for (const raw of events) {
        if (!raw || typeof raw !== "object") continue;
        const event = raw as Record<string, unknown>;
        const type = String(event.type ?? "");
        if (DROPPED_EVENTS.has(type)) continue;
        if (type === "tool_execution_start") {
            kept.push({ type, toolCallId: event.toolCallId, toolName: event.toolName, args: event.args });
        } else if (type === "tool_execution_end") {
            kept.push({ type, toolCallId: event.toolCallId, toolName: event.toolName, isError: event.isError });
        } else if (type === "agent_end") {
            kept.push({ type });
        } else {
            kept.push(event);
        }
    }
    return kept;
}

/** Compact the event logs of a parsed chat.json in place. Idempotent. */
export function compactChat(chat: { rpc?: Array<{ events?: unknown[] }> }): void {
    for (const session of chat.rpc ?? []) {
        if (Array.isArray(session.events)) session.events = compactEvents(session.events);
    }
}

const TEXT_ARTIFACTS = new Set([".json", ".md", ".txt", ".html", ".jsonl"]);

/** Redact (and for chat.json, compact) one artifact file in place. Returns true when it changed. */
export function redactArtifactFile(file: string, options: RedactOptions = {}): boolean {
    if (!TEXT_ARTIFACTS.has(extname(file))) return false;
    const before = readFileSync(file, "utf8");
    let text = before;
    if (file.endsWith("chat.json")) {
        try {
            const chat = JSON.parse(text) as { rpc?: Array<{ events?: unknown[] }> };
            compactChat(chat);
            text = `${JSON.stringify(chat, null, 2)}\n`;
        } catch {
            /* not JSON: redact as text */
        }
    }
    text = redactArtifactText(text, options);
    if (text === before) return false;
    writeFileSync(file, text, { mode: 0o600 });
    return true;
}

/** Redact every artifact under `dir` (recursively). Returns the number of files changed. */
export function redactArtifactDir(dir: string, options: RedactOptions = {}): number {
    let changed = 0;
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        const stat = statSync(path);
        if (stat.isDirectory()) changed += redactArtifactDir(path, options);
        else if (stat.isFile() && redactArtifactFile(path, options)) changed += 1;
    }
    return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const dirs = process.argv.slice(2);
    if (!dirs.length) {
        console.error("usage: tsx tests/src/redact.ts <results dir>...");
        process.exit(2);
    }
    for (const dir of dirs) console.log(`${dir}: ${redactArtifactDir(resolve(dir))} files rewritten`);
}
