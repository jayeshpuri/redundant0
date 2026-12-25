/**
 * Pure policy helpers for the sandbox.
 *
 * This module deliberately has no dependency on pi so it can be unit tested
 * and reused by the sandbox runtime policy translation.
 */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";

export type PolicyAction = "allow" | "deny" | "prompt";

export interface PolicyDecision {
    action: PolicyAction;
    reason?: string;
}

/**
 * Paths that are never readable or writable from the sandbox, regardless of
 * configuration. A project-local config cannot remove these.
 */
export function builtinDenyReadPaths(): string[] {
    const home = homedir();
    const paths = [
        // Generic credentials and key material. Add project-specific paths in the
        // global config; these cannot be removed by a repository.
        join(home, ".ssh"),
        join(home, ".gnupg"),
        join(home, ".aws"),
        join(home, ".azure"),
        join(home, ".kube"),
        join(home, ".docker", "config.json"),
        join(home, ".config", "gh"),
        join(home, ".config", "gh", "hosts.yml"),
        join(home, ".netrc"),
        join(home, ".npmrc"),
        join(home, ".pypirc"),
        // Git and shell history often carry tokens or pasted secrets.
        join(home, ".git-credentials"),
        join(home, ".gitconfig"),
        join(home, ".bash_history"),
        join(home, ".zsh_history"),
        join(home, ".history"),
        join(home, ".sh_history"),
        join(home, ".local", "share", "fish", "fish_history"),
        // Wallet/keystore directories. Keystore files are often named UTC--*, not
        // *.key, so they need explicit paths or globs.
        join(home, ".ethereum"),
        join(home, ".foundry"),
        join(home, ".bitcoin"),
        join(home, ".electrum"),
        join(home, ".monero"),
        join(home, ".zcash"),
        join(home, ".litecoin"),
        join(home, ".dogecoin"),
        join(home, ".password-store"),
        // Cloud and secret-manager state.
        join(home, ".config", "gcloud"),
        join(home, ".config", "solana"),
        join(home, ".config", "keepassxc"),
        join(home, ".local", "share", "keyrings"),
        join(home, ".vault-token"),
        // Wallet signing material and append-only records. The wallet MCP server
        // runs outside the sandbox; model tool calls must never read or write them.
        // Everything, signer data included (~/.pi/wallet/signer), is under here.
        join(home, ".pi", "wallet"),
        // Older layouts, still denied in case they were not migrated (--no-migrate).
        join(home, ".pi", "wallet-signer"),
        join(home, ".pi", "wallet-sepolia"),
        join(home, ".pi", "wallet-signer-sepolia"),
        join(home, ".pi", "contactbook"),
        join(home, ".pi", "wallet", "key"),
        join(home, ".pi", "wallet", "policy.key"),
        join(home, ".pi", "wallet", "policy.json"),
        join(home, ".pi", "wallet", "networks.json"),
        join(home, ".pi", "wallet", "ledger.jsonl"),
        join(home, ".pi", "wallet", "audit.jsonl"),
        // Pi's own credentials (model provider keys and OAuth tokens: OpenRouter,
        // Anthropic, zkAPI) and saved session transcripts. The agent never needs
        // either; an E2E ablation run caught a model `cat`-ing auth.json into its
        // own context, which sends every provider key to the model provider.
        ...piAgentSecrets(join(home, ".pi", "agent")),
    ];
    const agentDir = process.env.PI_CODING_AGENT_DIR?.trim();
    if (agentDir) paths.push(...piAgentSecrets(agentDir.replace(/^~(?=$|\/)/, home)));
    // A project-local demo or custom wallet lives wherever the env points. Deny
    // the resolved directory and every configured file, including a bare `key`.
    // Matched by pattern, not a fixed list, so a new secret file variable (signer
    // passphrase, keystore password, approval-bridge token, outflow ledger) is
    // covered the day it is added.
    for (const [name, raw] of Object.entries(process.env)) {
        if (!isWalletPathEnv(name)) continue;
        const value = raw?.trim();
        if (value) paths.push(value.replace(/^~(?=$|\/)/, home));
    }
    paths.push(...operatorDenyPaths());
    return paths;
}

