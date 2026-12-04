/**
 * Tools exposed by the sandbox: the sandboxed bash tool, status, and the
 * optional access-request tool.
 */

import { createBashToolDefinition, getShellConfig, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { canonicalizePath, decideRead, decideWrite, domainIsAllowed, isBuiltinDeniedPath } from "./policy.ts";
import type { Permissions } from "./permissions.ts";
import { createSandboxedBashOperations, describeRuntime } from "./runtime.ts";
import type { SandboxState } from "./state.ts";

export function registerAccessTool(state: SandboxState, permissions: Permissions): void {
    if (state.accessToolsRegistered) return;
    state.accessToolsRegistered = true;

    state.pi.registerTool({
        name: "sandbox_request_access",
        label: "Request sandbox access",
        description:
            "Request user approval for read/write access to a path, or network access to a host. " +
            "Already-allowed access does not prompt. Hard-denied secret paths can never be granted.",
        parameters: Type.Object({
            kind: Type.Union([Type.Literal("read"), Type.Literal("write"), Type.Literal("domain")]),
            target: Type.String({ minLength: 1, description: "Filesystem path or hostname" }),
            reason: Type.String({ minLength: 1, description: "Why this access is needed" }),
        }),
        async execute(_id, { kind, target, reason }, signal, _onUpdate, ctx) {
            if (!state.sandboxActive) throw new Error("Sandbox is not active");
            if (!target.trim() || !reason.trim()) throw new Error("Target and reason must not be empty");
            const loaded = state.effectiveConfig(ctx.cwd);
            const normalized = kind === "domain" ? target.trim().toLowerCase() : canonicalizePath(target, ctx.cwd);

            if (kind !== "domain" && isBuiltinDeniedPath(normalized, ctx.cwd)) {
                throw new Error(`Sandbox: "${normalized}" is a hard-denied secret path`);
            }
            if (kind === "domain" && domainIsAllowed(normalized, loaded.config.network.deniedDomains)) {
                throw new Error(`Sandbox: host "${normalized}" is explicitly denied`);
            }

            const alreadyAllowed =
                kind === "domain"
                    ? loaded.config.network.allowBashNetwork &&
                      domainIsAllowed(normalized, loaded.config.network.allowedDomains)
                    : kind === "read"
                      ? permissions.hasReadAccess(normalized, loaded.config, ctx.cwd)
                      : permissions.hasWriteAccess(normalized, loaded.config, ctx.cwd);
            if (alreadyAllowed) {
                return {
                    content: [{ type: "text", text: `Already allowed: ${kind} ${normalized}` }],
                    details: { kind, target: normalized, alreadyAllowed: true },
                };
            }

            const decision =
                kind === "domain"
                    ? undefined
                    : kind === "read"
                      ? decideRead(normalized, {
                            allowRead: loaded.config.filesystem.allowRead,
                            allowWrite: loaded.config.filesystem.allowWrite,
                            denyRead: loaded.config.filesystem.denyRead,
                            baseCwd: ctx.cwd,
                        })
                      : decideWrite(normalized, {
                            allowWrite: loaded.config.filesystem.allowWrite,
                            denyRead: loaded.config.filesystem.denyRead,
                            denyWrite: loaded.config.filesystem.denyWrite,
                            baseCwd: ctx.cwd,
                        });
            const deniedByConfig = decision?.action === "deny";
            const sessionOnlyNetwork = kind === "domain" && !state.load(ctx.cwd).config.network.allowBashNetwork;

            const scope = await permissions.requestAccess({
                kind,
                target: normalized,
                ctx,
                reason,
                signal,
                scopes: deniedByConfig || sessionOnlyNetwork ? ["abort", "session"] : undefined,
                note: deniedByConfig
                    ? "This path is denied by the sandbox configuration. Approving overrides the deny for this session only."
                    : sessionOnlyNetwork
                      ? "Bash network is disabled in the global config. Approving enables it for the rest of this session only."
                      : undefined,
            });
            if (scope === "abort") throw new Error(`Access denied for "${normalized}"`);
            if (sessionOnlyNetwork) state.bashNetworkForSession = true;
            return {
                content: [{ type: "text", text: `Approved: ${kind} ${normalized}\nScope: ${scope}` }],
                details: { kind, target: normalized, scope },
            };
        },
    });
}

export function registerTools(state: SandboxState): void {
    state.pi.registerFlag("no-sandbox", {
        description: "Disable sandboxing for this session",
        type: "boolean",
        default: false,
    });

    state.pi.registerTool({
        ...state.localBash,
        label: "bash (sandboxed)",
        async execute(id, params, signal, onUpdate, ctx) {
            const settings = SettingsManager.create(ctx.cwd, state.agentDir, {
                projectTrusted: state.projectTrusted,
            });
            // getShellConfig resolves Git Bash on Windows and bash/sh on Unix.
            const shellPath = getShellConfig(settings.getShellPath()).shell;
            const commandPrefix = settings.getShellCommandPrefix();

            if (state.sandboxActive && !state.runtime) {
                throw new Error(
                    `Sandbox is unavailable (${state.runtimeError ?? "runtime not initialized"}). ` +
                        "Bash is blocked; fix the sandbox runtime or disable the sandbox explicitly.",
                );
            }

            const loaded = state.effectiveConfig(ctx.cwd);
            const operations =
                state.sandboxActive && state.runtime
                    ? createSandboxedBashOperations({
                          runtime: state.runtime,
                          config: loaded.config,
                          shellPath,
                          cwd: ctx.cwd,
                          onWarning: (message) => {
                              if (state.runtimeWarnings.has(message)) return;
                              state.runtimeWarnings.add(message);
                              state.notifyWarnings(ctx, [message]);
                          },
                      })
                    : undefined;

            const definition = createBashToolDefinition(ctx.cwd, {
                operations,
                commandPrefix,
                shellPath,
            });
            return definition.execute(id, params, signal, onUpdate, ctx);
        },
    });

    state.pi.registerTool({
        name: "sandbox_status",
        label: "Sandbox status",
        description:
            "Inspect the sandbox: runtime availability, effective filesystem and network policy, " +
            "and session-only grants.",
        parameters: Type.Object({}),
        async execute(_id, _params, _signal, _onUpdate, ctx) {
            const loaded = state.effectiveConfig(ctx.cwd);
            const status = {
                active: state.sandboxActive,
                runtime: state.runtime ? describeRuntime() : (state.runtimeError ?? "not initialized"),
                cwd: ctx.cwd,
                network: loaded.config.network,
                filesystem: loaded.config.filesystem,
                sessionGrants: state.allowances,
                warnings: loaded.warnings,
                runtimeWarnings: [...state.runtimeWarnings],
            };
            return {
                content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
                details: status,
            };
        },
    });
}
