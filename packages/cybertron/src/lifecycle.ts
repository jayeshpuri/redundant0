/**
 * Runtime lifecycle: dependency handling, enable/disable, and fail-closed
 * startup.
 */

import {
    checkRuntimeDependencies,
    describeRuntime,
    initializeRuntime,
    installRuntimeDependencies,
    killAllSandboxes,
    probeRuntime,
    resetRuntime,
    type DependencyStatus,
    type RuntimeHandle,
} from "./runtime.ts";
import type { SandboxState } from "./state.ts";
import { promptDependencyFix, type UiContextLike } from "./ui.ts";

export interface Lifecycle {
    dependencyStatus(): DependencyStatus;
    resolveMissingDependencies(ctx: UiContextLike & { cwd: string }): Promise<boolean>;
    startRuntime(ctx: UiContextLike & { cwd: string }, canPrompt?: boolean): Promise<boolean>;
    ensureRuntimeOrPrompt(ctx: UiContextLike & { cwd: string }): Promise<boolean>;
    enableSandbox(ctx: UiContextLike & { cwd: string }): Promise<boolean>;
    disableSandbox(ctx: UiContextLike & { cwd: string }): Promise<void>;
}

export function createLifecycle(state: SandboxState): Lifecycle {
    function dependencyStatus(): DependencyStatus {
        try {
            return checkRuntimeDependencies();
        } catch (error) {
            return {
                supported: false,
                errors: [error instanceof Error ? error.message : String(error)],
                warnings: [],
            };
        }
    }

    /**
     * Offer to install missing dependencies, show the fixed command, or disable
     * the sandbox. Never runs anything without an explicit confirmation.
     */
    async function resolveMissingDependencies(ctx: UiContextLike & { cwd: string }): Promise<boolean> {
        const status = dependencyStatus();
        const dependencyProblem = status.errors.length > 0 || status.installCommand !== undefined;
        if (!dependencyProblem) {
            ctx.ui.notify(
                `Sandbox unavailable: ${state.runtimeError ?? "unknown error"}\n\n` +
                    "Bash and sandboxed operations stay blocked until this is fixed. " +
                    "Run /sandbox-disable to continue without the sandbox.",
                "error",
            );
            return false;
        }
        const errors = status.errors.length > 0 ? status.errors : [state.runtimeError ?? "unknown error"];
        const choice = await promptDependencyFix(ctx, {
            errors,
            installCommand: status.installCommand,
            hint: status.hint,
        });

        if (choice === "disable") {
            await disableSandbox(ctx);
            return false;
        }

        if (choice === "install" && status.installCommand) {
            ctx.ui.notify(`Installing sandbox dependencies...\n${status.installCommand}`, "info");
            const result = await installRuntimeDependencies(status.installCommand);
            if (result.ok) {
                ctx.ui.notify("Dependencies installed. Retrying the sandbox...", "info");
                return startRuntime(ctx, false);
            }
            const detail = result.output ? `\n\n${result.output.slice(-1_200)}` : "";
            ctx.ui.notify(
                `Dependency install failed. Run this in a terminal, then /sandbox-enable:\n` +
                    `${status.installCommand}${detail}`,
                "error",
            );
            return false;
        }

        const lines = [state.runtimeError ?? "Sandbox unavailable"];
        if (status.installCommand) lines.push(`Install with:\n${status.installCommand}`);
        if (status.hint) lines.push(status.hint);
        lines.push(
            "Bash and sandboxed operations stay blocked until this is fixed. " +
                "Run /sandbox-disable to continue without the sandbox.",
        );
        ctx.ui.notify(lines.join("\n\n"), "error");
        return false;
    }

    /**
     * Probe the runtime, fail closed if it cannot start, and initialize the
     * network proxies. Returns false when the sandbox cannot be used.
     */
    async function startRuntime(ctx: UiContextLike & { cwd: string }, canPrompt = true): Promise<boolean> {
        if (state.runtime) return true;
        let handle: RuntimeHandle | undefined;
        try {
            handle = probeRuntime();
            await initializeRuntime(handle, state.effectiveConfig(ctx.cwd).config, ctx.cwd);
            state.runtime = handle;
            state.runtimeError = undefined;
            if (handle.warnings.length > 0) {
                ctx.ui.notify(`Sandbox warnings: ${handle.warnings.join("; ")}`, "warning");
            }
            return true;
        } catch (error) {
            if (handle) {
                try {
                    await resetRuntime(handle);
                } catch {
                    // Partial initialization may have left proxies behind; best effort.
                }
            }
            state.runtime = undefined;
            state.runtimeError = error instanceof Error ? error.message : String(error);
            if (canPrompt) return resolveMissingDependencies(ctx);
            ctx.ui.notify(`Sandbox unavailable: ${state.runtimeError}`, "error");
            return false;
        }
    }

    /**
     * A bash call arrived while the runtime is unavailable. Offer the dependency
     * prompt once per session. If the user disables the sandbox from the prompt,
     * `sandboxActive` becomes false and the caller can continue unsandboxed.
     */
    async function ensureRuntimeOrPrompt(ctx: UiContextLike & { cwd: string }): Promise<boolean> {
        if (state.runtime) return true;
        if (state.sandboxActive && ctx.hasUI && !state.runtimeBlockedPrompted) {
            state.runtimeBlockedPrompted = true;
            await startRuntime(ctx);
        }
        return state.runtime !== undefined;
    }

    async function enableSandbox(ctx: UiContextLike & { cwd: string }): Promise<boolean> {
        const loaded = state.load(ctx.cwd);
        if (!loaded.config.enabled) {
            state.sandboxActive = false;
            state.clearStatus(ctx);
            ctx.ui.notify("Sandbox is disabled in the global config", "warning");
            return false;
        }
        state.sandboxActive = true;
        state.runtimeBlockedPrompted = false;
        const available = await startRuntime(ctx);
        // The dependency prompt may have disabled the sandbox for this session.
        if (!state.sandboxActive) return false;
        state.setStatus(ctx);
        if (available) {
            ctx.ui.notify(`Sandbox enabled (${describeRuntime()})`, "info");
            state.notifyWarnings(ctx, loaded.warnings);
        }
        return available;
    }

    async function disableSandbox(ctx: UiContextLike & { cwd: string }): Promise<void> {
        state.sandboxActive = false;
        killAllSandboxes();
        state.bashNetworkForSession = false;
        state.runtimeBlockedPrompted = false;
        state.runtimeWarnings.clear();
        state.allowances.domains.length = 0;
        state.allowances.readPaths.length = 0;
        state.allowances.writePaths.length = 0;
        const current = state.runtime;
        state.runtime = undefined;
        state.runtimeError = undefined;
        state.clearStatus(ctx);
        if (current) {
            try {
                await resetRuntime(current);
            } catch {
                // The runtime may already be torn down; nothing else to release.
            }
        }
        ctx.ui.notify("Sandbox disabled for this session", "warning");
    }

    return {
        dependencyStatus,
        resolveMissingDependencies,
        startRuntime,
        ensureRuntimeOrPrompt,
        enableSandbox,
        disableSandbox,
    };
}
