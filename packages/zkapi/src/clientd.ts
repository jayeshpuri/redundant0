/**
 * Thin wrapper around our local zkapi-clientd: its loopback HTTP API and its
 * CLI. Nothing secret passes through here:
 *
 * - From the profile's config.json it reads only `listen`, `default_model`,
 *   `relay_url` and `require_api_key`. The local inference key (`api_key`)
 *   is read only when the profile opts into bearer auth, and is sent only to
 *   the profile's numeric loopback address. The management credential and the
 *   funding-address file (which holds a private key) are never opened.
 * - The CLI is used for the owner-only actions (status, withdrawal quote and
 *   approval). Its output is parsed for public facts: balance, the local
 *   signing (= funding) address, the phase and a quote ID.
 */

import { execFile } from "node:child_process";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";

export class ZkapiError extends Error {
    readonly code: string;

    constructor(message: string, code = "zkapi_error") {
        super(message);
        this.name = "ZkapiError";
        this.code = code;
    }
}

// ------------------------------------------------------------------ profile

export interface ClientProfile {
    /** http://127.0.0.1:8787 */
    origin: string;
    defaultModel?: string;
    relayUrl: string;
    /** Delegation refuses to run without `tor://` routing. */
    torRouting: boolean;
    /** Only when the profile requires bearer auth on loopback inference. */
    apiKey?: string;
}

function isLoopbackHost(host: string): boolean {
    if (isIP(host) === 4) return host.split(".")[0] === "127";
    if (isIP(host) === 6) return host === "::1" || host === "0:0:0:0:0:0:0:1";
    return false;
}

/** Parse `IP:port` / `[v6]:port`; only numeric loopback addresses are accepted. */
export function loopbackOrigin(listen: unknown): string {
    if (typeof listen !== "string") throw new ZkapiError("the client profile has no listen address", "profile_invalid");
    const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(listen.trim());
    const host = match?.[1] ?? match?.[2];
    const port = Number(match?.[3]);
    if (!host || !isLoopbackHost(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ZkapiError(
            "the client profile's listen address must be a numeric loopback IP and port",
            "profile_invalid",
        );
    }
    return `http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}

export function readClientProfile(clientDir: string): ClientProfile {
    let raw: string;
    try {
        raw = readFileSync(join(clientDir, "config.json"), "utf8");
    } catch {
        throw new ZkapiError(
            `no zkapi-clientd profile at ${clientDir} (run make zkapi-build, then zkapi-clientd --config-dir ${clientDir} config --setup)`,
            "profile_missing",
        );
    }
    let parsed: Record<string, unknown>;
    try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
        parsed = value as Record<string, unknown>;
    } catch {
        throw new ZkapiError("the zkapi-clientd config.json is not a JSON object", "profile_invalid");
    }
    const relayUrl = typeof parsed.relay_url === "string" ? parsed.relay_url : "";
    const defaultModel =
        typeof parsed.default_model === "string" && parsed.default_model ? parsed.default_model : undefined;
    const requireKey = parsed.require_api_key === true;
    const apiKey =
        requireKey && typeof parsed.api_key === "string" && !/[\r\n]/.test(parsed.api_key) ? parsed.api_key : undefined;
    return {
        origin: loopbackOrigin(parsed.listen),
        ...(defaultModel ? { defaultModel } : {}),
        relayUrl,
        torRouting: relayUrl.startsWith("tor://"),
        ...(apiKey ? { apiKey } : {}),
    };
}

// --------------------------------------------------------------- local API

export interface CatalogModel {
    id: string;
    /** Per-call spending cap in USD (an upper bound, not the price). */
    capUsd: number;
}

const MAX_CATALOG_BYTES = 16 << 20;

/** Same rule as zkapi-clientd: no whitespace or control characters, ≤ 256 chars. */
export function validModelId(id: unknown): id is string {
    return typeof id === "string" && id.length > 0 && id.length <= 256 && !/[\u0000- \u007f-￿]/.test(id);
}

export class ClientdApi {
    private readonly profile: ClientProfile;
    private readonly fetchImpl: typeof fetch;

    constructor(profile: ClientProfile, fetchImpl: typeof fetch = globalThis.fetch) {
        this.profile = profile;
        this.fetchImpl = fetchImpl;
    }

    private async get(path: string, timeoutMs: number): Promise<{ status: number; text: string }> {
        const headers: Record<string, string> = { accept: "application/json" };
        if (this.profile.apiKey) headers.authorization = `Bearer ${this.profile.apiKey}`;
        let response: Response;
        try {
            response = await this.fetchImpl(`${this.profile.origin}${path}`, {
                method: "GET",
                headers,
                redirect: "error",
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch {
            throw new ZkapiError(
                `zkapi-clientd is not reachable at ${this.profile.origin} (is \`zkapi-clientd serve\` running?)`,
                "daemon_unreachable",
            );
        }
        const text = await response.text().catch(() => {
            throw new ZkapiError("zkapi-clientd's response was incomplete", "daemon_garbage");
        });
        if (text.length > MAX_CATALOG_BYTES)
            throw new ZkapiError("zkapi-clientd's response was too large", "daemon_garbage");
        return { status: response.status, text };
    }

    /** GET /healthz → {"status":"ok"}. Never throws. */
    async healthy(timeoutMs = 3_000): Promise<boolean> {
        try {
            const { status, text } = await this.get("/healthz", timeoutMs);
            return status === 200 && (JSON.parse(text) as { status?: unknown }).status === "ok";
        } catch {
            return false;
        }
    }

    /** The public catalog. Free: the daemon serves it without acquiring a key. */
    async models(timeoutMs = 30_000): Promise<CatalogModel[]> {
        const { status, text } = await this.get("/v1/models", timeoutMs);
        if (status !== 200)
            throw new ZkapiError(`zkapi-clientd's model catalog answered HTTP ${status}`, "models_unavailable");
        let data: unknown;
        try {
            data = (JSON.parse(text) as { data?: unknown }).data;
        } catch {
            throw new ZkapiError("zkapi-clientd returned an invalid model catalog", "daemon_garbage");
        }
        if (!Array.isArray(data))
            throw new ZkapiError("zkapi-clientd returned an invalid model catalog", "daemon_garbage");
        const models: CatalogModel[] = [];
        for (const entry of data) {
            if (!entry || typeof entry !== "object") continue;
            const { id, oa_request_limit_micro_usd: micro } = entry as {
                id?: unknown;
                oa_request_limit_micro_usd?: unknown;
            };
            if (!validModelId(id) || id.toLowerCase().endsWith(":online")) continue;
            if (typeof micro !== "number" || !Number.isSafeInteger(micro) || micro <= 0) continue;
            models.push({ id, capUsd: micro / 1_000_000 });
        }
        return models.sort((a, b) => a.id.localeCompare(b.id));
    }
}

