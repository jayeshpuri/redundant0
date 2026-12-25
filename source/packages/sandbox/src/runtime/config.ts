import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { SandboxRuntimeConfig } from "@carderne/sandbox-runtime";

import type { SandboxConfig } from "../config.ts";
import {
    BUILTIN_DENY_READ_GLOBS,
    builtinDenyReadPaths,
    canonicalizePath,
    collectDeniedFiles,
    expandPath,
    isBuiltinDeniedPath,
    isProjectDir,
} from "../policy.ts";

const SANDBOX_TMPDIR = "/tmp/agents";
const SANDBOX_HOME = join(SANDBOX_TMPDIR, "home");
const MAX_SCAN_FILES = 1024;
const MAX_SCAN_DEPTH = 10;

function hasGlob(pattern: string): boolean {
    return pattern.includes("*") || pattern.includes("?");
}

function unique(values: string[]): string[] {
    return [...new Set(values)];
}

/**
 * Paths the runtime itself needs to read inside the sandbox.
 *
 * On Linux the runtime runs its bundled `apply-seccomp` helper inside the
 * sandbox, so the deny-read home roots would otherwise make it unreadable
 * and every command would fail with exit 127.
 */
export function runtimeSupportPaths(platform = process.platform): string[] {
    // Only Linux runs the bundled apply-seccomp helper inside the sandbox.
    if (platform !== "linux") return [];
    try {
        const entry = fileURLToPath(import.meta.resolve("@carderne/sandbox-runtime"));
        const vendorDir = join(dirname(entry), "..", "vendor", "seccomp");
        return existsSync(vendorDir) ? [vendorDir] : [];
    } catch {
        return [];
    }
}

/**
 * Detect a moved or partially installed runtime before a command fails with a
 * bare `exit 127`. Linux runs the bundled seccomp helper from the package
 * directory, so that directory must still exist when a command starts.
 */