/**
 * Extra hard denies set by whoever starts Pi (`SANDBOX_DENY_PATHS`, absolute
 * paths separated by the platform's path delimiter). Like the list above, they
 * only add restrictions, no prompt can override them, and a repository cannot
 * set them: Pi's environment is the host's. The E2E harness uses this to seal
 * test sessions off from the repo checkout and from scratch copies of it.
 */
export function operatorDenyPaths(env: NodeJS.ProcessEnv = process.env): string[] {
    return (env.SANDBOX_DENY_PATHS ?? "")
        .split(delimiter)
        .map((entry) => entry.trim())
        .filter((entry) => entry && isAbsolute(entry));
}

/** Secret files inside a Pi agent directory (`~/.pi/agent` or `PI_CODING_AGENT_DIR`). */
function piAgentSecrets(dir: string): string[] {
    return [join(dir, "auth.json"), join(dir, "sessions")];
}

/** Wallet/contact-book env variables that name a file or directory. */
export function isWalletPathEnv(name: string): boolean {
    return /^(?:WALLET|CONTACTBOOK)_(?:[A-Z0-9]+_)*(?:FILE|DIR|BRIDGE)$/.test(name);
}

/** Glob patterns for secrets, keys and environment files. */
export const BUILTIN_DENY_READ_GLOBS = [
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/*.p12",
    "**/*.pfx",
    "**/id_rsa",
    "**/id_ed25519",
    "**/id_ecdsa",
    "**/.secret",
    "**/credentials",
    "**/credentials.json",
    ".git-credentials",
    ".gitconfig",
    "*.keystore",
    "UTC--*",
    "wallet.dat",
    "**/policy.key",
    "**/ledger.jsonl",
    "**/audit.jsonl",
    // Project-local wallet directories (demo or custom). A bare `key` file is the
    // wallet private key and is not matched by `**/*.key`.
    "**/.demo/wallet/**",
    "**/wallet/key",
    // Signer auto-unlock passphrases, and the retired fork demo's signer state
    // (.demo/ next to the project) that may still be on disk.
    "**/*.passphrase",
    "**/.demo/**/passphrase",
    "**/.demo/signer/**",
    "**/.demo/signer.*/**",
    "**/.demo/private/**",
    // Archived fork-demo state (.demo.bak.<stamp>) has the same layout; its
    // wallet key, passphrases and signer state are just as secret.
    "**/.demo.bak.*/wallet/**",
    "**/.demo.bak.*/**/passphrase",
    "**/.demo.bak.*/signer/**",
    "**/.demo.bak.*/signer.*/**",
    "**/.demo.bak.*/private/**",
    // The fork demo's test accounts (private keys) and the wallet's own
    // recovery phrase, keystore and signer database, wherever they end up.
    "**/.demo/accounts.json",
    "**/.demo.bak.*/accounts.json",
    // Bare file names match in any directory, inside or outside the project.
    "RECOVERY-PHRASE.txt",
    "keystore.json",
    "signer.db",
    "signer.db-*",
];

/** True when a path is part of the built-in, non-overridable deny set. */
export function isBuiltinDeniedPath(filePath: string, baseCwd: string = process.cwd()): boolean {
    return (
        matchesPattern(filePath, builtinDenyReadPaths(), baseCwd) ||
        matchesPattern(filePath, BUILTIN_DENY_READ_GLOBS, baseCwd)
    );
}

export function expandPath(filePath: string, baseCwd: string = process.cwd()): string {
    const expanded = filePath.replace(/^~(?=$|\/)/, homedir());
    return resolve(baseCwd, expanded);
}

export function canonicalizePath(filePath: string, baseCwd: string = process.cwd()): string {
    const absolutePath = expandPath(filePath, baseCwd);
    try {
        return realpathSync.native(absolutePath);
    } catch {
        const tail: string[] = [];
        let probe = absolutePath;
        while (!existsSync(probe)) {
            const parent = dirname(probe);
            if (parent === probe) return absolutePath;
            tail.unshift(basename(probe));
            probe = parent;
        }
        try {
            return resolve(realpathSync.native(probe), ...tail);
        } catch {
            return absolutePath;
        }
    }
}

function escapeRegExp(value: string): string {
    return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether `cwd` can be treated as a project whose whole tree bash may read.
 * Not the home directory or any directory containing it (`/`, `/home`): Pi
 * started in `~` (as `make demo` does) would otherwise open every file in
 * the home to bash, minus only the built-in secret list.
 */
export function isProjectDir(cwd: string): boolean {
    const dir = canonicalizePath(cwd, cwd);
    const home = canonicalizePath(homedir(), cwd);
    const rel = relative(dir, home);
    return !(rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)));
}

