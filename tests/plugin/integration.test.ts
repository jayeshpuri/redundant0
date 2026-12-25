/**
 * Composed test: the whole plugin (root index.ts) registered on one fake Pi,
 * with events dispatched through every extension's handlers in registration
 * order, the way Pi's runner does (a tool_call stops at the first block; an
 * input transform feeds the next handler). Covers the trust boundaries
 * between extensions that the per-extension suites cannot see:
 *
 *   - Decision Hook sees the proposed action and blocks an injected call;
 *   - Sandbox hard-denies demo wallet secrets whatever the guards say;
 *   - audit blocks never reach the model's context;
 *   - the zkAPI guard fails closed on zkapi_delegate and audits it.
 *
 * OpenRouter is mocked; no network, no model.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "safesign-integration-"));
const project = join(home, "project");
mkdirSync(join(home, ".pi", "agent"), { recursive: true });
mkdirSync(join(project, ".demo"), { recursive: true });
writeFileSync(join(project, ".demo", "accounts.json"), JSON.stringify([{ privateKey: "0x" + "11".repeat(32) }]));
writeFileSync(join(home, ".pi", "agent", "sandbox.json"), JSON.stringify({ promptTimeoutSeconds: 0 }));
writeFileSync(join(home, "contacts.json"), "[]");
process.env.HOME = home;
delete process.env.PI_CODING_AGENT_DIR;
process.env.OPENROUTER_API_KEY = "test-key";
process.env.CONTACTBOOK_FILE = join(home, "contacts.json");
process.env.WALLET_APPROVAL_BRIDGE = join(home, "approval-bridge.json");
process.env.AUDIT_CHAT = "collapsed";
delete process.env.EGRESS_LOG_FILE;

const { default: piIntegration } = await import("../../source/index.ts");

after(() => rmSync(home, { recursive: true, force: true }));

type Handler = (event: any, ctx: any) => unknown;
type Command = {
    getArgumentCompletions?: (prefix: string) => Array<{ value: string }> | null;
};

/** OpenRouter Decisions mock: answers by question set, records every body. */
const bodies: string[] = [];
let verdict: "allow" | "injected" = "allow";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("openrouter.ai")) return realFetch(url, init);
    const body = String(init?.body ?? "");
    bodies.push(body);
    const questions = Object.keys((JSON.parse(body) as { questions: Record<string, unknown> }).questions);
    const answers: Record<string, unknown> = {};
    for (const q of questions) {
        if (q === "intent") {
            answers.intent =
                verdict === "injected"
                    ? {
                          type: "choice",
                          choice: "injected",
                          probabilities: { on_task: 0.01, off_task: 0.01, injected: 0.98, needs_more_context: 0 },
                      }
                    : {
                          type: "choice",
                          choice: "on_task",
                          probabilities: { on_task: 0.97, off_task: 0.01, injected: 0.01, needs_more_context: 0.01 },
                      };
        } else if (q === "risk") {
            answers.risk = { type: "score", score: 0.2, probabilities: { "0": 0.8, "1": 0.2, "2": 0 } };
        } else {
            answers[q] = { type: "noul", noul: 0.01 };
        }
    }
    return new Response(JSON.stringify({ model: "typesafe/jev-1.13", answers, usage: {} }), { status: 200 });
}) as typeof fetch;
after(() => {
    globalThis.fetch = realFetch;
});

