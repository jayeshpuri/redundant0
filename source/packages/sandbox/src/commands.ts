/**
 * Commands and keyboard shortcut for the sandbox.
 */

import { Key } from "@earendil-works/pi-tui";

import { argumentChoices } from "../../../command-completions.ts";
import type { Lifecycle } from "./lifecycle.ts";
import type { Permissions } from "./permissions.ts";
import { canonicalizePath } from "./policy.ts";
import { describeRuntime } from "./runtime.ts";
import type { SandboxState } from "./state.ts";
import { formatReport } from "./ui.ts";

export function registerCommands(state: SandboxState, lifecycle: Lifecycle, permissions: Permissions): void {
    state.pi.registerShortcut(Key.alt("s"), {
        description: "Toggle the sandbox for this session",
        async handler(ctx) {
            if (state.sandboxActive) {
                await lifecycle.disableSandbox(ctx);
                return;
            }
            await lifecycle.enableSandbox(ctx);
        },
    });

    state.pi.registerCommand("sandbox", {
        description: "Show sandbox configuration and status",
        async handler(_args, ctx) {
            const loaded = state.effectiveConfig(ctx.cwd);
            const paths = state.currentPaths(ctx.cwd);
            ctx.ui.notify(
                formatReport({
                    active: state.sandboxActive,
                    runtime: state.runtime ? describeRuntime() : (state.runtimeError ?? "not initialized"),
                    cwd: ctx.cwd,
                    configPath: paths.globalPath,
                    projectPath: paths.projectPath,
                    enabled: loaded.config.enabled,
                    network: loaded.config.network,
                    filesystem: loaded.config.filesystem,
                    session: {
                        domains: state.allowances.domains,
                        readPaths: state.allowances.readPaths,
                        writePaths: state.allowances.writePaths,
                    },
                    warnings: [...loaded.warnings, ...state.runtimeWarnings],
                }),
                state.sandboxActive && state.runtime ? "info" : "warning",
            );
        },
    });

    state.pi.registerCommand("sandbox-enable", {
        description: "Enable the sandbox for this session",
        async handler(_args, ctx) {
            await lifecycle.enableSandbox(ctx);
        },
    });

    state.pi.registerCommand("sandbox-disable", {
        description: "Disable the sandbox for this session",
        async handler(_args, ctx) {
            if (!state.sandboxActive) {
                ctx.ui.notify("Sandbox is already disabled", "info");
                return;
            }
            await lifecycle.disableSandbox(ctx);
        },
    });

    state.pi.registerCommand("sandbox-allow", {
        description: "Prompt to allow a domain, read path, or write path",
        getArgumentCompletions: (prefix) =>
            argumentChoices(prefix, { domain: "Domain", read: "Read path", write: "Write path" }, "", " "),
        async handler(args, ctx) {
            const [kind, ...rest] = args.trim().split(/\s+/);
            const targetArg = rest.join(" ");
            if ((kind !== "domain" && kind !== "read" && kind !== "write") || !targetArg) {
                ctx.ui.notify("Usage: /sandbox-allow <domain|read|write> <value>", "error");
                return;
            }
            const target = kind === "domain" ? targetArg.trim().toLowerCase() : canonicalizePath(targetArg, ctx.cwd);
            try {
                const scope = await permissions.requestAccess({ kind, target, ctx });
                if (scope === "abort") {
                    ctx.ui.notify("Allow request cancelled", "info");
                    return;
                }
                ctx.ui.notify(`Allowed ${kind} ${target} (${scope})`, "info");
            } catch (error) {
                ctx.ui.notify(error instanceof Error ? error.message : String(error), "error");
            }
        },
    });
}
