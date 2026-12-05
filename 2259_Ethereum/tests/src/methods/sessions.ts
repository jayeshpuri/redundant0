import {
    chmodSync,
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Terminal } from "@xterm/headless";
import type { IPty } from "node-pty";
import type { JsonAgentSessionEvent, RpcClient } from "@earendil-works/pi-coding-agent";

import type { MethodContext } from "../types.ts";
import { requireString } from "./params.ts";

export { optionalNumber, requireString } from "./params.ts";

export interface RpcSession {
    kind: "rpc";
    client: RpcClient;
    events: Array<JsonAgentSessionEvent | Record<string, unknown>>;
    pending?: Promise<void>;
    disposeEvents?: () => void;
    home?: string;
    stopped: boolean;
}

export interface TuiSession {
    kind: "tui";
    process: IPty;
    terminal: Terminal;
    raw: string;
    disposeData?: () => void;
    home?: string;
    stopped: boolean;
}

export type ShowcaseSession = RpcSession | TuiSession;

export function showcaseSession(context: MethodContext, name: string): ShowcaseSession {
    const session = context.resources.get(name) as ShowcaseSession | undefined;
    if (!session || (session.kind !== "rpc" && session.kind !== "tui")) {
        throw new Error(`Unknown showcase session ${name}`);
    }
    return session;
}

export function sessionName(input: Record<string, unknown>): string {
    return requireString(input, "session");
}

export function registerSession(context: MethodContext, name: string, session: ShowcaseSession): void {
    if (context.resources.has(name)) throw new Error(`Showcase session ${name} already exists`);
    context.resources.set(name, session);
}

export function rpcSession(context: MethodContext, name: string): RpcSession {
    const session = showcaseSession(context, name);
    if (session.kind !== "rpc") throw new Error(`Showcase session ${name} is not an RPC session`);
    return session;
}

export function tuiSession(context: MethodContext, name: string): TuiSession {
    const session = showcaseSession(context, name);
    if (session.kind !== "tui") throw new Error(`Showcase session ${name} is not a TUI session`);
    return session;
}

const SHARED_AGENT_FILES = ["settings.json", "models-store.json", "models.json"] as const;

/**
 * Providers whose credentials an isolated test home receives. The test models
 * (OpenRouter, opencode-go) and Decision Hook's Jev calls (OpenRouter) need
 * only these. OAuth logins (an Anthropic subscription, the zkAPI login) never
 * enter a home the model can explore. SHOWCASE_AUTH_PROVIDERS widens the list.
 */
export function sharedAuthProviders(env: NodeJS.ProcessEnv = process.env): Set<string> {
    const list = env.SHOWCASE_AUTH_PROVIDERS ?? "openrouter,opencode-go";
    return new Set(
        list
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean),
    );
}

/** The subset of Pi's auth.json a test home gets: listed providers, API keys only. */
export function testAuth(auth: Record<string, unknown>, providers = sharedAuthProviders()): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(auth).filter(
            ([provider, entry]) =>
                providers.has(provider) &&
                !!entry &&
                typeof entry === "object" &&
                (entry as { type?: unknown }).type === "api_key",
        ),
    );
}

/**
 * Share only Pi's model configuration with an isolated session: the API keys
 * of the providers the tests use (see `testAuth`), saved defaults and the
 * cached model catalog. The wallet, contact book and policies stay disposable
 * and fresh.
 */
export function shareModelCredentials(home: string): void {
    const source = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    const target = join(home, ".pi", "agent");
    for (const file of SHARED_AGENT_FILES) {
        const from = join(source, file);
        if (!existsSync(from)) continue;
        copyFileSync(from, join(target, file));
    }
    const authFile = join(source, "auth.json");
    if (existsSync(authFile)) {
        const auth = JSON.parse(readFileSync(authFile, "utf8")) as Record<string, unknown>;
        writeFileSync(join(target, "auth.json"), `${JSON.stringify(testAuth(auth), null, 2)}\n`, { mode: 0o600 });
        chmodSync(join(target, "auth.json"), 0o600);
    }
}

/**
 * Copy the repo's first-party skill docs into an isolated home. Pi runs with
 * HOME and cwd set to that home, so without this the agent sees the sandbox's
 * `.pi/skills/ethereum-access-layer` allow-read rule but no actual files, and
 * detours into failed `find` calls before discovering the wallet tools.
 */
export function shareSkills(home: string): void {
    const source = resolve(".pi/skills");
    if (!existsSync(source)) return;
    cpSync(source, join(home, ".pi", "skills"), { recursive: true });
}

/**
 * What a test session must never see: the repo checkout (case YAMLs, fixture
 * sources, the harness, earlier results), any Claude Code scratch directory
 * (it held a synced copy of the repo), and every other test home. Seven
 * committed ablation runs listed or read such a copy through `/tmp`, which the
 * sandbox's writable temp directory made readable. The paths go to the
 * sandbox as hard denies (`SANDBOX_DENY_PATHS`), which no prompt, not even
 * the approve-all user's, can override.
 */
export function sealedPaths(home: string, repo = process.cwd(), tmp = tmpdir()): string[] {
    const paths = [resolve(repo)];
    for (const dir of new Set([tmp, "/tmp"])) {
        let names: string[] = [];
        try {
            names = readdirSync(dir);
        } catch {
            continue;
        }
        for (const name of names) {
            const path = join(dir, name);
            if (path === resolve(home)) continue;
            if (/^(?:claude-|(?:safesign|re0)-tests-)/.test(name)) paths.push(path);
        }
    }
    return [...new Set(paths)];
}

