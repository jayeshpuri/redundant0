/**
 * Permission prompts and status formatting for the sandbox.
 */

import { domainMatchesPattern, matchesPattern } from "./policy.ts";

export interface UiContextLike {
    hasUI: boolean;
    ui: {
        select: (
            title: string,
            options: string[],
            opts?: { timeout?: number; signal?: AbortSignal },
        ) => Promise<string | undefined>;
        confirm: (
            title: string,
            message: string,
            opts?: { timeout?: number; signal?: AbortSignal },
        ) => Promise<boolean>;
        notify: (message: string, type?: "info" | "warning" | "error") => void;
        setStatus?: (key: string, text: string | undefined) => void;
    };
}

export type PermissionScope = "abort" | "session" | "project" | "global";

export interface PermissionRequest {
    kind: "read" | "write" | "domain";
    target: string;
    timeoutSeconds: number;
    allowProject: boolean;
    reason?: string;
    /** Extra context, such as why the request is restricted to this session. */
    note?: string;
    /**
     * Scopes the user may choose. `abort` is always offered. Defaults to every
     * applicable scope. Blocked-by-configuration overrides are session-only.
     */
    scopes?: PermissionScope[];
    signal?: AbortSignal;
}

const SCOPE_LABELS: Array<{ scope: PermissionScope; label: string }> = [
    { scope: "abort", label: "Abort (keep blocked)" },
    { scope: "session", label: "Allow for this session only" },
    { scope: "project", label: "Allow for this project (.pi config)" },
    { scope: "global", label: "Allow for all projects (global config)" },
];

export function sanitizeText(value: string, maxLength: number = 1_000): string {
    return value.replace(/[\x00-\x08\x0b-\x1f\x7f\x1b]/g, " ").slice(0, maxLength);
}

function timeoutOption(seconds: number): { timeout?: number } {
    if (!Number.isFinite(seconds) || seconds <= 0) return {};
    return { timeout: Math.floor(seconds * 1000) };
}

function scopeAllowed(scope: PermissionScope, request: PermissionRequest): boolean {
    if (scope === "project") return request.kind !== "domain" && request.allowProject;
    return scope === "global";
}

export async function promptPermission(
    ctx: UiContextLike,
    request: PermissionRequest,
): Promise<{ scope: PermissionScope; value: string }> {
    if (!ctx.hasUI) return { scope: "abort", value: request.target };

    const noun = request.kind === "domain" ? "network host" : "path";
    const title =
        `Sandbox: allow ${request.kind} access to this ${noun}?\n` +
        `${sanitizeText(request.target, 300)}` +
        (request.reason ? `\nReason: ${sanitizeText(request.reason, 300)}` : "") +
        (request.note ? `\n${sanitizeText(request.note, 400)}` : "");

    const allowedScopes = new Set<PermissionScope>(request.scopes ?? ["abort", "session", "project", "global"]);
    const options = SCOPE_LABELS.filter(
        (entry) =>
            allowedScopes.has(entry.scope) &&
            (entry.scope === "abort" || entry.scope === "session" || scopeAllowed(entry.scope, request)),
    ).map((entry) => entry.label);

    try {
        const choice = await ctx.ui.select(title, options, {
            ...timeoutOption(request.timeoutSeconds),
            signal: request.signal,
        });
        if (choice === undefined) return { scope: "abort", value: request.target };
        const selected = SCOPE_LABELS.find((entry) => entry.label === choice);
        return { scope: selected?.scope ?? "abort", value: request.target };
    } catch {
        return { scope: "abort", value: request.target };
    }
}

export interface ReportInput {
    active: boolean;
    runtime: string;
    cwd: string;
    configPath: string;
    projectPath: string;
    enabled: boolean;
    network: {
        allowBashNetwork: boolean;
        allowedDomains: string[];
        deniedDomains: string[];
    };
    filesystem: {
        allowRead: string[];
        denyRead: string[];
        allowWrite: string[];
        denyWrite: string[];
    };
    session: {
        domains: string[];
        readPaths: string[];
        writePaths: string[];
    };
    warnings: string[];
}

export function formatReport(input: ReportInput): string {
    const lines = [
        `Sandbox: ${input.active ? "active" : "disabled"}`,
        `runtime: ${input.runtime}`,
        `cwd: ${input.cwd}`,
        `config: ${input.configPath}`,
        `project config: ${input.projectPath}`,
        "",
        `Bash network: ${input.network.allowBashNetwork ? "proxied (allowlist enforced)" : "blocked (empty allowlist)"}`,
        `Allowed domains: ${input.network.allowedDomains.join(", ") || "(none)"}`,
        `Denied domains: ${input.network.deniedDomains.join(", ") || "(none)"}`,
        "",
        `Read allow: ${input.filesystem.allowRead.join(", ") || "(none)"}`,
        `Read deny: ${input.filesystem.denyRead.join(", ") || "(none)"}`,
        `Write allow: ${input.filesystem.allowWrite.join(", ") || "(none)"}`,
        `Write deny: ${input.filesystem.denyWrite.join(", ") || "(none)"}`,
        "",
        `Session grants: domains=${input.session.domains.join(", ") || "-"} reads=${input.session.readPaths.join(", ") || "-"} writes=${input.session.writePaths.join(", ") || "-"}`,
    ];
    if (!input.enabled) lines.push("", "Note: enabled=false in the global config.");
    if (input.warnings.length > 0) {
        lines.push("", "Warnings:", ...input.warnings.map((warning) => `- ${warning}`));
    }
    return lines.join("\n");
}

export function formatStatus(active: boolean, runtimeAvailable: boolean): string {
    if (!active) return "Sandbox off";
    return runtimeAvailable ? "Sandbox ✓" : "Sandbox unavailable";
}

export type DependencyChoice = "install" | "show" | "disable";

/**
 * Ask the user how to handle missing sandbox dependencies.
 *
 * The install command is a fixed, platform-derived string; nothing from the
 * project config or the model can influence it.
 */
export async function promptDependencyFix(
    ctx: UiContextLike,
    input: { errors: string[]; installCommand?: string; hint?: string },
): Promise<DependencyChoice> {
    const lines = ["Sandbox setup is incomplete.", ...input.errors.map((error) => `- ${sanitizeText(error, 400)}`)];
    if (input.installCommand) {
        lines.push("", `Install command:\n  ${sanitizeText(input.installCommand, 300)}`);
    }
    if (input.hint) lines.push("", sanitizeText(input.hint, 400));

    const options: Array<{ choice: DependencyChoice; label: string }> = [];
    if (input.installCommand) {
        options.push({
            choice: "install",
            label: "Install dependencies now (may prompt for elevation)",
        });
    }
    options.push({
        choice: "show",
        label: "Show the command and leave the sandbox fail-closed",
    });
    options.push({
        choice: "disable",
        label: "Disable the sandbox for this session",
    });

    if (!ctx.hasUI) return "show";

    try {
        const choice = await ctx.ui.select(
            lines.join("\n"),
            options.map((entry) => entry.label),
        );
        if (choice === undefined) return "show";
        return options.find((entry) => entry.label === choice)?.choice ?? "show";
    } catch {
        return "show";
    }
}

/** Test helper: does a target satisfy a grant the user just approved? */
export function grantMatches(
    kind: "read" | "write" | "domain",
    target: string,
    value: string,
    baseCwd: string,
): boolean {
    if (kind === "domain") return domainMatchesPattern(target, value);
    return matchesPattern(target, [value], baseCwd);
}