// --------------------------------------------------------------------- CLI

export interface RunResult {
    code: number;
    stdout: string;
    stderr: string;
}
export type Runner = (command: string, args: string[], options: { timeoutMs: number }) => Promise<RunResult>;

/** Env vars clientd must never inherit from Pi (operator secrets, proxies). */
const DROPPED_ENV = [
    "ZKAPI_STATE_SEED",
    "ZKAPI_CLEAR_SEED",
    "ZKAPI_OPENROUTER_MANAGEMENT_KEY",
    "PRIVATE_KEY",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];

export const defaultRunner: Runner = (command, args, { timeoutMs }) =>
    new Promise((resolve) => {
        const env = { ...process.env };
        for (const key of DROPPED_ENV) delete env[key];
        execFile(command, args, { timeout: timeoutMs, maxBuffer: 4 << 20, env }, (error, stdout, stderr) => {
            const code = error
                ? typeof (error as { code?: unknown }).code === "number"
                    ? (error as { code: number }).code
                    : 1
                : 0;
            resolve({
                code,
                stdout: String(stdout ?? ""),
                stderr: String(stderr ?? "") || (error && code === 1 ? error.message : ""),
            });
        });
    });

export interface NoteStatus {
    network?: string;
    /** Private note balance in ETH (decimal string as printed). */
    privateBalanceEth?: string;
    /** Local signing address: where `serve` waits for the deposit. */
    fundingAddress?: string;
    phase?: string;
    message?: string;
}

