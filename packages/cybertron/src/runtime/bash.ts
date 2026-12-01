import { spawn } from "node:child_process";

import { buildRuntimeConfig, runtimeInstallProblem, sandboxEnvironment } from "./config.ts";
import { IS_WINDOWS } from "./platform.ts";
import { killProcessGroup, trackChild, untrackChild, waitForExit } from "./process.ts";
import type { BashOperationsLike, SandboxBashOptions } from "./types.ts";

/** Resolve an exec timeout in seconds to milliseconds, capped at ten minutes. */
export function resolveTimeoutMs(timeoutSeconds: number | undefined): number | undefined {
    if (timeoutSeconds === undefined) return undefined;
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
        throw new Error("Invalid timeout: must be a finite number of seconds");
    }
    // The cap is ten minutes of *milliseconds*. `10 * 60` alone is 600ms, which
    // killed every sandboxed command before a live network handshake could finish.
    const tenMinutesMs = 10 * 60 * 1000;
    return Math.min(tenMinutesMs, Math.floor(timeoutSeconds * 1000));
}

export function createSandboxedBashOperations(options: SandboxBashOptions): BashOperationsLike {
    return {
        async exec(command, cwd, execOptions) {
            if (execOptions.signal?.aborted) throw new Error("aborted");

            const problem = runtimeInstallProblem();
            if (problem) {
                throw new Error(
                    `The sandbox runtime installation is incomplete (${problem}). ` +
                        "If the extension was moved, restart Pi from its current path.",
                );
            }

            options.runtime.manager.updateConfig(
                buildRuntimeConfig(
                    options.config,
                    cwd,
                    process.platform,
                    options.onWarning,
                    options.runtime.torBridge?.url,
                ),
            );
            const wrapped = await options.runtime.manager.wrapWithSandboxArgv(
                command,
                options.shellPath,
                undefined,
                execOptions.signal,
                cwd,
            );

            const child = spawn(wrapped.argv[0]!, wrapped.argv.slice(1), {
                cwd,
                detached: true,
                stdio: ["ignore", "pipe", "pipe"],
                // On Windows, `wrapped.env` is the broker's spawn environment; the
                // child receives a fresh srt-sandbox profile plus the --env overlay
                // baked into argv. Host environment never reaches the child there.
                env: IS_WINDOWS ? wrapped.env : sandboxEnvironment(options.config),
                windowsHide: true,
            });
            trackChild(child);
            child.stdout?.on("data", execOptions.onData);
            child.stderr?.on("data", execOptions.onData);

            let timedOut = false;
            const timeoutMs = resolveTimeoutMs(execOptions.timeout);
            const timeoutHandle =
                timeoutMs === undefined
                    ? undefined
                    : setTimeout(() => {
                          timedOut = true;
                          killProcessGroup(child);
                      }, timeoutMs);
            const onAbort = () => killProcessGroup(child);
            execOptions.signal?.addEventListener("abort", onAbort, { once: true });

            try {
                const exitCode = await waitForExit(child);
                if (execOptions.signal?.aborted) throw new Error("aborted");
                if (timedOut) {
                    execOptions.onData(Buffer.from(`\nCommand timed out after ${execOptions.timeout}s.\n`, "utf8"));
                    return { exitCode: 124 };
                }
                return { exitCode };
            } finally {
                untrackChild(child);
                if (timeoutHandle) clearTimeout(timeoutHandle);
                execOptions.signal?.removeEventListener("abort", onAbort);
                if (child.exitCode === null && child.signalCode === null) killProcessGroup(child);
                options.runtime.manager.cleanupAfterCommand();
            }
        },
    };
}
