import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";

import { checkRuntimeDependencies } from "../src/runtime.ts";
import {
    createSandboxShellRunner,
    getSandboxShellRunner,
    MAX_OUTPUT_BYTES,
    setSandboxShellRunner,
    type ShellRunner,
} from "../src/shell-runner.ts";
import type { SandboxState } from "../src/state.ts";

const home = mkdtempSync(join(tmpdir(), "sandbox-shell-runner-"));
process.env.HOME = home;
delete process.env.PI_CODING_AGENT_DIR;

const agentDir = join(home, ".pi", "agent");
const project = join(home, "project");
mkdirSync(agentDir, { recursive: true });
mkdirSync(project, { recursive: true });
// Real setups have ~/.pi/wallet; without it bubblewrap cannot mount the hard-denied
// paths below it ("Destination is not a directory") and every sandboxed command fails.
mkdirSync(join(home, ".pi", "wallet"), { recursive: true });
writeFileSync(
    join(agentDir, "sandbox.json"),
    JSON.stringify({ promptTimeoutSeconds: 0, network: { allowBashNetwork: false } }),
    "utf8",
);

after(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => setSandboxShellRunner(undefined));

/** Only the fields the runner reads; the sandboxed path needs a real runtime. */
function fakeState(fields: { sandboxActive: boolean; runtimeError?: string }): SandboxState {
    return {
        sandboxActive: fields.sandboxActive,
        runtime: undefined,
        runtimeError: fields.runtimeError,
        agentDir,
        projectTrusted: true,
        runtimeWarnings: new Set<string>(),
    } as unknown as SandboxState;
}

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

async function loadExtension(noSandbox: boolean) {
    const mod = await import("../src/extension.ts");
    const handlers = new Map<string, Handler>();
    const pi = {
        registerFlag() {},
        getFlag(name: string) {
            return name === "no-sandbox" ? noSandbox : false;
        },
        registerTool() {},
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
            notify: () => {},
            select: async (_title: string, options: string[]) => options[0],
            confirm: async () => false,
            setStatus: () => {},
        },
    };
    mod.default(pi as never);
    return {
        start: () => handlers.get("session_start")!({}, ctx),
        shutdown: () => handlers.get("session_shutdown")!({}, ctx),
    };
}

test("the registry stores, returns, and clears the runner", () => {
    assert.equal(getSandboxShellRunner(), undefined);
    const runner: ShellRunner = async () => ({ exitCode: 0, output: "", sandboxed: true });
    setSandboxShellRunner(runner);
    assert.equal(getSandboxShellRunner(), runner);
    setSandboxShellRunner(undefined);
    assert.equal(getSandboxShellRunner(), undefined);
});

test("with the sandbox disabled, the runner uses sh -c semantics unsandboxed", async () => {
    const run = createSandboxShellRunner(fakeState({ sandboxActive: false }));
    const result = await run("echo hi && echo err 1>&2; exit 3", { cwd: project, timeoutSeconds: 10 });
    assert.equal(result.exitCode, 3);
    assert.equal(result.sandboxed, false);
    assert.match(result.output, /hi/);
    assert.match(result.output, /err/);
});

test("the unsandboxed runner kills the command on timeout with exit code 124", async () => {
    const run = createSandboxShellRunner(fakeState({ sandboxActive: false }));
    const started = Date.now();
    const result = await run("echo started; sleep 10", { cwd: project, timeoutSeconds: 0.3 });
    assert.equal(result.exitCode, 124);
    assert.match(result.output, /started/);
    assert.match(result.output, /Command timed out after 0\.3s\./);
    assert.ok(Date.now() - started < 5_000, "the sleep was killed, not waited out");
});

test("the runner keeps only the tail of large output", async () => {
    const run = createSandboxShellRunner(fakeState({ sandboxActive: false }));
    const result = await run("head -c 200000 /dev/zero | tr '\\0' a; echo END", { cwd: project, timeoutSeconds: 10 });
    assert.equal(result.exitCode, 0);
    assert.ok(result.output.startsWith("…[truncated]\n"));
    assert.ok(result.output.endsWith("END\n"));
    assert.ok(Buffer.byteLength(result.output, "utf8") <= MAX_OUTPUT_BYTES + 32);
});

test("an aborted run throws", async () => {
    const run = createSandboxShellRunner(fakeState({ sandboxActive: false }));
    const controller = new AbortController();
    const pending = run("sleep 10", { cwd: project, timeoutSeconds: 30, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(pending, /aborted/);
});

test("with the sandbox active but no runtime, the runner fails closed", async () => {
    const marker = join(project, "must-not-exist");
    const run = createSandboxShellRunner(fakeState({ sandboxActive: true, runtimeError: "bwrap missing" }));
    await assert.rejects(
        run(`touch ${marker}`, { cwd: project, timeoutSeconds: 10 }),
        /Sandbox is unavailable \(bwrap missing\)/,
    );
});

test("oversized commands are rejected", async () => {
    const run = createSandboxShellRunner(fakeState({ sandboxActive: false }));
    await assert.rejects(run(`echo ${"x".repeat(100 * 1024)}`, { cwd: project, timeoutSeconds: 10 }), /size limit/);
});

test("the extension publishes the runner after session_start and withdraws it on shutdown", async () => {
    const extension = await loadExtension(true);
    assert.equal(getSandboxShellRunner(), undefined, "no runner before the sandbox decision");

    await extension.start();
    const runner = getSandboxShellRunner();
    assert.ok(runner, "session_start registers the runner");
    const result = await runner("echo via-registry", { cwd: project, timeoutSeconds: 10 });
    assert.equal(result.sandboxed, false, "--no-sandbox runs unsandboxed");
    assert.match(result.output, /via-registry/);

    await extension.shutdown();
    assert.equal(getSandboxShellRunner(), undefined, "session_shutdown clears the runner");
});

test("shutdown leaves a runner registered by someone else in place", async () => {
    const extension = await loadExtension(true);
    await extension.start();
    const other: ShellRunner = async () => ({ exitCode: 0, output: "", sandboxed: true });
    setSandboxShellRunner(other);
    await extension.shutdown();
    assert.equal(getSandboxShellRunner(), other);
});

test("with the sandbox runtime, the runner executes inside the sandbox", async (t) => {
    const deps = checkRuntimeDependencies();
    if (!deps.supported || deps.errors.length > 0) {
        t.skip(`sandbox runtime unavailable: ${deps.errors.join("; ")}`);
        return;
    }
    process.env.SHELL_RUNNER_TEST_SECRET = "leaked";
    const extension = await loadExtension(false);
    try {
        await extension.start();
        const runner = getSandboxShellRunner();
        assert.ok(runner);
        const result = await runner('echo "secret=[$SHELL_RUNNER_TEST_SECRET]"; exit 5', {
            cwd: project,
            timeoutSeconds: 30,
        });
        assert.equal(result.sandboxed, true);
        assert.equal(result.exitCode, 5);
        assert.match(result.output, /secret=\[\]/, "host environment is not forwarded into the sandbox");
    } finally {
        delete process.env.SHELL_RUNNER_TEST_SECRET;
        await extension.shutdown();
    }
});
