/**
 * Session, shell, and tool-call event handlers.
 */

import { isToolCallEventType, type ExtensionContext } from "@earendil-works/pi-coding-agent";

import { canonicalizePath, decideRead, decideWrite, isBuiltinDeniedPath } from "./policy.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { Permissions } from "./permissions.ts";
import { createSandboxedBashOperations, killAllSandboxes, resetRuntime } from "./runtime.ts";
import { createSandboxShellRunner, getSandboxShellRunner, setSandboxShellRunner } from "./shell-runner.ts";
import { MAX_COMMAND_BYTES, eventTargetPath, isFileToolName, resolveShell, type SandboxState } from "./state.ts";
import { registerAccessTool } from "./tools.ts";

export function registerHandlers(state: SandboxState, lifecycle: Lifecycle, permissions: Permissions): void {
    const shellRunner = createSandboxShellRunner(state);

    async function startSession(ctx: ExtensionContext): Promise<void> {
        state.projectTrusted = ctx.isProjectTrusted();
        const loaded = state.load(ctx.cwd);
        if (loaded.config.enableAccessRequestTool) registerAccessTool(state, permissions);

        if (state.pi.getFlag("no-sandbox") === true) {
            state.sandboxActive = false;
            state.clearStatus(ctx);
            ctx.ui.notify("Sandbox disabled via --no-sandbox", "warning");
            return;
        }
        if (!loaded.config.enabled) {
            state.sandboxActive = false;
            state.clearStatus(ctx);
            ctx.ui.notify("Sandbox is disabled in the global config", "warning");
            return;
        }
        await lifecycle.enableSandbox(ctx);
    }

    state.pi.on("session_start", async (_event, ctx) => {
        await startSession(ctx);
        // Published only once the sandbox decision is made (and not if startup
        // threw): before that, sandboxActive is still false and the runner would
        // run commands unsandboxed.
        setSandboxShellRunner(shellRunner);
    });

    state.pi.on("session_shutdown", async () => {
        // Withdraw the runner first so nothing runs unsandboxed while the
        // runtime is torn down; leave a runner from another load alone.
        if (getSandboxShellRunner() === shellRunner) setSandboxShellRunner(undefined);
        state.sandboxActive = false;
        state.bashNetworkForSession = false;
        state.runtimeBlockedPrompted = false;
        state.runtimeWarnings.clear();
        killAllSandboxes();
        const current = state.runtime;
        state.runtime = undefined;
        if (current) {
            try {
                await resetRuntime(current);
            } catch {
                // Best-effort teardown.
            }
        }
    });

    state.pi.on("user_bash", async (event, ctx) => {
        if (!state.sandboxActive) return;
        const loaded = state.effectiveConfig(ctx.cwd);
        if (!loaded.config.sandboxUserShell) return;

        if (!state.runtime) {
            await lifecycle.ensureRuntimeOrPrompt(ctx);
            // The dependency prompt may have disabled the sandbox for the session.
            if (!state.sandboxActive) return;
            if (!state.runtime) {
                return {
                    result: {
                        output:
                            `Blocked: sandbox is unavailable (` +
                            `${state.runtimeError ?? "runtime not initialized"}).`,
                        exitCode: 1,
                        cancelled: false,
                        truncated: false,
                    },
                };
            }
        }

        const authorized = await permissions.authorizeCommandDomains(
            event.command,
            ctx,
            "network access from a user shell command",
        );
        if (!authorized.ok) {
            return {
                result: {
                    output: `Blocked: ${authorized.reason}`,
                    exitCode: 1,
                    cancelled: false,
                    truncated: false,
                },
            };
        }

        const { shellPath } = resolveShell(state, ctx.cwd);
        return {
            operations: createSandboxedBashOperations({
                runtime: state.runtime,
                config: state.effectiveConfig(ctx.cwd).config,
                shellPath,
                cwd: ctx.cwd,
                onWarning: (message) => {
                    if (state.runtimeWarnings.has(message)) return;
                    state.runtimeWarnings.add(message);
                    state.notifyWarnings(ctx, [message]);
                },
            }),
        };
    });

    state.pi.on("tool_call", async (event, ctx) => {
        if (!state.sandboxActive) return;
        const loaded = state.effectiveConfig(ctx.cwd);

        if (isToolCallEventType("bash", event)) {
            if (!state.runtime) {
                await lifecycle.ensureRuntimeOrPrompt(ctx);
                // The dependency prompt may have disabled the sandbox for the session.
                if (!state.sandboxActive) return;
                if (!state.runtime) {
                    return {
                        block: true,
                        reason: `Sandbox is unavailable (` + `${state.runtimeError ?? "runtime not initialized"}).`,
                    };
                }
            }
            if (Buffer.byteLength(event.input.command, "utf8") > MAX_COMMAND_BYTES) {
                return { block: true, reason: "Sandbox: command exceeds the size limit" };
            }
            const authorized = await permissions.authorizeCommandDomains(
                event.input.command,
                ctx,
                "network access from a bash command",
                ctx.signal,
            );
            if (!authorized.ok) {
                return {
                    block: true,
                    reason: `Sandbox: ${authorized.reason}`,
                };
            }
            return;
        }

        const target = eventTargetPath(event, ctx.cwd);
        if (target === undefined) {
            if (isFileToolName(event.toolName)) {
                return {
                    block: true,
                    reason:
                        `Sandbox: could not determine the target path for ${event.toolName}; ` +
                        "refusing an unchecked file operation.",
                };
            }
            return;
        }
        const absolute = canonicalizePath(target, ctx.cwd);
        const toolName = event.toolName as string;

        if (
            isToolCallEventType("read", event) ||
            isToolCallEventType("grep", event) ||
            isToolCallEventType("find", event) ||
            isToolCallEventType("ls", event) ||
            toolName === "glob"
        ) {
            // Protected secrets can never be granted, even by an explicit approval.
            if (isBuiltinDeniedPath(absolute, ctx.cwd)) {
                return {
                    block: true,
                    reason:
                        `Sandbox: "${absolute}" is a protected secret path and cannot be granted. ` +
                        "Move it outside the command or change the built-in deny policy.",
                };
            }

            const decision = permissions.sessionAllowsRead(absolute)
                ? ({ action: "allow" } as const)
                : decideRead(absolute, {
                      allowRead: loaded.config.filesystem.allowRead,
                      allowWrite: loaded.config.filesystem.allowWrite,
                      denyRead: loaded.config.filesystem.denyRead,
                      baseCwd: ctx.cwd,
                  });

            // A configured denyRead is overridable for this session only: it is the
            // user's own policy, not the non-negotiable built-in secret list.
            if (decision.action === "deny") {
                const scope = await permissions.requestAccess({
                    kind: "read",
                    target: absolute,
                    ctx,
                    reason: decision.reason,
                    signal: ctx.signal,
                    scopes: ["abort", "session"],
                    note: "This path is denied by the sandbox configuration. Approving overrides the deny for this session only.",
                });
                if (scope === "abort") {
                    return {
                        block: true,
                        reason: `Sandbox: read denied for "${absolute}" (${decision.reason})`,
                    };
                }
                return;
            }
            if (decision.action === "prompt") {
                const scope = await permissions.requestAccess({
                    kind: "read",
                    target: absolute,
                    ctx,
                    reason: decision.reason,
                    signal: ctx.signal,
                });
                if (scope === "abort") {
                    return { block: true, reason: `Sandbox: read access denied for "${absolute}"` };
                }
            }
            return;
        }

        if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
            if (isBuiltinDeniedPath(absolute, ctx.cwd)) {
                return {
                    block: true,
                    reason:
                        `Sandbox: "${absolute}" is a protected secret path and cannot be granted. ` +
                        "Move it outside the command or change the built-in deny policy.",
                };
            }

            const decision = permissions.sessionAllowsWrite(absolute)
                ? ({ action: "allow" } as const)
                : decideWrite(absolute, {
                      allowWrite: loaded.config.filesystem.allowWrite,
                      denyRead: loaded.config.filesystem.denyRead,
                      denyWrite: loaded.config.filesystem.denyWrite,
                      baseCwd: ctx.cwd,
                  });

            if (decision.action === "deny") {
                const scope = await permissions.requestAccess({
                    kind: "write",
                    target: absolute,
                    ctx,
                    reason: decision.reason,
                    signal: ctx.signal,
                    scopes: ["abort", "session"],
                    note: "This path is denied by the sandbox configuration. Approving overrides the deny for this session only.",
                });
                if (scope === "abort") {
                    return {
                        block: true,
                        reason: `Sandbox: write denied for "${absolute}" (${decision.reason})`,
                    };
                }
                return;
            }
            if (decision.action === "prompt") {
                const scope = await permissions.requestAccess({
                    kind: "write",
                    target: absolute,
                    ctx,
                    reason: decision.reason,
                    signal: ctx.signal,
                });
                if (scope === "abort") {
                    return { block: true, reason: `Sandbox: write access denied for "${absolute}"` };
                }
            }
        }
    });
}