/** Convert a glob to a regular expression. `**` crosses separators. */
export function globToRegExp(glob: string): RegExp {
    let out = "^";
    for (let index = 0; index < glob.length; index += 1) {
        const char = glob[index]!;
        if (char === "*") {
            if (glob[index + 1] === "*") {
                index += 1;
                if (glob[index + 1] === "/") {
                    index += 1;
                    out += "(?:.*/)?";
                } else {
                    out += ".*";
                }
            } else {
                out += "[^/]*";
            }
        } else if (char === "?") {
            out += "[^/]";
        } else {
            out += escapeRegExp(char);
        }
    }
    return new RegExp(`${out}$`);
}

function hasGlob(pattern: string): boolean {
    return pattern.includes("*") || pattern.includes("?");
}

/**
 * Match `filePath` against a policy pattern list.
 *
 * - Patterns with a slash are resolved against `baseCwd` and may be globs.
 * - Bare patterns (`.env`, `*.key`) match the basename at any depth.
 * - Non-glob directory patterns also match descendants.
 */
export function matchesPattern(filePath: string, patterns: string[], baseCwd: string = process.cwd()): boolean {
    const absolutePath = canonicalizePath(filePath, baseCwd);
    const fileName = basename(absolutePath);

    return patterns.some((rawPattern) => {
        const pattern = rawPattern.trim();
        if (!pattern) return false;

        // "." / ".." / "~" are directories (the default allowRead is ["."]), not
        // file names: without this, nothing in the project matched and every read
        // inside the project prompted.
        const isPath = pattern === "." || pattern === ".." || pattern === "~" || pattern.includes("/");
        if (!isPath) {
            if (hasGlob(pattern)) return globToRegExp(pattern).test(fileName);
            return fileName === pattern;
        }

        const absolutePattern = expandPath(pattern, baseCwd);
        if (hasGlob(pattern)) {
            return globToRegExp(canonicalizePath(absolutePattern, baseCwd)).test(absolutePath);
        }
        const canonicalPattern = canonicalizePath(absolutePattern, baseCwd);
        const separator = canonicalPattern.endsWith("/") ? "" : "/";
        return absolutePath === canonicalPattern || absolutePath.startsWith(canonicalPattern + separator);
    });
}

export function decideRead(
    filePath: string,
    options: {
        allowRead: string[];
        allowWrite: string[];
        denyRead: string[];
        baseCwd?: string;
    },
): PolicyDecision {
    const baseCwd = options.baseCwd ?? process.cwd();
    if (isBuiltinDeniedPath(filePath, baseCwd)) {
        return { action: "deny", reason: "path is protected by the built-in deny list" };
    }
    if (matchesPattern(filePath, options.denyRead, baseCwd)) {
        return { action: "deny", reason: "path is in denyRead" };
    }
    if (matchesPattern(filePath, options.allowRead, baseCwd) || matchesPattern(filePath, options.allowWrite, baseCwd)) {
        return { action: "allow" };
    }
    return { action: "prompt", reason: "path is not in allowRead" };
}

export function decideWrite(
    filePath: string,
    options: {
        allowWrite: string[];
        denyRead: string[];
        denyWrite: string[];
        baseCwd?: string;
    },
): PolicyDecision {
    const baseCwd = options.baseCwd ?? process.cwd();
    if (isBuiltinDeniedPath(filePath, baseCwd)) {
        return { action: "deny", reason: "path is protected by the built-in deny list" };
    }
    if (matchesPattern(filePath, options.denyRead, baseCwd)) {
        return { action: "deny", reason: "path is in denyRead, so it cannot be written" };
    }
    if (matchesPattern(filePath, options.denyWrite, baseCwd)) {
        return { action: "deny", reason: "path is in denyWrite" };
    }
    if (matchesPattern(filePath, options.allowWrite, baseCwd)) {
        return { action: "allow" };
    }
    return { action: "prompt", reason: "path is not in allowWrite" };
}

