import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { checkRuntimeDependencies } from "../src/runtime.ts";
import { canonicalizePath } from "../src/policy.ts";

const home = mkdtempSync(join(tmpdir(), "sandbox-extension-"));
process.env.HOME = home;
// Keep the harness from inheriting a caller-supplied agent dir.
delete process.env.PI_CODING_AGENT_DIR;

const agentDir = join(home, ".pi", "agent");
const project = join(home, "project");
mkdirSync(agentDir, { recursive: true });
mkdirSync(project, { recursive: true });
writeFileSync(join(project, "denied.txt"), "hidden\n", "utf8");
writeFileSync(
    join(agentDir, "sandbox.json"),
    JSON.stringify({
        // 0 disables the prompt timeout; the fake UI answers immediately.
        promptTimeoutSeconds: 0,
        network: { allowBashNetwork: false },
        filesystem: { denyRead: ["denied.txt"], denyWrite: ["blocked-write"] },
    }),
    "utf8",
);

after(() => rmSync(home, { recursive: true, force: true }));

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

function createHarness() {
    const handlers = new Map<string, Handler>();
    const tools = new Map<string, { execute: (...args: unknown[]) => Promise<unknown> }>();
    const prompts: Array<{ title: string; options: string[] }> = [];
    const notifications: Array<{ message: string; type?: string }> = [];
    let nextChoice: "session" | "abort" = "session";

    const pi = {
        registerFlag() {},
        getFlag() {
            return false;
        },
        registerTool(definition: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) {
            tools.set(definition.name, definition);
        },
        registerCommand() {},
        registerShortcut() {},
        on(event: string, handler: Handler) {
            handlers.set(event, handler);
        },
    };

    const ctx = {
        cwd: project,
        hasUI: true,
        isProjectTrusted: () => true,
        signal: new AbortController().signal,
        ui: {
            notify: (message: string, type?: string) => notifications.push({ message, type }),
            select: async (title: string, options: string[]) => {
                prompts.push({ title, options });
                const wantsSession = nextChoice === "session";
                const match = options.find((option) =>
                    wantsSession ? /this session only/i.test(option) : /Abort/i.test(option),
                );
                return match ?? options[0];
            },
            confirm: async () => true,
            setStatus: () => {},
        },
    };

    return {
        pi,
        handlers,
        tools,
        prompts,
        notifications,
        ctx,
        setNextChoice(choice: "session" | "abort") {
            nextChoice = choice;
        },
    };
}

