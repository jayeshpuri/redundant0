import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "sandbox-blocked-runtime-"));
const emptyPath = mkdtempSync(join(tmpdir(), "sandbox-empty-path-"));
const project = join(home, "project");
process.env.HOME = home;
delete process.env.PI_CODING_AGENT_DIR;
mkdirSync(join(home, ".pi", "agent"), { recursive: true });
mkdirSync(project, { recursive: true });
writeFileSync(join(home, ".pi", "agent", "sandbox.json"), JSON.stringify({ promptTimeoutSeconds: 0 }), "utf8");

// Hide bubblewrap/socat so the runtime probe fails.
process.env.PATH = emptyPath;

after(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(emptyPath, { recursive: true, force: true });
});

test("a blocked bash call re-offers the dependency prompt once", async (t) => {
    if (process.platform !== "linux") {
        t.skip("PATH removal only makes Linux bubblewrap/socat unavailable");
        return;
    }
    const mod = await import("../src/extension.ts");

    const handlers = new Map<string, (event: unknown, ctx: unknown) => Promise<unknown>>();
    const commands = new Map<string, { handler: (...args: unknown[]) => Promise<unknown> }>();
    const prompts: Array<{ title: string; options: string[] }> = [];
    let nextChoice = "Show the command";

    const pi = {
        registerFlag() {},
        getFlag() {
            return false;
        },
        registerTool() {},
        registerCommand(name: string, definition: { handler: (...args: unknown[]) => Promise<unknown> }) {
            commands.set(name, definition);
        },
        registerShortcut() {},
        on(event: string, handler: (event: unknown, ctx: unknown) => Promise<unknown>) {
            handlers.set(event, handler);
        },
    };

    const ctx = {
        cwd: project,
        hasUI: true,
        isProjectTrusted: () => true,
        signal: new AbortController().signal,
        ui: {
            notify: () => {},
            select: async (title: string, options: string[]) => {
                prompts.push({ title, options });
                return options.find((option) => option.startsWith(nextChoice)) ?? options[0];
            },
            confirm: async () => false,
            setStatus: () => {},
        },
    };

    mod.default(pi as never);

    const sessionStart = handlers.get("session_start")!;
    const toolCall = handlers.get("tool_call")!;
    const shutdown = handlers.get("session_shutdown")!;
    const bashEvent = {
        type: "tool_call",
        toolCallId: "1",
        toolName: "bash",
        input: { command: "echo hello" },
    };

    await sessionStart({}, ctx);
    assert.equal(prompts.length, 1, "session start offers the dependency prompt");

    const blocked = (await toolCall(bashEvent, ctx)) as { block?: boolean; reason?: string };
    assert.equal(blocked.block, true, "the command stays blocked while fail-closed");
    assert.match(blocked.reason ?? "", /unavailable/i);
    assert.equal(prompts.length, 2, "the blocked bash call asks again once");

    const blockedAgain = (await toolCall(bashEvent, ctx)) as { block?: boolean };
    assert.equal(blockedAgain.block, true);
    assert.equal(prompts.length, 2, "the prompt is not repeated for every command");

    // Re-enabling resets the prompt state; choosing "disable" runs unsandboxed.
    nextChoice = "Disable the sandbox";
    await commands.get("sandbox-enable")!.handler("", ctx);
    const unsandboxed = await toolCall(bashEvent, ctx);
    assert.equal(unsandboxed, undefined, "the user explicitly disabled the sandbox");

    await shutdown({}, ctx);
});