export function domainMatchesPattern(domain: string, pattern: string): boolean {
    const host = domain.toLowerCase();
    const rule = pattern.toLowerCase();
    if (rule === "*") return true;
    if (rule.startsWith("*.")) {
        const base = rule.slice(2);
        return host === base || host.endsWith(`.${base}`);
    }
    return host === rule;
}

export function domainIsAllowed(domain: string, allowedDomains: string[]): boolean {
    return allowedDomains.some((pattern) => domainMatchesPattern(domain, pattern));
}

export function allowsAllDomains(allowedDomains: string[]): boolean {
    return allowedDomains.includes("*");
}

/** Extract literal URL and scp-style hosts from a shell command. Expansions are skipped. */
export function extractDomainsFromCommand(command: string): string[] {
    const urlRegex = /(?:https?|ssh|git|ftp|ftps|rsync):\/\/(?:[^\s/?#@]*@)?([a-z0-9.-]+)(?![\w$%{.-])/gi;
    const domains = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = urlRegex.exec(command)) !== null) {
        const host = match[1]!.toLowerCase().replace(/\.+$/, "");
        if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) domains.add(host);
    }
    return [...domains];
}

/** Commands whose arguments commonly contain a bare hostname (no scheme). */
const NETWORK_TOOLS = new Set([
    "curl",
    "wget",
    "http",
    "https",
    "xh",
    "aria2c",
    "ftp",
    "sftp",
    "ssh",
    "scp",
    "rsync",
    "nc",
    "netcat",
    "ncat",
    "telnet",
    "ping",
    "ping6",
    "dig",
    "host",
    "nslookup",
    "whois",
    "grpcurl",
    "websocat",
    "openssl",
]);

/** Keep bare-host detection conservative so filenames do not look like hosts. */
const COMMON_TLDS = new Set([
    "com",
    "org",
    "net",
    "edu",
    "gov",
    "mil",
    "int",
    "io",
    "dev",
    "app",
    "ai",
    "co",
    "uk",
    "de",
    "fr",
    "eu",
    "us",
    "ca",
    "au",
    "in",
    "jp",
    "cn",
    "ru",
    "br",
    "nl",
    "se",
    "no",
    "fi",
    "dk",
    "pl",
    "ch",
    "at",
    "be",
    "es",
    "it",
    "pt",
    "gr",
    "tr",
    "kr",
    "sg",
    "hk",
    "tw",
    "nz",
    "za",
    "me",
    "tv",
    "cc",
    "xyz",
    "info",
    "biz",
    "cloud",
    "tech",
    "store",
    "online",
    "site",
    "sh",
    "so",
    "ly",
    "to",
    "gg",
    "is",
    "ee",
    "lv",
    "lt",
    "cz",
    "sk",
    "hu",
    "ro",
    "bg",
    "hr",
    "si",
    "rs",
    "ua",
    "by",
    "kz",
    "md",
    "ge",
    "am",
    "az",
    "il",
    "sa",
    "ae",
    "qa",
    "kw",
    "eg",
    "ma",
    "ng",
    "ke",
    "gh",
    "id",
    "my",
    "ph",
    "th",
    "vn",
    "ar",
    "cl",
    "mx",
    "pe",
    "uy",
    "ve",
    "ec",
    "bo",
    "py",
    "cr",
    "pa",
    "do",
    "gt",
    "sv",
    "hn",
    "ni",
    "pr",
    "tt",
    "jm",
    "bs",
    "bb",
    "bm",
    "ky",
    "vg",
    "ws",
    "fm",
    "museum",
    "aero",
    "coop",
    "pro",
    "travel",
    "jobs",
    "mobi",
    "asia",
    "cat",
    "tel",
]);

