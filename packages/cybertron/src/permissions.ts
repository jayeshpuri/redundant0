/**
 * Permission prompts and session/project/global grants.
 */

import { addDomainToConfig, addReadPathToConfig, addWritePathToConfig, type SandboxConfig } from "./config.ts";
import {
    decideRead,
    decideWrite,
    domainIsAllowed,
    extractCommandHosts,
    isBuiltinDeniedPath,
    matchesPattern,
} from "./policy.ts";
import { isInsideProject, type SandboxState } from "./state.ts";
import { promptPermission, type PermissionScope, type UiContextLike } from "./ui.ts";

export interface DomainAuthorization {
    ok: boolean;
    domain?: string;
    reason?: string;
}

export interface Permissions {
    applyChoice(
        scope: PermissionScope,
        kind: "read" | "write" | "domain",
        value: string,
        ctx: UiContextLike & { cwd: string },
    ): Promise<void>;
    requestAccess(options: {
        kind: "read" | "write" | "domain";
        target: string;
        ctx: UiContextLike & { cwd: string };
        reason?: string;
        note?: string;
        scopes?: PermissionScope[];
        signal?: AbortSignal;
    }): Promise<PermissionScope>;
    sessionAllowsRead(target: string): boolean;
    sessionAllowsWrite(target: string): boolean;
    authorizeCommandDomains(
        command: string,
        ctx: UiContextLike & { cwd: string },
        reason: string,
        signal?: AbortSignal,
    ): Promise<DomainAuthorization>;
    hasReadAccess(target: string, config: SandboxConfig, cwd: string): boolean;
    hasWriteAccess(target: string, config: SandboxConfig, cwd: string): boolean;
}

export function createPermissions(state: SandboxState): Permissions {
    async function applyChoice(
        scope: PermissionScope,
        kind: "read" | "write" | "domain",
        value: string,
        ctx: UiContextLike & { cwd: string },
    ): Promise<void> {
        const paths = state.currentPaths(ctx.cwd);
        if (scope === "session" || scope === "abort") {
            if (scope === "session") {
                const list =
                    kind === "domain"
                        ? state.allowances.domains
                        : kind === "read"
                          ? state.allowances.readPaths
                          : state.allowances.writePaths;
                if (!list.includes(value)) list.push(value);
            }
            return;
        }

        const target = scope === "project" ? paths.projectPath : paths.globalPath;
        try {
            if (kind === "domain") addDomainToConfig(target, value);
            else if (kind === "read") addReadPathToConfig(target, value);
            else addWritePathToConfig(target, value);
        } catch (error) {
            // The grant still applies for this session; only persistence failed.
            const list =
                kind === "domain"
                    ? state.allowances.domains
                    : kind === "read"
                      ? state.allowances.readPaths
                      : state.allowances.writePaths;
            if (!list.includes(value)) list.push(value);
            ctx.ui.notify(`Could not save permission: ${error instanceof Error ? error.message : error}`, "error");
        }
    }

    async function requestAccess(options: {
        kind: "read" | "write" | "domain";
        target: string;
        ctx: UiContextLike & { cwd: string };
        reason?: string;
        note?: string;
        scopes?: PermissionScope[];
        signal?: AbortSignal;
    }): Promise<PermissionScope> {
        const { ctx, kind, target } = options;
        if (kind !== "domain" && isBuiltinDeniedPath(target, ctx.cwd)) {
            throw new Error(`Sandbox: ${target} is a hard-denied secret path`);
        }
        const loaded = state.load(ctx.cwd);
        const allowProject = kind !== "domain" && isInsideProject(ctx.cwd, target);
        const result = await promptPermission(ctx, {
            kind,
            target,
            timeoutSeconds: loaded.config.promptTimeoutSeconds,
            allowProject,
            reason: options.reason,
            note: options.note,
            scopes: options.scopes,
            signal: options.signal,
        });
        if (result.scope === "abort") return "abort";
        await applyChoice(result.scope, kind, result.value, ctx);
        return result.scope;
    }

    /** True when the user already approved this path for the session. */
    function sessionAllowsRead(target: string): boolean {
        return (
            matchesPattern(target, state.allowances.readPaths) || matchesPattern(target, state.allowances.writePaths)
        );
    }

    function sessionAllowsWrite(target: string): boolean {
        return matchesPattern(target, state.allowances.writePaths);
    }

    /**
     * Prompt for hosts a bash command is likely to contact.
     *
     * When `allowBashNetwork` is false the approval is session-only and enables
     * the proxy for the rest of the session. When it is true the prompt can also
     * persist the domain to the global config.
     */
    async function authorizeCommandDomains(
        command: string,
        ctx: UiContextLike & { cwd: string },
        reason: string,
        signal?: AbortSignal,
    ): Promise<DomainAuthorization> {
        const hosts = extractCommandHosts(command);
        if (hosts.length === 0) return { ok: true };

        const loaded = state.effectiveConfig(ctx.cwd);
        const networkEnabled = loaded.config.network.allowBashNetwork || state.bashNetworkForSession;
        const configuredNetwork = state.load(ctx.cwd).config.network.allowBashNetwork;

        for (const domain of hosts) {
            if (domainIsAllowed(domain, loaded.config.network.deniedDomains)) {
                return {
                    ok: false,
                    domain,
                    reason: `"${domain}" is explicitly denied in the sandbox configuration.`,
                };
            }
            if (networkEnabled && domainIsAllowed(domain, loaded.config.network.allowedDomains)) {
                continue;
            }
            const scope = await requestAccess({
                kind: "domain",
                target: domain,
                ctx,
                reason,
                signal,
                scopes: configuredNetwork ? undefined : ["abort", "session"],
                note: configuredNetwork
                    ? undefined
                    : "Bash network is disabled in the global config. Approving enables it for the rest of this session only.",
            });
            if (scope === "abort") {
                return {
                    ok: false,
                    domain,
                    reason: `Network access to "${domain}" was not approved.`,
                };
            }
            if (!configuredNetwork) state.bashNetworkForSession = true;
        }
        return { ok: true };
    }

    function hasReadAccess(target: string, config: SandboxConfig, cwd: string): boolean {
        if (sessionAllowsRead(target)) return true;
        return (
            decideRead(target, {
                allowRead: config.filesystem.allowRead,
                allowWrite: config.filesystem.allowWrite,
                denyRead: config.filesystem.denyRead,
                baseCwd: cwd,
            }).action === "allow"
        );
    }

    function hasWriteAccess(target: string, config: SandboxConfig, cwd: string): boolean {
        if (sessionAllowsWrite(target)) return true;
        return (
            decideWrite(target, {
                allowWrite: config.filesystem.allowWrite,
                denyRead: config.filesystem.denyRead,
                denyWrite: config.filesystem.denyWrite,
                baseCwd: cwd,
            }).action === "allow"
        );
    }

    return {
        applyChoice,
        requestAccess,
        sessionAllowsRead,
        sessionAllowsWrite,
        authorizeCommandDomains,
        hasReadAccess,
        hasWriteAccess,
    };
}
