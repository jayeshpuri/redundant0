/**
 * Configuration loading for the sandbox.
 *
 * Global config:   <agent dir>/sandbox.json
 * Project config:  <cwd>/.pi/sandbox.json (trusted projects only)
 *
 * Security rule: project-local config may only *add* filesystem restrictions
 * and grants that stay inside the project. Network policy, the enabled flag,
 * the shell setting and sandbox environment are global-only. A repository
 * therefore cannot open up egress or disable the sandbox by shipping a file.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BUILTIN_DENY_READ_GLOBS } from "./policy.ts";

/**
 * The skills this plugin ships (`<repo>/.pi/skills`), as an absolute path: Pi
 * runs in the user's home (`make demo`), not in the repository, so a
 * cwd-relative entry would point at `~/.pi/skills` instead.
 */
export const BUNDLED_SKILLS_DIR = fileURLToPath(new URL("../../../.pi/skills", import.meta.url));

export interface NetworkConfig {
    allowedDomains: string[];
    deniedDomains: string[];
    /** Global-only. When false (default), bash runs with no network. */
    allowBashNetwork: boolean;
    /** Global-only Tor SOCKS5 listener. When set, all approved egress uses Tor. */
    torSocksEndpoint?: string;
}

export interface FilesystemConfig {
    allowRead: string[];
    denyRead: string[];
    allowWrite: string[];
    denyWrite: string[];
}

export interface SandboxConfig {
    enabled: boolean;
    promptTimeoutSeconds: number;
    sandboxUserShell: boolean;
    enableAccessRequestTool: boolean;
    /** Global-only extra variables passed into the sandbox. */
    environment: Record<string, string>;
    network: NetworkConfig;
    filesystem: FilesystemConfig;
}

export interface ConfigPaths {
    globalPath: string;
    projectPath: string;
}

export interface LoadedConfig {
    config: SandboxConfig;
    warnings: string[];
}

export const DEFAULT_CONFIG: SandboxConfig = {
    enabled: true,
    promptTimeoutSeconds: 10 * 60,
    sandboxUserShell: true,
    enableAccessRequestTool: false,
    environment: {},
    network: {
        allowedDomains: [],
        deniedDomains: [],
        allowBashNetwork: false,
    },
    filesystem: {
        // Only the plugin's skills (<repo>/.pi/skills: each SKILL.md and the
        // reference docs it links) are readable by default. Every other read prompts the
        // user, including the rest of .pi/ and the project tree. The skills are
        // read-only, so the agent cannot rewrite its own instructions; the only
        // default write path is the temp directory (write paths imply read).
        // Automation state and keys live in ~/.pi/wallet, which the built-in
        // deny list covers and no config can open up.
        allowRead: [BUNDLED_SKILLS_DIR],
        denyRead: [],
        allowWrite: ["/tmp"],
        denyWrite: [".env", ".env.*", "*.pem", "*.key"],
    },
};

type ConfigFile = {
    enabled?: unknown;
    promptTimeoutSeconds?: unknown;
    sandboxUserShell?: unknown;
    enableAccessRequestTool?: unknown;
    environment?: unknown;
    network?: unknown;
    filesystem?: unknown;
};

type NetworkFile = Partial<NetworkConfig>;
type FilesystemFile = Partial<FilesystemConfig>;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] | undefined {
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return undefined;
    return value.map((item) => item.trim()).filter(Boolean);
}

function numberInRange(value: unknown, min: number, max: number, fallback: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(value)));
}

function stringRecord(value: unknown): Record<string, string> | undefined {
    if (!isRecord(value)) return undefined;
    const out: Record<string, string> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        if (typeof entry !== "string") continue;
        out[key] = entry;
    }
    return out;
}

function parseConfig(configPath: string): ConfigFile {
    const parsed: unknown = JSON.parse(stripJsonComments(readFileSync(configPath, "utf8")));
    if (!isRecord(parsed)) throw new Error("configuration must be a JSON object");
    return parsed as ConfigFile;
}

/** Strip JSON comments while preserving strings, so documented examples parse. */
export function stripJsonComments(input: string): string {
    let out = "";
    let inString = false;
    let escaped = false;
    for (let index = 0; index < input.length; index += 1) {
        const char = input[index]!;
        if (inString) {
            out += char;
            if (escaped) escaped = false;
            else if (char === "\\") escaped = true;
            else if (char === '"') inString = false;
            continue;
        }
        if (char === '"') {
            inString = true;
            out += char;
            continue;
        }
        if (char === "/" && input[index + 1] === "/") {
            while (index < input.length && input[index] !== "\n") index += 1;
            if (index < input.length) out += "\n";
            continue;
        }
        if (char === "/" && input[index + 1] === "*") {
            index += 2;
            while (index < input.length && !(input[index] === "*" && input[index + 1] === "/")) index += 1;
            index += 1;
            continue;
        }
        out += char;
    }
    return out;
}

