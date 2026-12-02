// Shared helpers for the zkAPI operator scripts (deploy.mjs, operator.mjs).
// Secrets are read from 0600 files and passed to children through the
// environment, never through argv (argv is visible in the process list).

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const BUMBLEBEE = join(REPO, "bumblebee");
export const CHAIN_ID = 11155111;
/** OA's Sepolia Poseidon runtime (plan D3); Deploy.s.sol checks its code hash. */
export const POSEIDON_ADDRESS = "0xaf1e931fd4a5755aa7aca654530beaeec882079b";
/** Chainlink ETH/USD on Sepolia. */
export const PRICE_FEED = "0x694AA1769357215DE4FAC081bf1f309aDC325306";
/** OA's verifier; clientd requires an HTTPS verifier URL in the profile (used only for OA-org leases). */
export const VERIFIER_URL = "https://verifier2.openanonymity.ai";
/** LEASE_TTL 300 + SETTLEMENT_GRACE 5 + SETTLEMENT_DEADLINE 14400 (Sepolia, challengePeriod 43,200). */
export const LEASE_TTL_SECONDS = 300;
export const SETTLEMENT_GRACE_SECONDS = 5;
export const SETTLEMENT_DEADLINE_SECONDS = 14_400;
export const SETTLEMENT_WINDOW_SECONDS = LEASE_TTL_SECONDS + SETTLEMENT_GRACE_SECONDS + SETTLEMENT_DEADLINE_SECONDS;

/** Vault parameters (plan D2, D5, D6). */
export const VAULT_PARAMS = {
    GASLESS: "0",
    REQUEST_CHARGE_CAP: "1000000",
    MIN_DEPOSIT: "1000000",
    CHALLENGE_PERIOD_SECONDS: "43200",
    NOTE_TTL_SECONDS: "2592000",
    MAX_PAUSE_DURATION_SECONDS: "604800",
};

/**
 * Is this machine's zkAPI client really set up? A setup that stopped half-way
 * (e.g. the operator was unreachable) already wrote client/config.json, so
 * config.json alone is not enough. Ready = config.json plus either the marker
 * `make zkapi-client-config` writes when setup succeeds, or the Sepolia
 * password clientd saves once the operator accepted it (clients set up before
 * the marker existed), or an OA_ZKAPI_TESTNET_PASSWORD[_FILE] override.
 */
export function clientReady(root, env = process.env) {
    const client = join(root, "client");
    if (!existsSync(join(client, "config.json"))) return false;
    if (existsSync(join(root, "client-setup-complete"))) return true;
    if (env.OA_ZKAPI_TESTNET_PASSWORD !== undefined || env.OA_ZKAPI_TESTNET_PASSWORD_FILE) return true;
    return existsSync(join(client, "sepolia-password"));
}

export function paths(env = process.env) {
    const home = env.HOME || homedir();
    const root = env.ZKAPI_HOME || join(home, ".pi", "wallet", "zkapi");
    const operator = join(root, "operator");
    return {
        root,
        operator,
        client: join(root, "client"),
        bin: join(root, "bin"),
        deployerKey: join(operator, "deployer.key"),
        managementKey: join(operator, "openrouter-management.key"),
        stateSeed: join(operator, "state.seed"),
        clearSeed: join(operator, "clear.seed"),
        deployment: join(operator, "deployment.json"),
        deploymentId: join(operator, "deployment-id.txt"),
        trusted: join(operator, "trusted.json"),
        publicUrl: join(operator, "public-url.txt"),
        // Shared testnet password (0600): serverd requires it on every protocol
        // request, so only people we give it to can buy keys with test ETH.
        testnetPassword: join(operator, "testnet-password"),
        // Present when the operator runs elsewhere (cloud.mjs deploy, make zkapi-join):
        // this machine then runs only zkapi-clientd.
        remote: join(operator, "remote.json"),
        serverDb: join(operator, "server.db"),
        indexerDir: join(operator, "indexer"),
        logs: join(operator, "logs"),
        run: join(operator, "run"),
        clientdProfile: join(root, "deployment-public.json"),
        walletNetworks: join(home, ".pi", "wallet", "networks.json"),
    };
}

export function privateDir(path) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
}

export function fail(message) {
    console.error(`error: ${message}`);
    process.exit(1);
}

/** Read a secret file that must be a regular file owned by us with no group/other bits. */
export function readSecret(path, what) {
    if (!existsSync(path)) fail(`${what} is missing: ${path}`);
    const info = statSync(path);
    if (!info.isFile()) fail(`${what} must be a regular file: ${path}`);
    if ((info.mode & 0o077) !== 0) fail(`${what} must be private (chmod 600 ${path})`);
    if (typeof process.getuid === "function" && info.uid !== process.getuid())
        fail(`${what} must be owned by you: ${path}`);
    const value = readFileSync(path, "utf8").trim();
    if (!value) fail(`${what} is empty: ${path}`);
    return value;
}

export function writePrivate(path, text) {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
}

export function writePublic(path, text) {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, text, { mode: 0o644 });
    chmodSync(tmp, 0o644);
    renameSync(tmp, path);
}