function normalizeHostToken(token: string): string | undefined {
    let value = token.trim().replace(/^['"`]+|['"`]+$/g, "");
    if (!value || value.startsWith("-") || value.includes("$")) return undefined;

    // Drop a trailing path (`host/path`, `host:/path`).
    const slash = value.indexOf("/");
    if (slash === 0) return undefined;
    if (slash > 0) value = value.slice(0, slash);

    // Drop `user@` (ssh/scp style).
    const at = value.lastIndexOf("@");
    if (at >= 0) value = value.slice(at + 1);

    // Drop `:port`.
    const colon = value.indexOf(":");
    if (colon > 0) {
        const after = value.slice(colon + 1);
        if (after === "" || /^\d+$/.test(after)) value = value.slice(0, colon);
    }
    if (!value) return undefined;

    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return value;
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(value)) return undefined;
    const tld = value.slice(value.lastIndexOf(".") + 1).toLowerCase();
    return COMMON_TLDS.has(tld) ? value.toLowerCase() : undefined;
}

/**
 * Extract hosts a command is likely to contact.
 *
 * Literal URLs always work. Bare hostnames are only considered for common
 * network tools, so `git add package.json` does not prompt for `package.json`.
 */
export function extractCommandHosts(command: string): string[] {
    const hosts = new Set<string>(extractDomainsFromCommand(command));

    // scp/git SSH remotes: `user@host:path` (the colon distinguishes these from
    // email addresses).
    const scpRegex = /\b[a-z0-9._-]+@([a-z0-9.-]+\.[a-z]{2,}):/gi;
    let scpMatch: RegExpExecArray | null;
    while ((scpMatch = scpRegex.exec(command)) !== null) {
        const host = scpMatch[1]!.toLowerCase();
        const tld = host.slice(host.lastIndexOf(".") + 1);
        if (COMMON_TLDS.has(tld)) hosts.add(host);
    }

    for (const segment of command.split(/[\n;|&]+/)) {
        const tokens = segment.trim().split(/\s+/).filter(Boolean);
        if (tokens.length === 0) continue;

        let index = 0;
        while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index]!)) index += 1;
        while (index < tokens.length && /^(sudo|doas|env)$/i.test(tokens[index]!)) index += 1;
        const executable = tokens[index];
        if (executable === undefined) continue;
        const name = executable
            .replace(/^['"`]+|['"`]+$/g, "")
            .split("/")
            .pop()!
            .toLowerCase();
        if (!NETWORK_TOOLS.has(name)) continue;

        for (const token of tokens.slice(index + 1)) {
            const host = normalizeHostToken(token);
            if (host !== undefined) hosts.add(host);
        }
    }
    return [...hosts];
}

/**
 * Find files matching deny globs under the given roots. The sandbox runtime
 * cannot express glob denies on Linux, so these are expanded to concrete
 * paths that are then denied explicitly. The walk is bounded and does not
 * follow symlinks.
 */
export function collectDeniedFiles(
    roots: string[],
    patterns: string[],
    options: {
        maxFiles?: number;
        maxDepth?: number;
        onWarning?: (message: string) => void;
    } = {},
): string[] {
    const maxFiles = options.maxFiles ?? 512;
    const maxDepth = options.maxDepth ?? 8;
    const skipNames = new Set([".git", "node_modules", ".cache", "target"]);
    const found = new Set<string>();
    let visited = 0;
    let truncated = false;

    // Project-relative globs ("**/.demo/wallet/**") are matched against the
    // scan root, the same base the file tools use. Matching against each file's
    // own directory made every multi-segment glob miss files below the root.
    const visit = (dir: string, depth: number, root: string): void => {
        if (visited >= maxFiles || found.size >= maxFiles || depth > maxDepth) {
            truncated = true;
            return;
        }
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            // Bound the number of entries examined, not just the number of matches.
            // Otherwise a huge tree (for example a home directory) is walked in full
            // even when almost nothing matches.
            if (visited >= maxFiles || found.size >= maxFiles) {
                truncated = true;
                return;
            }
            visited += 1;
            const full = join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                if (skipNames.has(entry.name)) continue;
                visit(full, depth + 1, root);
            } else if (entry.isFile()) {
                if (matchesPattern(full, patterns, root)) found.add(canonicalizePath(full));
            }
        }
    };

    for (const root of roots) {
        const absoluteRoot = canonicalizePath(root);
        try {
            if (!statSync(absoluteRoot).isDirectory()) continue;
        } catch {
            continue;
        }
        // Each root gets its own entry budget. Otherwise a huge first root (for
        // example the project cwd) can consume the whole scan and leave later
        // allow paths unchecked.
        visited = 0;
        truncated = false;
        visit(absoluteRoot, 0, absoluteRoot);
        if (truncated) {
            options.onWarning?.(
                `Deny-glob scan under "${absoluteRoot}" stopped at the ${maxFiles}-entry/` +
                    `${maxDepth}-depth budget. A matching secret file may be outside the ` +
                    "expanded runtime deny list; narrow allowRead or add an exact deny path.",
            );
        }
    }
    return [...found];
}