function readJsonConfig(configPath: string, warn: (message: string) => void): ConfigFile {
    if (!existsSync(configPath)) return {};
    try {
        return parseConfig(configPath);
    } catch (error) {
        warn(`Could not parse ${configPath}: ${error instanceof Error ? error.message : error}`);
        return {};
    }
}

function readConfigForWrite(configPath: string): ConfigFile {
    if (!existsSync(configPath)) return {};
    try {
        return parseConfig(configPath);
    } catch (error) {
        throw new Error(
            `Refusing to overwrite ${configPath}: existing file could not be parsed (${error}). ` +
                "Fix it manually, then retry.",
        );
    }
}

function mergeUnique(base: string[], extra: string[] | undefined): string[] {
    if (extra === undefined) return [...base];
    return [...new Set([...base, ...extra])];
}

function isInsideProject(cwd: string, entry: string): boolean {
    const absolute = resolve(cwd, entry.replace(/^~(?=$|\/)/, homedir()));
    const rel = relative(cwd, absolute);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function projectFilesystem(file: FilesystemFile | undefined, cwd: string, warnings: string[]): FilesystemFile {
    if (!file) return {};
    const out: FilesystemFile = {};
    for (const key of ["allowRead", "denyRead", "allowWrite", "denyWrite"] as const) {
        const values = stringArray(file[key]);
        if (values === undefined) continue;
        out[key] = values.filter((entry) => {
            if (isInsideProject(cwd, entry)) return true;
            warnings.push(
                `Ignoring project-local ${key} entry "${entry}": project config may only reference paths inside the project.`,
            );
            return false;
        });
    }
    return out;
}

/**
 * Merge defaults, global config, and (trusted) project config.
 *
 * Global-only fields are read exclusively from the global layer: `enabled`,
 * `network`, `environment`, `sandboxUserShell`, `enableAccessRequestTool`.
 * Project filesystem entries are constrained to the project tree.
 */
export function mergeConfigLayers(
    defaults: SandboxConfig,
    globalConfig: ConfigFile,
    projectConfig: ConfigFile,
    cwd: string = process.cwd(),
    options: { projectTrusted?: boolean } = {},
): LoadedConfig {
    const warnings: string[] = [];
    const projectTrusted = options.projectTrusted ?? true;
    const project = projectTrusted ? projectConfig : {};
    const globalNetwork = isRecord(globalConfig.network) ? (globalConfig.network as NetworkFile) : {};
    const projectFs = projectFilesystem(
        isRecord(project.filesystem) ? (project.filesystem as FilesystemFile) : undefined,
        cwd,
        warnings,
    );
    const globalFs = isRecord(globalConfig.filesystem) ? (globalConfig.filesystem as FilesystemFile) : {};

    const allowRead = mergeUnique(
        mergeUnique(defaults.filesystem.allowRead, stringArray(globalFs.allowRead)),
        projectFs.allowRead,
    );
    const allowWrite = mergeUnique(
        mergeUnique(defaults.filesystem.allowWrite, stringArray(globalFs.allowWrite)),
        projectFs.allowWrite,
    );

    // Built-in secret globs are always present; configured deny lists only add.
    const denyRead = [
        ...new Set([
            ...defaults.filesystem.denyRead,
            ...(stringArray(globalFs.denyRead) ?? []),
            ...(projectFs.denyRead ?? []),
            ...BUILTIN_DENY_READ_GLOBS,
        ]),
    ];
    const denyWrite = [
        ...new Set([
            ...defaults.filesystem.denyWrite,
            ...(stringArray(globalFs.denyWrite) ?? []),
            ...(projectFs.denyWrite ?? []),
            ...BUILTIN_DENY_READ_GLOBS,
        ]),
    ];

    const config: SandboxConfig = {
        enabled: typeof globalConfig.enabled === "boolean" ? globalConfig.enabled : defaults.enabled,
        promptTimeoutSeconds: numberInRange(
            globalConfig.promptTimeoutSeconds,
            0,
            24 * 60 * 60,
            defaults.promptTimeoutSeconds,
        ),
        sandboxUserShell:
            typeof globalConfig.sandboxUserShell === "boolean"
                ? globalConfig.sandboxUserShell
                : defaults.sandboxUserShell,
        enableAccessRequestTool:
            typeof globalConfig.enableAccessRequestTool === "boolean"
                ? globalConfig.enableAccessRequestTool
                : defaults.enableAccessRequestTool,
        environment: {
            ...defaults.environment,
            ...(stringRecord(globalConfig.environment) ?? {}),
        },
        network: {
            allowedDomains: mergeUnique(defaults.network.allowedDomains, stringArray(globalNetwork.allowedDomains)),
            deniedDomains: mergeUnique(defaults.network.deniedDomains, stringArray(globalNetwork.deniedDomains)),
            allowBashNetwork:
                typeof globalNetwork.allowBashNetwork === "boolean"
                    ? globalNetwork.allowBashNetwork
                    : defaults.network.allowBashNetwork,
            torSocksEndpoint:
                typeof globalNetwork.torSocksEndpoint === "string"
                    ? globalNetwork.torSocksEndpoint
                    : process.env.SANDBOX_TOR_SOCKS_ENDPOINT,
        },
        filesystem: {
            allowRead,
            denyRead,
            allowWrite,
            denyWrite,
        },
    };

    if (config.network.allowedDomains.includes("*")) {
        warnings.push('network.allowedDomains contains "*": per-domain prompts are disabled.');
    }
    if (config.network.allowBashNetwork) {
        warnings.push(
            "network.allowBashNetwork is enabled: sandboxed bash can reach allowed domains " +
                "through the network proxy. Only literal URL hosts can be prompted for.",
        );
    }

    return { config, warnings };
}

export function getConfigPaths(cwd: string, agentDir: string, configDirName: string = ".pi"): ConfigPaths {
    return {
        globalPath: join(agentDir, "sandbox.json"),
        projectPath: join(cwd, configDirName, "sandbox.json"),
    };
}

export function loadSandboxConfig(
    cwd: string,
    agentDir: string,
    projectTrusted: boolean = true,
    configDirName: string = ".pi",
): LoadedConfig {
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);
    const { globalPath, projectPath } = getConfigPaths(cwd, agentDir, configDirName);
    const globalConfig = readJsonConfig(globalPath, warn);
    const projectConfig = projectTrusted ? readJsonConfig(projectPath, warn) : {};
    if (!projectTrusted && existsSync(projectPath)) {
        warn(
            `Ignoring project config ${projectPath} because the project is not trusted. ` +
                "Run pi with --approve (or trust the project) to load it.",
        );
    }
    const merged = mergeConfigLayers(DEFAULT_CONFIG, globalConfig, projectConfig, cwd, {
        projectTrusted,
    });
    return { config: merged.config, warnings: [...warnings, ...merged.warnings] };
}