export function runtimeInstallProblem(platform = process.platform): string | undefined {
    if (platform !== "linux") return undefined;
    let entry: string;
    try {
        entry = fileURLToPath(import.meta.resolve("@carderne/sandbox-runtime"));
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    if (!existsSync(entry)) {
        return `@carderne/sandbox-runtime is missing at ${entry}`;
    }
    const helper = join(dirname(entry), "..", "vendor", "seccomp", "x64", "apply-seccomp");
    if (!existsSync(helper)) {
        return `the seccomp helper is missing at ${helper}`;
    }
    return undefined;
}

function absoluteEntry(entry: string, cwd: string): string {
    return hasGlob(entry) ? expandPath(entry, cwd) : canonicalizePath(entry, cwd);
}

/**
 * Expand deny globs into concrete paths. The runtime cannot express glob
 * denies on Linux, so `.env`, `*.key` and similar patterns are resolved here.
 */
function findForbiddenFiles(config: SandboxConfig, cwd: string, onWarning?: (message: string) => void): string[] {
    // Pi started in the home directory has no project tree to scan (isProjectDir).
    const roots = new Set<string>(isProjectDir(cwd) ? [cwd] : []);
    for (const entry of [...config.filesystem.allowRead, ...config.filesystem.allowWrite]) {
        if (!hasGlob(entry)) roots.add(expandPath(entry, cwd));
    }
    const patterns = unique([
        ...config.filesystem.denyRead,
        ...config.filesystem.denyWrite,
        ...BUILTIN_DENY_READ_GLOBS,
    ]);
    return collectDeniedFiles([...roots], patterns, {
        maxFiles: MAX_SCAN_FILES,
        maxDepth: MAX_SCAN_DEPTH,
        onWarning,
    });
}

/**
 * Translate the extension config into a sandbox-runtime config.
 *
 * Read restrictions use the runtime's deny-then-allow model:
 * - home directories are denied, so only explicit allowRead paths (the
 *   project) and system paths remain readable
 * - secret files are denied by exact path, which survives a broader allowRead
 */
export function buildRuntimeConfig(
    config: SandboxConfig,
    cwd: string,
    platform = process.platform,
    onWarning?: (message: string) => void,
    torProxyUrl?: string,
): SandboxRuntimeConfig {
    if (config.network.torSocksEndpoint && !torProxyUrl) {
        throw new Error("Tor is configured but its local proxy is unavailable");
    }
    const isWindows = platform === "win32";
    const forbidden = findForbiddenFiles(config, cwd, onWarning);

    // On Windows the sandbox account already has no rights on the user's home
    // (NTFS ACLs), so denying C:\Users is unnecessary and could conflict with
    // the project allow ACE.
    const denyHomeRoots = isWindows
        ? []
        : ["/home", "/Users", "/root", "/var/root", homedir()].filter(
              (path) => path !== "/" && basename(path) !== "" && existsSync(path),
          );

    const mapEntries = (entries: string[]): string[] =>
        entries
            // Windows children get an isolated srt-sandbox profile with its own
            // writable temp; granting the real user's C:\tmp is unnecessary.
            .filter((entry) => !(isWindows && entry.replace(/\\/g, "/") === "/tmp"))
            .map((entry) => absoluteEntry(entry, cwd));

    const configuredDenyRead = config.filesystem.denyRead
        .filter((entry) => !hasGlob(entry))
        .map((entry) => absoluteEntry(entry, cwd));
    const configuredDenyWrite = config.filesystem.denyWrite
        .filter((entry) => !hasGlob(entry))
        .map((entry) => absoluteEntry(entry, cwd));

    // bubblewrap cannot mask a path whose parent has not been mounted: a fresh
    // ~/.pi/agent without ~/.pi/wallet otherwise makes every command fail.
    // The policy still hard-denies future wallet paths; the home root is
    // masked at runtime even if the wallet directory appears after startup.
    const denyRead = unique([...denyHomeRoots, ...builtinDenyReadPaths(), ...configuredDenyRead, ...forbidden]).filter(
        existsSync,
    );

    // Bash reads the whole project (builds, tests and git need it; it cannot
    // prompt per file like the read tool). Every hard-denied secret inside it is
    // masked by exact path through `forbidden`, which wins over this allow.
    // Started in the home directory (make demo), there is no project: the home
    // stays hidden and bash sees only the allow paths.
    const allowRead = unique([
        ...mapEntries(config.filesystem.allowRead),
        // Canonical, like every other entry: on macOS /var is a symlink to
        // /private/var, so the raw cwd would not match the sandbox's real path.
        ...(isProjectDir(cwd) ? [canonicalizePath(cwd)] : []),
        ...runtimeSupportPaths(platform),
    ]).filter((entry) => !isBuiltinDeniedPath(entry, cwd));

    const allowWrite = unique(mapEntries(config.filesystem.allowWrite)).filter(
        (entry) => !isBuiltinDeniedPath(entry, cwd),
    );

    const denyWrite = unique([
        ...denyHomeRoots,
        ...builtinDenyReadPaths(),
        ...configuredDenyWrite,
        ...forbidden,
    ]).filter(existsSync);

    const network = config.network.allowBashNetwork
        ? {
              allowedDomains: config.network.allowedDomains,
              deniedDomains: config.network.deniedDomains,
              strictAllowlist: true,
              ...(torProxyUrl ? { parentProxy: { http: torProxyUrl, https: torProxyUrl, noProxy: "" } } : {}),
          }
        : {
              // An empty allowlist means the proxy denies every request.
              allowedDomains: [],
              deniedDomains: [],
              strictAllowlist: true,
          };

    return {
        network,
        filesystem: {
            denyRead,
            allowRead,
            allowWrite,
            denyWrite,
        },
    };
}

/** Minimal environment for the sandboxed process. Host values are not forwarded. */
export function sandboxEnvironment(config: SandboxConfig, platform = process.platform): NodeJS.ProcessEnv {
    if (platform !== "win32") {
        try {
            mkdirSync(SANDBOX_HOME, { recursive: true, mode: 0o700 });
        } catch {
            // The runtime can still run; tools that need HOME may fail.
        }
    }
    const basePath = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
    return {
        PATH: platform === "darwin" ? `/opt/homebrew/bin:/opt/homebrew/sbin:${basePath}` : basePath,
        HOME: SANDBOX_HOME,
        TMPDIR: SANDBOX_TMPDIR,
        XDG_CONFIG_HOME: join(SANDBOX_HOME, ".config"),
        XDG_CACHE_HOME: join(SANDBOX_HOME, ".cache"),
        XDG_DATA_HOME: join(SANDBOX_HOME, ".local", "share"),
        LANG: "C.UTF-8",
        ...config.environment,
    };
}