test("blocked operations ask for permission and honor the answer", async (t) => {
    const deps = checkRuntimeDependencies();
    if (!deps.supported || deps.errors.length > 0) {
        t.skip(`sandbox runtime unavailable: ${deps.errors.join("; ")}`);
        return;
    }

    const mod = await import("../src/extension.ts");
    const harness = createHarness();
    mod.default(harness.pi as never);

    const sessionStart = harness.handlers.get("session_start")!;
    const toolCall = harness.handlers.get("tool_call")!;
    const shutdown = harness.handlers.get("session_shutdown")!;

    await sessionStart({}, harness.ctx);

    // 1. A configured denyRead prompts instead of failing silently.
    const deniedPath = join(project, "denied.txt");
    const first = await toolCall(
        { type: "tool_call", toolCallId: "1", toolName: "read", input: { path: deniedPath } },
        harness.ctx,
    );
    assert.equal(first, undefined, "approving the session grant lets the read proceed");
    assert.equal(harness.prompts.length, 1, "the denied read prompted");
    assert.ok(
        harness.prompts[0]!.options.some((option) => /this session only/i.test(option)),
        "deny overrides are session-scoped",
    );
    assert.equal(
        harness.prompts[0]!.options.some((option) => /all projects/i.test(option)),
        false,
        "a path denied by config cannot be persisted as a global grant from the deny prompt",
    );

    // The second call reuses the session grant without prompting again.
    const second = await toolCall(
        { type: "tool_call", toolCallId: "2", toolName: "read", input: { path: deniedPath } },
        harness.ctx,
    );
    assert.equal(second, undefined);
    assert.equal(harness.prompts.length, 1, "the session grant is reused");

    // 2. A configured denyWrite prompts and the session grant overrides it in
    //    the effective runtime policy too (denyWrite normally wins over
    //    allowWrite in the runtime).
    const writePath = join(project, "blocked-write");
    const writeResult = await toolCall(
        { type: "tool_call", toolCallId: "2b", toolName: "write", input: { path: writePath, content: "x" } },
        harness.ctx,
    );
    assert.equal(writeResult, undefined, "approving the session grant lets the write proceed");
    assert.equal(harness.prompts.length, 2, "the denied write prompted");
    assert.ok(
        harness.prompts[1]!.options.some((option) => /this session only/i.test(option)),
        "deny overrides are session-scoped",
    );

    // 3. Built-in secrets stay hard-denied, with no prompt.
    const secret = join(home, ".ssh", "id_rsa");
    const blockedSecret = (await toolCall(
        { type: "tool_call", toolCallId: "3", toolName: "read", input: { path: secret } },
        harness.ctx,
    )) as { block?: boolean; reason?: string };
    assert.equal(blockedSecret.block, true);
    assert.match(blockedSecret.reason ?? "", /cannot be granted/);
    assert.equal(harness.prompts.length, 2, "hard-denied secrets never prompt");

    // 3b. The same secret is blocked when the tool uses the file_path alias.
    const blockedSecretAlias = (await toolCall(
        { type: "tool_call", toolCallId: "3b", toolName: "read", input: { file_path: secret } },
        harness.ctx,
    )) as { block?: boolean; reason?: string };
    assert.equal(blockedSecretAlias.block, true);
    assert.match(blockedSecretAlias.reason ?? "", /cannot be granted/);
    assert.equal(harness.prompts.length, 2, "file_path secrets never prompt");

    // 3b2. glob is read-gated too.
    const blockedGlob = (await toolCall(
        { type: "tool_call", toolCallId: "3b2", toolName: "glob", input: { path: secret } },
        harness.ctx,
    )) as { block?: boolean; reason?: string };
    assert.equal(blockedGlob.block, true);
    assert.match(blockedGlob.reason ?? "", /cannot be granted/);
    assert.equal(harness.prompts.length, 2, "glob secrets never prompt");

    // 3c. A file tool with no recognizable target fails closed.
    const missingTarget = (await toolCall(
        { type: "tool_call", toolCallId: "3c", toolName: "read", input: {} },
        harness.ctx,
    )) as { block?: boolean; reason?: string };
    assert.equal(missingTarget.block, true);
    assert.match(missingTarget.reason ?? "", /could not determine the target path/);
    assert.equal(harness.prompts.length, 2, "missing targets never prompt");

    // 4. Bash network is disabled in config, so a host prompts instead of
    //    failing silently, and approval enables it for this session.
    const approved = await toolCall(
        {
            type: "tool_call",
            toolCallId: "4",
            toolName: "bash",
            input: { command: "curl https://api.example.com/v1" },
        },
        harness.ctx,
    );
    assert.equal(approved, undefined, "approving network lets the command run");
    assert.equal(harness.prompts.length, 3, "the blocked host prompted");
    assert.equal(
        harness.prompts[2]!.options.some((option) => /all projects/i.test(option)),
        false,
        "disabled bash network is only enabled for the session",
    );

    const statusTool = harness.tools.get("sandbox_status")!;
    const status = (await statusTool.execute("id", {}, harness.ctx.signal, undefined, harness.ctx)) as {
        content: Array<{ text: string }>;
    };
    const parsed = JSON.parse(status.content[0]!.text) as {
        network: { allowBashNetwork: boolean; allowedDomains: string[] };
        filesystem: {
            allowRead: string[];
            allowWrite: string[];
            denyRead: string[];
            denyWrite: string[];
        };
    };
    assert.equal(parsed.network.allowBashNetwork, true);
    assert.ok(parsed.network.allowedDomains.includes("api.example.com"));
    assert.ok(parsed.filesystem.allowWrite.includes(canonicalizePath(writePath)));
    assert.equal(parsed.filesystem.denyWrite.includes("blocked-write"), false);
    assert.ok(parsed.filesystem.allowRead.includes(canonicalizePath(deniedPath)));
    assert.equal(parsed.filesystem.denyRead.includes("denied.txt"), true);

    // 5. Another host prompts again; aborting blocks the command.
    harness.setNextChoice("abort");
    const abortedHost = (await toolCall(
        {
            type: "tool_call",
            toolCallId: "5",
            toolName: "bash",
            input: { command: "curl https://other.example.com" },
        },
        harness.ctx,
    )) as { block?: boolean; reason?: string };
    assert.equal(abortedHost.block, true);
    assert.match(abortedHost.reason ?? "", /not approved/);
    assert.equal(harness.prompts.length, 4);

    await shutdown({}, harness.ctx);
});