function writeConfigFile(configPath: string, config: ConfigFile): void {
    mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
    writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", {
        encoding: "utf8",
        mode: 0o600,
    });
}

export type GrantKind = "domain" | "read" | "write";

function addToConfigArray(configPath: string, kind: GrantKind, value: string): void {
    const config = readConfigForWrite(configPath);
    if (kind === "domain") {
        const network = isRecord(config.network) ? config.network : {};
        const existing = stringArray(network.allowedDomains) ?? [];
        if (!existing.includes(value)) {
            config.network = { ...network, allowedDomains: [...existing, value] };
            writeConfigFile(configPath, config);
        }
        return;
    }
    const filesystem = isRecord(config.filesystem) ? config.filesystem : {};
    const key = kind === "read" ? "allowRead" : "allowWrite";
    const existing = stringArray(filesystem[key]) ?? [];
    if (!existing.includes(value)) {
        config.filesystem = { ...filesystem, [key]: [...existing, value] };
        writeConfigFile(configPath, config);
    }
}

export function addDomainToConfig(configPath: string, domain: string): void {
    addToConfigArray(configPath, "domain", domain);
}

export function addReadPathToConfig(configPath: string, pathToAdd: string): void {
    addToConfigArray(configPath, "read", pathToAdd);
}

export function addWritePathToConfig(configPath: string, pathToAdd: string): void {
    addToConfigArray(configPath, "write", pathToAdd);
}

/** Merge session-only grants into an already-loaded config for display. */
export function withSessionAllowances(
    config: SandboxConfig,
    allowances: { domains: string[]; readPaths: string[]; writePaths: string[] },
): SandboxConfig {
    return {
        ...config,
        network: {
            ...config.network,
            allowedDomains: [...new Set([...config.network.allowedDomains, ...allowances.domains])],
        },
        filesystem: {
            ...config.filesystem,
            allowRead: [
                ...new Set([...config.filesystem.allowRead, ...allowances.readPaths, ...allowances.writePaths]),
            ],
            allowWrite: [...new Set([...config.filesystem.allowWrite, ...allowances.writePaths])],
        },
    };
}