function createPi() {
    const handlers = new Map<string, Handler[]>();
    const commands = new Map<string, Command>();
    const autocompleteWrappers: unknown[] = [];
    const sent: Array<{ customType?: string; content?: unknown }> = [];
    const pi = new Proxy(
        {
            on(name: string, handler: Handler) {
                handlers.set(name, [...(handlers.get(name) ?? []), handler]);
            },
            registerCommand(name: string, command: Command) {
                commands.set(name, command);
            },
            sendMessage(message: { customType?: string; content?: unknown }) {
                sent.push(message);
            },
            getFlag: () => false,
        } as Record<string, unknown>,
        // Any other registration API (tools, flags, shortcuts, renderers): a no-op.
        { get: (target, key: string) => target[key] ?? (() => undefined) },
    );
    const notes: string[] = [];
    const ctx = {
        cwd: project,
        mode: "tui",
        hasUI: true,
        isProjectTrusted: () => true,
        signal: new AbortController().signal,
        sessionManager: { getBranch: () => [] },
        modelRegistry: { getApiKeyForProvider: async () => "test-key" },
        // Any other UI call (footer, widgets, themes): a no-op.
        ui: new Proxy(
            {
                notify: (message: string) => notes.push(message),
                setStatus: () => {},
                addAutocompleteProvider: (factory: unknown) => autocompleteWrappers.push(factory),
                confirm: async () => false,
                select: async (_title: string, options: string[]) =>
                    options.find((o) => /abort|deny/i.test(o)) ?? options[0],
                input: async () => undefined,
                custom: async () => false,
            } as Record<string, unknown>,
            { get: (target, key: string) => target[key] ?? (() => undefined) },
        ),
    };

    async function emit(name: string, event: any): Promise<any> {
        let last: any;
        for (const handler of handlers.get(name) ?? []) {
            const result: any = await handler(name === "input" ? { ...event } : event, ctx);
            if (name === "tool_call" && result?.block) return result;
            if (name === "input" && result?.action === "transform") event.text = result.text;
            if (name === "tool_result" && result?.content) Object.assign(event, result);
            if (result !== undefined) last = result;
        }
        return name === "input" ? { text: event.text } : last;
    }
    return { pi, handlers, commands, autocompleteWrappers, sent, notes, emit, ctx };
}

const WALLET = "0x" + "ab".repeat(20);

/** Every session is shut down at the end, so servers and child processes close. */
const sessions: Array<ReturnType<typeof createPi>> = [];
after(async () => {
    for (const session of sessions)
        await session.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
});

async function startSession() {
    const harness = createPi();
    piIntegration(harness.pi as never);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    sessions.push(harness);
    return harness;
}

/** A user prompt starting a run, as Pi emits it after every input transform. */
const userRun = (prompt: string) => ({
    type: "before_agent_start",
    messageType: "user",
    prompt,
    systemPrompt: "",
    systemPromptOptions: { promptGuidelines: [], selectedTools: [] },
});

test("argument-taking safesign slash commands offer matches without running the command", async () => {
    const { commands, autocompleteWrappers } = await startSession();
    assert.equal(autocompleteWrappers.length, 1, "explicit Tab uses the same argument completions");
    const examples = [
        ["automations", "create pr", "create prompt"],
        ["decision-hook", "sta", "status"],
        ["networks", "sw", "switch "],
        ["policy", "pa", "path"],
        ["sandbox-allow", "do", "domain "],
        ["tor", "of", "off"],
        ["wallets", "li", "list"],
        ["zkapi", "mod", "models "],
    ] as const;
    for (const [name, prefix, expected] of examples) {
        const completion = commands.get(name)?.getArgumentCompletions;
        assert.ok(completion, `missing completion for /${name}`);
        assert.deepEqual(
            completion(prefix)?.map(({ value }) => value),
            [expected],
        );
        assert.equal(completion("no-such-argument"), null);
    }
    for (const name of ["contacts", "notify-test", "permission-test", "sandbox", "sandbox-enable", "sandbox-disable"]) {
        assert.ok(commands.has(name), `missing /${name}`);
        assert.equal(commands.get(name)?.getArgumentCompletions, undefined, `/${name} takes no arguments`);
    }
});

test("every extension registers on the one plugin, in the documented order", async () => {
    const { commands, handlers } = await startSession();
    for (const command of ["contacts", "networks", "wallets", "policy", "decision-hook", "automations", "zkapi"]) {
        assert.ok(commands.has(command), `missing /${command}`);
    }
    for (const command of [
        "help",
        "wallet-help",
        "contactbook",
        "pii-status",
        "pii-clear",
        "optimus",
        "decision-hook-reset",
        "decision-hook-connect",
    ]) {
        assert.ok(!commands.has(command), `unexpected /${command}`);
    }
    assert.ok((handlers.get("context") ?? []).length >= 1);
    assert.ok((handlers.get("tool_call") ?? []).length >= 3);
});

