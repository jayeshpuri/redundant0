/**
 * Run a shell command string (`sh -c` semantics) the way the sandboxed bash
 * tool does, without a model tool call. Other extensions loaded into the same
 * process (automations) look the runner up through this module-level registry.
 *
 * The runner is registered only after session_start has decided whether the
 * sandbox is on, and cleared on session_shutdown. No runner means "no decision
 * yet": callers must fail closed instead of running the command themselves.
 */

import { spawn } from "node:child_process";

import {
    createSandboxedBashOperations,
    killProcessGroup,
    resolveTimeoutMs,
    trackChild,
    untrackChild,
    waitForExit,
} from "./runtime.ts";
import { MAX_COMMAND_BYTES, resolveShell, type SandboxState } from "./state.ts";

export interface ShellRunOptions {
    cwd: string;
    timeoutSeconds: number;
    signal?: AbortSignal;
}

export interface ShellRunResult {
    exitCode: number | null;
    output: string;
    sandboxed: boolean;
}

export type ShellRunner = (command: string, options: ShellRunOptions) => Promise<ShellRunResult>;

export const MAX_OUTPUT_BYTES = 64 * 1024;

let registeredRunner: ShellRunner | undefined;

export function setSandboxShellRunner(runner: ShellRunner | undefined): void {
    registeredRunner = runner;
}

export function getSandboxShellRunner(): ShellRunner | undefined {
    return registeredRunner;
}

/** Collects output chunks, keeping only the last MAX_OUTPUT_BYTES. */
function createOutputCollector(): { onData: (data: Buffer) => void; text: () => string } {
    let tail = Buffer.alloc(0);
    let truncated = false;
    return {
        onData(data: Buffer): void {
            tail = Buffer.concat([tail, data]);
            if (tail.length > MAX_OUTPUT_BYTES) {
                tail = tail.subarray(tail.length - MAX_OUTPUT_BYTES);
                truncated = true;
            }
        },
        text(): string {
            const decoded = tail.toString("utf8");
            return truncated ? `…[truncated]\n${decoded}` : decoded;
        },
    };
}

/**
 * Unsandboxed execution, used only when the user disabled the sandbox
 * (--no-sandbox, /sandbox off, or the global config). Uses the host
 * environment like Pi's default bash tool.
 */
async function runUnsandboxed(
    shellPath: string,
    command: string,
    options: ShellRunOptions,
    onData: (data: Buffer) => void,
): Promise<number | null> {
    if (options.signal?.aborted) throw new Error("aborted");
    const timeoutMs = resolveTimeoutMs(options.timeoutSeconds);

    const child = spawn(shellPath, ["-c", command], {
        cwd: options.cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env,
        windowsHide: true,
    });
    // Tracked so session_shutdown and /sandbox off kill it like sandboxed children.
    trackChild(child);
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);

    let timedOut = false;
    const timeoutHandle =
        timeoutMs === undefined
            ? undefined
            : setTimeout(() => {
                  timedOut = true;
                  killProcessGroup(child);
              }, timeoutMs);
    const onAbort = () => killProcessGroup(child);
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
        const exitCode = await waitForExit(child);
        if (options.signal?.aborted) throw new Error("aborted");
        if (timedOut) {
            onData(Buffer.from(`\nCommand timed out after ${options.timeoutSeconds}s.\n`, "utf8"));
            return 124;
        }
        return exitCode;
    } finally {
        untrackChild(child);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        options.signal?.removeEventListener("abort", onAbort);
        if (child.exitCode === null && child.signalCode === null) killProcessGroup(child);
    }
}

export function createSandboxShellRunner(state: SandboxState): ShellRunner {
    return async (command, options) => {
        if (Buffer.byteLength(command, "utf8") > MAX_COMMAND_BYTES) {
            throw new Error("Sandbox: command exceeds the size limit");
        }
        // Fail closed: the sandbox is on but its runtime is not running.
        if (state.sandboxActive && !state.runtime) {
            throw new Error(
                `Sandbox is unavailable (${state.runtimeError ?? "runtime not initialized"}). ` +
                    "Bash is blocked; fix the sandbox runtime or disable the sandbox explicitly.",
            );
        }

        const { shellPath, commandPrefix } = resolveShell(state, options.cwd);
        const resolvedCommand = commandPrefix ? `${commandPrefix}\n${command}` : command;
        const output = createOutputCollector();

        if (state.sandboxActive && state.runtime) {
            const operations = createSandboxedBashOperations({
                runtime: state.runtime,
                config: state.effectiveConfig(options.cwd).config,
                shellPath,
                cwd: options.cwd,
                // No UI context here; warnings show up in /sandbox and sandbox_status.
                onWarning: (message) => state.runtimeWarnings.add(message),
            });
            const { exitCode } = await operations.exec(resolvedCommand, options.cwd, {
                onData: output.onData,
                signal: options.signal,
                timeout: options.timeoutSeconds,
            });
            return { exitCode, output: output.text(), sandboxed: true };
        }

        const exitCode = await runUnsandboxed(shellPath, resolvedCommand, options, output.onData);
        return { exitCode, output: output.text(), sandboxed: false };
    };
}
