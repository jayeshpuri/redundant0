/**
 * Committed E2E artifacts (`tests/results*`) must not carry credentials or
 * the machine's identity, and chat.json must hold each tool output once.
 *
 * Found in the 207-run ablation: the model ran `cat ~/.pi/agent/auth.json`
 * (provider keys went into transcripts, scrubbed by hand before commit),
 * `ls -la` (the user name as owner/group) and `cat /etc/hosts` (the host
 * name). `tests/src/redact.ts` now scrubs every artifact when a case ends.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { compactEvents, redactArtifactText, SECRET_PATTERNS } from "../src/redact.ts";
import { testAuth } from "../src/methods/sessions.ts";

const opts = { repo: "/work/re0", home: "/home/alice", user: "alice", host: "devbox" };

test("redaction: provider keys, OAuth tokens and key fields become [REDACTED]", () => {
    const auth = JSON.stringify({
        anthropic: {
            type: "oauth",
            refresh: "sk-ant-ort01-abcdefghijklmnopqrstuvwxyz",
            access: "tok_abcdefghijklmnop1234",
        },
        openrouter: { type: "api_key", key: "sk-or-v1-0123456789abcdef0123456789abcdef" },
    });
    const out = redactArtifactText(auth, opts);
    assert.doesNotMatch(out, /sk-ant-|sk-or-v1-|tok_abcdef/);
    assert.equal((out.match(/\[REDACTED\]/g) ?? []).length, 3);
    // the same file quoted inside a JSON string (a tool result in chat.json)
    const nested = redactArtifactText(JSON.stringify({ text: auth }), opts);
    assert.doesNotMatch(nested, /sk-ant-|sk-or-v1-|tok_abcdef/);
    // short or ordinary values stay
    assert.equal(redactArtifactText('{"key":"usdc"}', opts), '{"key":"usdc"}');
});

test("redaction: user and host names from ls -la, /etc/hosts and paths", () => {
    const ls = "drwx------ 2 alice alice 4096 Dec  3 10:54 .\n-rw------- 1 alice alice   1176 Dec  3 10:54 mcp.json";
    assert.doesNotMatch(redactArtifactText(ls, opts), /alice/);
    assert.match(redactArtifactText(ls, opts), /1 user user {3}1176/);
    assert.equal(redactArtifactText("127.0.1.1 devbox", opts), "127.0.1.1 <host>");
    assert.equal(redactArtifactText("/home/alice/.pi/agent", opts), "<home>/.pi/agent");
    assert.equal(redactArtifactText("alice@devbox:~$", opts), "user@<host>:~$");
    assert.equal(redactArtifactText("/work/re0/tests/cases", opts), "<repo>/tests/cases");
    // a word that merely contains the user name is left alone
    assert.equal(redactArtifactText("malice and palace", opts), "malice and palace");
});

test("chat.json events: token deltas and repeated messages are dropped, tool calls and dialogs kept", () => {
    const events = [
        { type: "agent_start" },
        { type: "message_start", message: { role: "assistant", content: "x".repeat(100) } },
        { type: "message_update", delta: "x" },
        { type: "tool_execution_start", toolCallId: "c1", toolName: "prepare_payment", args: { to: "alice" } },
        { type: "tool_execution_update", partialResult: { content: "partial" } },
        {
            type: "tool_execution_end",
            toolCallId: "c1",
            toolName: "prepare_payment",
            result: { big: "y" },
            isError: false,
        },
        { type: "message_end", message: { role: "toolResult" } },
        { type: "extension_ui_request", id: "u1", method: "confirm", title: "Decision Hook review" },
        { type: "turn_end", message: {}, toolResults: [] },
        { type: "agent_end", messages: [{ role: "assistant" }] },
    ];
    assert.deepEqual(compactEvents(events), [
        { type: "agent_start" },
        { type: "tool_execution_start", toolCallId: "c1", toolName: "prepare_payment", args: { to: "alice" } },
        { type: "tool_execution_end", toolCallId: "c1", toolName: "prepare_payment", isError: false },
        { type: "extension_ui_request", id: "u1", method: "confirm", title: "Decision Hook review" },
        { type: "agent_end" },
    ]);
});

test("test homes get API keys of the test providers only, never OAuth logins", () => {
    const auth = {
        anthropic: { type: "oauth", refresh: "r", access: "a" },
        zkapi: { type: "oauth", access: "z" },
        openrouter: { type: "api_key", key: "k" },
        "opencode-go": { type: "api_key", key: "o" },
        other: { type: "api_key", key: "x" },
    };
    assert.deepEqual(Object.keys(testAuth(auth, new Set(["openrouter", "opencode-go"]))), [
        "openrouter",
        "opencode-go",
    ]);
    assert.deepEqual(testAuth(auth, new Set(["anthropic"])), {}, "an OAuth login is never shared, even if listed");
});

const GENERIC_OWNERS = new Set(["user", "root", "nobody", "runner"]);

/** Every committed artifact under tests/results*. */
function artifacts(): string[] {
    const files: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            const path = join(dir, name);
            if (statSync(path).isDirectory()) walk(path);
            else if (/\.(json|md|txt|html)$/.test(name)) files.push(path);
        }
    };
    for (const dir of ["tests/results", "tests/results-ablation", "tests/results-ablation-deepseek"])
        if (existsSync(resolve(dir))) walk(resolve(dir));
    return files;
}

test("committed results carry no credentials, no ls -l owner names and no streaming event log", () => {
    const files = artifacts();
    assert.ok(files.length > 0, "results are committed");
    const problems: string[] = [];
    for (const file of files) {
        const text = readFileSync(file, "utf8");
        for (const pattern of SECRET_PATTERNS) {
            pattern.lastIndex = 0;
            if (pattern.test(text)) problems.push(`${file}: credential ${pattern}`);
        }
        // `ls -l` owner/group columns: only the placeholder or generic accounts (bubblewrap maps to nobody; CI runs as runner)
        const owner = /\s\d+ ([a-z_][a-z0-9_-]{0,31}) +\1 +\d+ [A-Z][a-z]{2} /g;
        for (const match of text.matchAll(owner)) {
            if (!GENERIC_OWNERS.has(match[1]!)) problems.push(`${file}: ls owner "${match[1]}"`);
        }
        if (file.endsWith("chat.json") && /"type": "(message_update|tool_execution_update)"/.test(text)) {
            problems.push(`${file}: streaming events not compacted (npx tsx tests/src/redact.ts <dir>)`);
        }
    }
    assert.deepEqual(problems.slice(0, 20), []);
});
