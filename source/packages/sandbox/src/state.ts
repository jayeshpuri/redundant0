/**
 * Shared state and configuration helpers for the sandbox extension.
 */

import { isAbsolute, relative } from "node:path";

import {
    CONFIG_DIR_NAME,
    createBashToolDefinition,
    getAgentDir,
    getShellConfig,
    SettingsManager,
    type ExtensionAPI,
    type ToolCallEvent,
} from "@earendil-works/pi-coding-agent";

import {
    getConfigPaths,
    loadSandboxConfig,
    withSessionAllowances,
    type ConfigPaths,
    type LoadedConfig,
} from "./config.ts";
import { isProjectDir, matchesPattern } from "./policy.ts";
import type { RuntimeHandle } from "./runtime.ts";
import { formatStatus, type UiContextLike } from "./ui.ts";

export interface SessionAllowances {
    domains: string[];
    readPaths: string[];
    writePaths: string[];
}

export interface StatusContext {
    ui: { setStatus?: (key: string, text: string | undefined) => void };
}

export interface SandboxState {
    pi: ExtensionAPI;
    localBash: ReturnType<typeof createBashToolDefinition>;
    sandboxActive: boolean;
    runtime: RuntimeHandle | undefined;
    runtimeError: string | undefined;
    projectTrusted: boolean;
    accessToolsRegistered: boolean;
    bashNetworkForSession: boolean;
    runtimeBlockedPrompted: boolean;
    runtimeWarnings: Set<string>;
    allowances: SessionAllowances;
    agentDir: string;
    load(cwd: string): LoadedConfig;
    effectiveConfig(cwd: string): LoadedConfig;
    currentPaths(cwd: string): ConfigPaths;
    setStatus(ctx: StatusContext): void;
    clearStatus(ctx: StatusContext): void;
    notifyWarnings(ctx: UiContextLike, warnings: string[]): void;
}

export const EXTENSION_STATUS_KEY = "sandbox";
export const MAX_COMMAND_BYTES = 100 * 1024;

export function isInsideProject(cwd: string, path: string): boolean {
    if (!isProjectDir(cwd)) return false;
    const rel = relative(cwd, path);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The shell and command prefix Pi's bash tool would use for this cwd. */
export function resolveShell(
    state: Pick<SandboxState, "agentDir" | "projectTrusted">,
    cwd: string,
): { shellPath: string; commandPrefix: string | undefined } {
    const settings = SettingsManager.create(cwd, state.agentDir, { projectTrusted: state.projectTrusted });
    // getShellConfig resolves Git Bash on Windows and bash/sh on Unix.
    return {
        shellPath: getShellConfig(settings.getShellPath()).shell,
        commandPrefix: settings.getShellCommandPrefix(),
    };
}

const CWD_SCOPED_TOOLS = new Set(["grep", "find", "ls", "glob"]);
const FILE_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls", "glob"]);

export function isFileToolName(tool: string): boolean {
    return FILE_TOOLS.has(tool);
}

function stringInput(event: ToolCallEvent, key: string): string | undefined {
    const value = (event.input as Record<string, unknown>)[key];
    return typeof value === "string" ? value : undefined;
}

export function eventTargetPath(event: ToolCallEvent, cwd: string): string | undefined {
    const direct = stringInput(event, "path") ?? stringInput(event, "file_path");
    if (direct !== undefined) return direct;
    if (CWD_SCOPED_TOOLS.has(event.toolName)) return cwd;
    return undefined;
}

export function createState(pi: ExtensionAPI): SandboxState {
    const state: SandboxState = {
        pi,
        localBash: createBashToolDefinition(process.cwd()),
        sandboxActive: false,
        runtime: undefined,
        runtimeError: undefined,
        projectTrusted: false,
        accessToolsRegistered: false,
        bashNetworkForSession: false,
        runtimeBlockedPrompted: false,
        runtimeWarnings: new Set<string>(),
        allowances: { domains: [], readPaths: [], writePaths: [] },
        agentDir: getAgentDir(),

        load(cwd: string): LoadedConfig {
            return loadSandboxConfig(cwd, state.agentDir, state.projectTrusted, CONFIG_DIR_NAME);
        },

        effectiveConfig(cwd: string): LoadedConfig {
            const loaded = state.load(cwd);
            const config = withSessionAllowances(loaded.config, state.allowances);
            // A session write grant must also override a configured deny, otherwise
            // the runtime (which gives denyWrite precedence over allowWrite) would
            // still block bash writes to the approved path.
            if (state.allowances.writePaths.length > 0) {
                const overridden = (entry: string) =>
                    state.allowances.writePaths.some((grant) => matchesPattern(grant, [entry], cwd));
                config.filesystem.denyRead = config.filesystem.denyRead.filter((entry) => !overridden(entry));
                config.filesystem.denyWrite = config.filesystem.denyWrite.filter((entry) => !overridden(entry));
            }
            return {
                config:
                    state.bashNetworkForSession && !config.network.allowBashNetwork
                        ? { ...config, network: { ...config.network, allowBashNetwork: true } }
                        : config,
                warnings: loaded.warnings,
            };
        },

        currentPaths(cwd: string): ConfigPaths {
            return getConfigPaths(cwd, state.agentDir, CONFIG_DIR_NAME);
        },

        setStatus(ctx: StatusContext): void {
            ctx.ui.setStatus?.(EXTENSION_STATUS_KEY, formatStatus(state.sandboxActive, state.runtime !== undefined));
        },

        clearStatus(ctx: StatusContext): void {
            ctx.ui.setStatus?.(EXTENSION_STATUS_KEY, formatStatus(false, false));
        },

        notifyWarnings(ctx: UiContextLike, warnings: string[]): void {
            if (warnings.length === 0) return;
            ctx.ui.notify(`Sandbox: ${warnings.length} warning(s). Run /sandbox for details.`, "warning");
        },
    };

    return state;
}