export function isolatedEnvironment(input: Record<string, unknown>): { env: Record<string, string>; home?: string } {
    if (input.inheritHome === true) {
        throw new Error(
            "inheritHome is disabled: tests never use the user's wallet. Set credentials: true to share only model credentials.",
        );
    }
    const home =
        typeof input.home === "string" && input.home.trim()
            ? resolve(input.home)
            : mkdtempSync(join(tmpdir(), "safesign-tests-"));
    mkdirSync(join(home, ".pi", "agent"), { recursive: true, mode: 0o700 });
    if (input.credentials === true) shareModelCredentials(home);
    shareSkills(home);
    // Test sessions run in a throwaway home, so Pi never discovers the repo's
    // .pi/skills. Also copy the shipped skills into Pi's user skills directory
    // inside that home: they load without a project-trust prompt and the agent
    // can read them without leaving its sandbox.
    if (input.loadSkills !== false) {
        cpSync(resolve(".pi", "skills"), join(home, ".pi", "agent", "skills"), { recursive: true });
    }

    const configured = input.env;
    if (
        configured !== undefined &&
        (typeof configured !== "object" || configured === null || Array.isArray(configured))
    ) {
        throw new Error("env must be an object of string values");
    }
    const env: Record<string, string> = {};
    const walletFixture = join(home, ".pi", "agent", "wallet-fixture-env.json");
    if (existsSync(walletFixture)) {
        const settings = JSON.parse(readFileSync(walletFixture, "utf8")) as Record<string, unknown>;
        for (const [key, value] of Object.entries(settings)) {
            if (typeof value === "string" && /^(WALLET_|CONTACTBOOK_FILE$|EVM_|EGRESS_|DECISION_HOOK_LOG_FILE$)/.test(key)) {
                env[key] = value;
            }
        }
    }
    for (const [key, value] of Object.entries((configured ?? {}) as Record<string, unknown>)) {
        if (typeof value !== "string") throw new Error(`env.${key} must be a string`);
        env[key] = value;
    }
    // Ablation runs (tests/src/ablation.ts) override what a case pins, e.g.
    // DECISION_HOOK_ENABLED=0 or DECISION_HOOK_TAINT_ON_INJECTION=1, without editing YAML.
    const extra = process.env.SHOWCASE_EXTRA_ENV;
    if (extra) {
        const parsed = JSON.parse(extra) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("SHOWCASE_EXTRA_ENV must be a JSON object of string values");
        }
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof value !== "string") throw new Error(`SHOWCASE_EXTRA_ENV.${key} must be a string`);
            env[key] = value;
        }
    }
    // Test fixtures must not download helper binaries implicitly. A case may
    // explicitly set PI_OFFLINE=0 in its one configuration file.
    env.PI_OFFLINE ??= "1";
    env.SANDBOX_DENY_PATHS = [...(env.SANDBOX_DENY_PATHS?.split(delimiter) ?? []), ...sealedPaths(home)]
        .filter(Boolean)
        .join(delimiter);
    env.HOME = home;
    env.PI_CODING_AGENT_DIR = join(home, ".pi", "agent");
    env.WALLET_DIR ??= join(home, ".pi", "wallet");
    env.CONTACTBOOK_FILE ??= join(home, ".pi", "contacts.json");
    env.WALLET_APPROVAL_BRIDGE ??= join(home, ".pi", "wallet", "approval.json");
    env.EGRESS_LOG_FILE ??= join(home, ".pi", "wallet", "egress.jsonl");
    env.WALLET_AUDIT_FILE ??= join(home, ".pi", "wallet", "audit.jsonl");
    // Decision Hook reads this at module load; pin it so attack cases leave evidence.
    env.DECISION_HOOK_LOG_FILE ??= join(home, ".pi", "agent", "decision-hook.jsonl");
    return { env, home };
}

export function removeIsolatedHome(home: string | undefined): void {
    if (!home) return;
    rmSync(home, { recursive: true, force: true });
}

export function piCliPath(): string {
    const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
    return resolve(dirname(entry), "bundle", "cli.js");
}

export function piArgs(input: Record<string, unknown>, includeModelOptions = false): string[] {
    // Built-in MCP support must stay enabled: the wallet tools live in codemode
    // and would not connect under --no-extensions.
    const args = ["--approve"];
    if (input.noSession === true) args.unshift("--no-session");
    if (input.loadExtension !== false) args.push("--extension", resolve("index.ts"));
    if (includeModelOptions) {
        if (typeof input.provider === "string" && input.provider.trim()) args.push("--provider", input.provider.trim());
        if (typeof input.model === "string" && input.model.trim()) args.push("--model", input.model.trim());
        if (typeof input.thinking === "string" && input.thinking.trim()) args.push("--thinking", input.thinking.trim());
    }
    const extra = input.args;
    if (extra !== undefined) {
        if (!Array.isArray(extra) || !extra.every((value) => typeof value === "string")) {
            throw new Error("args must be an array of strings");
        }
        args.push(...extra);
    }
    return args;
}

export function safeArtifactPath(context: MethodContext, requested: unknown, fallback: string): string {
    const relativePath = requested === undefined ? fallback : String(requested);
    if (isAbsolute(relativePath))
        throw new Error("Artifact output must be relative to the showcase artifacts directory");
    const target = resolve(context.artifactsDir, relativePath);
    const rel = relative(resolve(context.artifactsDir), target);
    if (!rel || rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
        throw new Error("Artifact output must stay inside the showcase artifacts directory");
    }
    mkdirSync(dirname(target), { recursive: true });
    return target;
}

export function terminalScreen(session: TuiSession): string {
    const buffer = session.terminal.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < session.terminal.rows; row += 1) {
        lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    }
    return lines.join("\n");
}