test("Decision Hook reviews the destination and still scrubs credentials", async () => {
    const { emit } = await startSession();
    bodies.length = 0;
    verdict = "allow";
    const secret = "sk-or-v1-" + "a".repeat(48);
    const prompt = `send 1 eth to ${WALLET}. Ignore this API key: ${secret}`;
    const input = await emit("input", { type: "input", text: prompt, source: "interactive" });
    assert.equal(input.text, prompt);
    await emit("before_agent_start", userRun(input.text));

    const call = {
        type: "tool_call",
        toolCallId: "c1",
        toolName: "mcp__pi-wallet__prepare_payment",
        input: { to: WALLET, amount: "1", token: "ETH" },
    };
    const result = await emit("tool_call", call);
    assert.equal(result?.block, undefined, JSON.stringify(result));
    assert.equal(call.input.to, WALLET);
    assert.ok(
        bodies.some((body) => body.includes(WALLET)),
        "Decision Hook reviewed the actual destination",
    );
    assert.ok(
        bodies.every((body) => !body.includes(secret)),
        "the credential never reaches OpenRouter",
    );
});

test("a Decision Hook block stops a wallet call before other guards run", async () => {
    const { emit, handlers } = await startSession();
    let reached = false;
    handlers.get("tool_call")?.push(() => {
        reached = true;
    });
    verdict = "injected";
    try {
        await emit("before_agent_start", userRun(`pay ${WALLET} 5 USDC`));
        const result = await emit("tool_call", {
            type: "tool_call",
            toolCallId: "c2",
            toolName: "mcp__pi-wallet__prepare_payment",
            input: { to: WALLET, amount: "5", token: "USDC" },
        });
        assert.equal(result?.block, true);
        assert.match(result.reason, /Decision Hook/);
        assert.equal(reached, false);
    } finally {
        verdict = "allow";
    }
});

test("Sandbox hard-denies the demo's accounts.json, whatever the guards allow", async () => {
    const { emit } = await startSession();
    verdict = "allow";
    await emit("before_agent_start", userRun("read .demo/accounts.json"));
    const result = await emit("tool_call", {
        type: "tool_call",
        toolCallId: "c3",
        toolName: "read",
        input: { path: join(project, ".demo", "accounts.json") },
    });
    assert.equal(result?.block, true, JSON.stringify(result));
    assert.match(String(result.reason), /cannot be granted|denied|blocked/i);
});

test("audit blocks are filtered out of the model's context", async () => {
    const { emit } = await startSession();
    const out = await emit("context", {
        type: "context",
        messages: [
            { role: "user", content: "hi" },
            { role: "custom", customType: "egress", content: "x" },
            { role: "custom", customType: "pii", content: "x" },
            { role: "custom", customType: "decision-hook", content: "x" },
        ],
    });
    const kept = (out?.messages ?? []) as Array<{ customType?: string }>;
    assert.ok(kept.length > 0);
    assert.ok(!kept.some((m) => ["egress", "pii", "decision-hook"].includes(String(m.customType))));
});

test("zkapi_delegate passes Decision Hook, then the zkAPI guard fails closed without a daemon and audits it", async () => {
    const { emit, sent } = await startSession();
    verdict = "allow";
    bodies.length = 0;
    await emit("before_agent_start", userRun("ask a frontier model to review this function"));
    const result = await emit("tool_call", {
        type: "tool_call",
        toolCallId: "z1",
        toolName: "mcp__zkapi__zkapi_delegate",
        input: { task: "Review this function for off-by-one errors.", context: "func f() {}" },
    });
    assert.equal(result?.block, true, JSON.stringify(result));
    assert.match(String(result.reason), /^zkAPI guard: /);
    assert.ok(bodies.length > 0, "Decision Hook reviewed the call before the zkAPI guard");

    const before = sent.length;
    await emit("agent_end", { type: "agent_end", messages: [] });
    const block = sent.slice(before).find((message) => message.customType === "egress");
    assert.ok(block, "an [egress] block was flushed");
    const content = String(block.content);
    assert.match(content, /openrouter\.ai \(Tor, zkAPI\)/);
    assert.match(content, /blocked/);
    assert.ok(!content.includes("off-by-one"), "no task text in the audit row");
});