export interface WithdrawalQuote {
    id: string;
    /** The quote as clientd printed it (amount, destination, fees, expiry). */
    text: string;
    amountEth?: string;
    destination?: string;
    expires?: string;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const QUOTE_ID_RE = /--approve ([0-9a-f]{64})\b/;

export function isAddress(value: string): boolean {
    return ADDRESS_RE.test(value);
}

/** Strip control characters and long hex identifiers that are not addresses. */
export function cleanOutput(text: string, max = 2_000): string {
    const cleaned = text
        .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
        .trim();
    return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

export function parseNoteStatus(stdout: string): NoteStatus {
    const status: NoteStatus = {};
    for (const line of stdout.split(/\r?\n/)) {
        let match: RegExpExecArray | null;
        if ((match = /^(\S.*?) withdrawal$/.exec(line))) status.network ??= match[1];
        else if ((match = /^Private balance: ([0-9.]+) ETH$/.exec(line))) status.privateBalanceEth = match[1];
        else if ((match = /^Local signing address: (0x[0-9a-fA-F]{40})$/.exec(line))) status.fundingAddress = match[1];
        else if (!status.phase && (match = /^([a-z_ ,]+): (.+)$/.exec(line))) {
            status.phase = match[1];
            status.message = match[2];
        }
    }
    return status;
}

export function parseQuote(stdout: string): WithdrawalQuote | undefined {
    const id = QUOTE_ID_RE.exec(stdout)?.[1];
    if (!id) return undefined;
    const amountEth = /^Fixed amount: ([0-9.]+) ETH$/m.exec(stdout)?.[1];
    const destination = /^Destination: (0x[0-9a-fA-F]{40})$/m.exec(stdout)?.[1];
    const expires = /^Quote expires: (\S+)/m.exec(stdout)?.[1];
    const start = stdout.search(/^\S.* withdrawal quote$/m);
    return {
        id,
        text: cleanOutput(start >= 0 ? stdout.slice(start) : stdout),
        ...(amountEth ? { amountEth } : {}),
        ...(destination ? { destination } : {}),
        ...(expires ? { expires } : {}),
    };
}

export function isQuoteExpired(output: string): boolean {
    return /expired or was replaced/i.test(output);
}

export class ClientdCli {
    private readonly binary: string;
    private readonly clientDir: string;
    private readonly run: Runner;

    constructor(binary: string, clientDir: string, run: Runner = defaultRunner) {
        this.binary = binary;
        this.clientDir = clientDir;
        this.run = run;
    }

    private async invoke(args: string[], timeoutMs: number): Promise<RunResult> {
        const result = await this.run(this.binary, ["--config-dir", this.clientDir, ...args], { timeoutMs });
        if (result.code === 127 || /ENOENT/.test(result.stderr)) {
            throw new ZkapiError(
                `zkapi-clientd is not installed at ${this.binary} (run make zkapi-build)`,
                "binary_missing",
            );
        }
        return result;
    }

    /**
     * Read-only status. A bare `withdraw` is the interactive guided flow, so a
     * no-op explicit option selects the non-interactive path, which prints the
     * status and returns without authorizing anything.
     */
    async status(): Promise<NoteStatus> {
        const result = await this.invoke(["withdraw", "--allow-expensive-gas=false"], 90_000);
        const status = parseNoteStatus(result.stdout);
        if (result.code !== 0 && !status.fundingAddress) {
            throw new ZkapiError(
                `zkapi-clientd status failed: ${cleanOutput(result.stderr || result.stdout, 400)}`,
                "status_failed",
            );
        }
        return status;
    }

    /** Quote a withdrawal of the full private balance to `to`. Signs nothing. */
    async withdrawQuote(to: string): Promise<WithdrawalQuote> {
        if (!isAddress(to))
            throw new ZkapiError("the withdrawal destination must be a 0x address", "invalid_destination");
        const result = await this.invoke(["withdraw", "--to", to], 180_000);
        const quote = parseQuote(result.stdout);
        if (result.code !== 0 || !quote) {
            throw new ZkapiError(
                `no withdrawal quote: ${cleanOutput(result.stderr || result.stdout, 600)}`,
                "quote_failed",
            );
        }
        return quote;
    }

    /** Approve exactly the quote the user saw. */
    async withdrawApprove(quoteId: string): Promise<{ ok: boolean; expired: boolean; output: string }> {
        if (!/^[0-9a-f]{64}$/.test(quoteId)) throw new ZkapiError("invalid quote ID", "invalid_quote");
        const result = await this.invoke(["withdraw", "--approve", quoteId], 15 * 60_000);
        const output = cleanOutput([result.stdout, result.stderr].filter(Boolean).join("\n"));
        return { ok: result.code === 0, expired: result.code !== 0 && isQuoteExpired(output), output };
    }
}

const FUNDING_PROGRESS =
    /Watching the receiving account|Funds available|Ready to deposit|Preparing deposit|Checking saved deposit|funding quote|authorizing the displayed|Resuming unsigned deposit|deposit threshold/i;
const LOG_NOISE = /request (started|finished|aborted)|^\[supervisor\] zkapi-clientd serve exited.*restarting/;

export interface ServeProgress {
    /** The last meaningful line of `zkapi-clientd serve`'s log, cleaned. */
    line: string;
    /** "12 s ago", from the log's modification time. */
    age: string;
    /** serve is opening or topping up the note right now. */
    funding: boolean;
}

/**
 * What `zkapi-clientd serve` is doing, from the tail of its log (normal log
 * level: no prompt or answer text). ANSI codes are stripped and RPC API keys
 * redacted. undefined when there is no log.
 */
export function serveProgress(logPath: string, now = Date.now()): ServeProgress | undefined {
    let text: string;
    let mtime: number;
    try {
        const stat = statSync(logPath);
        mtime = stat.mtimeMs;
        const size = stat.size;
        const fd = openSync(logPath, "r");
        try {
            const length = Math.min(size, 64 << 10);
            const buffer = Buffer.alloc(length);
            readSync(fd, buffer, 0, length, size - length);
            text = buffer.toString("utf8");
        } finally {
            closeSync(fd);
        }
    } catch {
        return undefined;
    }
    const lines = text
        .split("\n")
        .map((line) => cleanOutput(line, 220).replace(/\/v2\/[A-Za-z0-9_-]{8,}/g, "/v2/<key>"))
        .filter((line) => line && !LOG_NOISE.test(line));
    const line = lines.at(-1);
    if (!line) return undefined;
    const seconds = Math.max(0, Math.round((now - mtime) / 1000));
    const age = seconds < 120 ? `${seconds} s ago` : `${Math.round(seconds / 60)} min ago`;
    return { line, age, funding: FUNDING_PROGRESS.test(line) && seconds < 300 };
}