/** The Sepolia RPC: --rpc, ZKAPI_RPC_URL, the wallet's /networks entry, else the repo default. */
export function resolveRpc(explicit, env = process.env) {
    if (explicit) return explicit;
    if (env.ZKAPI_RPC_URL) return env.ZKAPI_RPC_URL;
    try {
        const networks = JSON.parse(readFileSync(paths(env).walletNetworks, "utf8")).networks ?? [];
        const sepolia = networks.find((entry) => entry?.chainId === CHAIN_ID && typeof entry.rpcUrl === "string");
        if (sepolia?.rpcUrl.trim()) return sepolia.rpcUrl.trim();
    } catch {
        // No networks.json: fall through to the default.
    }
    const source = readFileSync(join(REPO, "packages", "wallet", "src", "chains.ts"), "utf8");
    const match = /DEFAULT_SEPOLIA_RPC_URL\s*=\s*"([^"]+)"/.exec(source);
    if (!match) fail("cannot find DEFAULT_SEPOLIA_RPC_URL in packages/wallet/src/chains.ts; pass --rpc");
    return match[1];
}

/** Print an RPC URL without its path or query (API keys usually live there). */
export function redactUrl(url) {
    try {
        const u = new URL(url);
        return `${u.protocol}//${u.host}${u.pathname.length > 1 ? "/…" : ""}`;
    } catch {
        return "<invalid url>";
    }
}

export async function rpc(url, method, params = []) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
    });
    const body = await response.json();
    if (body.error) throw new Error(`${method}: ${body.error.message ?? JSON.stringify(body.error)}`);
    return body.result;
}

/**
 * Fields of the clientd profile that may change after the client is set up:
 * the public URL (a new tunnel) and the RPC. Everything else (contracts,
 * deployment ID, proving setup, billing) is what clientd pinned on purpose.
 */
export const REPINNABLE_FIELDS = new Set(["protocol_server_url", "indexer_url", "rpc_url"]);

/** Top-level fields that differ between two profiles (JSON objects). */
export function profileDifferences(next, pinned) {
    const keys = new Set([...Object.keys(next), ...Object.keys(pinned)]);
    return [...keys].filter((key) => JSON.stringify(next[key]) !== JSON.stringify(pinned[key])).sort();
}

/**
 * GET a public URL through Tor (curl --socks5-hostname), the path our client
 * really uses. A network that blocks the operator's hostname directly (some
 * office firewalls block sslip.io) still reaches it this way.
 */
export async function getViaTor(url, timeoutMs = 40_000, socks = process.env.ZKAPI_TOR_SOCKS || "127.0.0.1:9050") {
    if (!/^https:\/\//.test(url)) return { ok: false, status: 0, body: "not https" };
    const result = await run(
        "curl",
        [
            "-s",
            "-m",
            String(Math.ceil(timeoutMs / 1000)),
            "--proto",
            "=https",
            "--socks5-hostname",
            socks,
            "-w",
            "\n%{http_code}",
            url,
        ],
        { capture: true },
    ).catch(() => ({ code: 1, stdout: "", stderr: "curl failed" }));
    const cut = result.stdout.lastIndexOf("\n");
    const status = Number(result.stdout.slice(cut + 1)) || 0;
    const text = cut >= 0 ? result.stdout.slice(0, cut) : "";
    let body;
    try {
        body = JSON.parse(text);
    } catch {
        body = text.slice(0, 200);
    }
    return { ok: status >= 200 && status < 300, status, body, viaTor: true };
}

/** A public operator URL clientd accepts: https, port 443, no credentials, query or fragment. */
export function checkPublicUrl(raw) {
    let u;
    try {
        u = new URL(raw);
    } catch {
        fail(`not a URL: ${raw}`);
    }
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || (u.port && u.port !== "443")) {
        fail(
            "the public operator URL must be https:// on port 443 without credentials, query or fragment (zkapi-clientd refuses anything else)",
        );
    }
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(u.hostname)) {
        fail(
            "the public operator URL must be a public hostname: zkapi-clientd's HTTPS bridge refuses loopback and private addresses, and Tor cannot reach them",
        );
    }
    return `https://${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

/** Run a command, inheriting stdio; resolves with the exit code. */
export function run(command, args, options = {}) {
    return new Promise((resolvePromise, reject) => {
        const child = spawn(command, args, {
            stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
            ...options,
        });
        let stdout = "";
        let stderr = "";
        child.stdout?.on("data", (chunk) => (stdout += chunk));
        child.stderr?.on("data", (chunk) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (code) => resolvePromise({ code: code ?? 1, stdout, stderr }));
    });
}

export function which(binary, fallbacks = []) {
    for (const dir of (process.env.PATH ?? "").split(":")) {
        if (dir && existsSync(join(dir, binary))) return join(dir, binary);
    }
    return fallbacks.find((candidate) => existsSync(candidate));
}

export async function ask(question) {
    if (!process.stdin.isTTY) return false;
    const { createInterface } = await import("node:readline/promises");
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
        return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
    } finally {
        rl.close();
    }
}

export function parseArgs(argv, flags) {
    const out = { _: [] };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (!arg.startsWith("--")) {
            out._.push(arg);
            continue;
        }
        const [name, inline] = arg.slice(2).split("=", 2);
        if (!(name in flags)) fail(`unknown option --${name}`);
        if (flags[name] === "bool") out[name] = true;
        else out[name] = inline ?? argv[++i];
        if (out[name] === undefined) fail(`--${name} needs a value`);
    }
    return out;
}
