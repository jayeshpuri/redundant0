/**
 * The x402 paid-API sellers on this machine, settling real USDC payments on
 * Sepolia. `make demo` starts them; `make demo-stop` stops them.
 *
 *   npx tsx packages/wallet/scripts/live/x402.ts start [endpoint] | stop | status
 *   (with the env sourced: ~/.pi/wallet/env.sh)
 *
 * Each seller (packages/apis/src/server.mjs) listens on 127.0.0.1 only and serves one
 * registry entry, selected by `X402_ENDPOINT`. `start` with no name starts
 * every registry entry (weather, blogs, ...); `start blogs` starts one. Its
 * payee and facilitator is the wallet's "x402 merchant"
 * account: the next HD account of the same recovery phrase, created on first
 * start and never selected, so payer (your main account) and payee differ.
 * The facilitator key is decrypted here and handed only to the child process
 * (test funds: the same OS user could read it from /proc). Settling costs the
 * merchant gas, so it needs a little Sepolia ETH; this script says how much
 * and does not move funds itself.
 *
 * State: <WALLET_DIR>/x402-<endpoint>.json (pid, port, url, payTo); log:
 * <WALLET_DIR>/x402.log. `make demo` reads those files: while a seller runs,
 * WALLET_X402_ENDPOINTS lists its URL and the payee is signed into the
 * policy's token-recipient allowlist.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JsonRpcProvider, formatEther, parseEther } from "ethers";

import { endpoints, type PaidEndpoint } from "../../../apis/src/registry.mjs";
import { assertTestnetChain } from "../../src/testnet.ts";
import { bootProcessTor } from "../../src/shielded/tor.ts";
import { assertRpcChainId } from "../../src/rpc-chain.ts";
import { MERCHANT_LABEL } from "./onboarding.ts";

export { MERCHANT_LABEL };
const SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const SERVER = fileURLToPath(new URL("../../../apis/src/server.mjs", import.meta.url));
const MIN_GAS_ETH = parseEther("0.002");
const PRICE = "10000"; // 0.01 USDC
const DEFAULT_ENDPOINT = "weather";

export interface SellerState {
    pid: number;
    port: number;
    url: string;
    endpoint: string;
    payTo: string;
    chainId: number;
    startedAt: string;
}

/** One registry entry by name; fails fast on a typo instead of a dying child. */
export function resolveEndpoint(name: string): PaidEndpoint {
    const endpoint = endpoints.find((entry) => entry.name === name);
    if (!endpoint) {
        throw new Error(
            `unknown endpoint "${name}"; must be one of: ${endpoints.map((entry) => entry.name).join(", ")}`,
        );
    }
    return endpoint;
}

/** The child seller's env: one process per paid API, so `X402_ENDPOINT` is required. */
export function sellerEnv(options: StartOptions, endpoint: PaidEndpoint, port: number): NodeJS.ProcessEnv {
    return {
        ...process.env,
        X402_RPC_URL: options.rpcUrl,
        X402_USDC: options.usdc ?? SEPOLIA_USDC,
        X402_PAY_TO: options.payTo,
        X402_FACILITATOR_KEY: options.facilitatorKey,
        X402_ENDPOINT: endpoint.name,
        X402_PORT: String(port),
        [endpoint.price.env]: PRICE,
        X402_NETWORK: "sepolia",
    };
}

function portAnswers(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = createConnection({ host: "127.0.0.1", port });
        socket.setTimeout(1000);
        socket.once("connect", () => {
            socket.destroy();
            resolve(true);
        });
        socket.once("error", () => resolve(false));
        socket.once("timeout", () => {
            socket.destroy();
            resolve(false);
        });
    });
}

function freePort(start = 4021, end = 4121): Promise<number> {
    return new Promise((resolve, reject) => {
        const tryPort = (port: number) => {
            if (port >= end) return reject(new Error(`no free port for the x402 seller in ${start}-${end - 1}`));
            const server = createServer();
            server.once("error", () => tryPort(port + 1));
            server.listen(port, "127.0.0.1", () => server.close(() => resolve(port)));
        };
        tryPort(start);
    });
}

function pidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The pid's command line: /proc on Linux, `ps` elsewhere; undefined when unknowable. */
function sellerCommand(pid: number): string | undefined {
    try {
        if (process.platform === "linux") return readFileSync(`/proc/${pid}/cmdline`, "utf8");
        // No /proc (macOS): ask the OS for the command instead of trusting liveness.
        const command = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
            encoding: "utf8",
            timeout: 2_000,
        }).trim();
        return command.length ? command : undefined;
    } catch {
        return undefined; // unknown identity: fail closed, never signal
    }
}

/** Only signal a pid that is still our seller (pids get reused). Unknown = not ours. */
export function isOurSeller(pid: number, readCommand: (pid: number) => string | undefined = sellerCommand): boolean {
    const command = readCommand(pid);
    return typeof command === "string" && command.includes(SERVER);
}

export function readState(file: string): SellerState | undefined {
    if (!existsSync(file)) return undefined;
    try {
        const value = JSON.parse(readFileSync(file, "utf8")) as SellerState;
        return typeof value.pid === "number" && typeof value.port === "number" ? value : undefined;
    } catch {
        return undefined;
    }
}

export async function sellerRunning(state: SellerState | undefined): Promise<boolean> {
    return Boolean(state && pidAlive(state.pid) && isOurSeller(state.pid) && (await portAnswers(state.port)));
}

async function waitForExit(pid: number, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (pidAlive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
}

export function stopSeller(file: string, log: (message: string) => void = console.log): boolean {
    const state = readState(file);
    if (!state) {
        log("The x402 seller is not running.");
        return false;
    }
    if (pidAlive(state.pid) && isOurSeller(state.pid)) {
        process.kill(state.pid, "SIGTERM");
        log(`Stopped the x402 "${state.endpoint ?? DEFAULT_ENDPOINT}" seller (pid ${state.pid}).`);
    } else {
        log(`The x402 "${state.endpoint ?? DEFAULT_ENDPOINT}" seller had already exited.`);
    }
    rmSync(file, { force: true });
    return true;
}

export interface StartOptions {
    rpcUrl: string;
    chainId: number;
    payTo: string;
    facilitatorKey: string;
    stateFile: string;
    logFile: string;
    /** Registry endpoint this seller serves; defaults to "weather". */
    endpoint?: string;
    usdc?: string;
    log?: (message: string) => void;
}

export async function startSeller(options: StartOptions): Promise<SellerState> {
    const log = options.log ?? console.log;
    assertTestnetChain(options.chainId, "live x402 seller");
    const endpoint = resolveEndpoint(options.endpoint ?? DEFAULT_ENDPOINT);
    const existing = readState(options.stateFile);
    const running = await sellerRunning(existing);
    // State written before the per-endpoint split has no endpoint: it was weather.
    const runningEndpoint = existing?.endpoint ?? DEFAULT_ENDPOINT;
    if (running && runningEndpoint === endpoint.name) {
        log(`The x402 "${endpoint.name}" seller is already running on ${existing!.url}`);
        return existing!;
    }
    // Ask the wire before stopping, spawning or writing anything: a
    // staticNetwork provider's getNetwork() only echoes the configured chain (#14).
    await assertRpcChainId(options.rpcUrl, options.chainId, "the live x402 seller");
    if (running) {
        // One state file, one seller: a different endpoint replaces the running
        // one rather than being reported as started on the wrong API (#28).
        log(`Replacing the running x402 "${runningEndpoint}" seller with "${endpoint.name}".`);
        stopSeller(options.stateFile, log);
        await waitForExit(existing!.pid);
    }
    const provider = new JsonRpcProvider(options.rpcUrl, options.chainId, { staticNetwork: true });
    const gas = await provider.getBalance(options.payTo);
    if (gas < MIN_GAS_ETH) {
        log(
            `Note: the merchant ${options.payTo} has ${formatEther(gas)} ETH; settling payments costs it gas. ` +
                `Fund it with: pi-wallet send --to ${options.payTo} --token ETH --amount 0.002`,
        );
    }
    const port = await freePort();
    const out = openSync(options.logFile, "a", 0o600);
    const child = spawn(process.execPath, [SERVER], {
        env: sellerEnv(options, endpoint, port),
        stdio: ["ignore", out, out],
        detached: true,
    });
    child.unref();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null)
            throw new Error(
                `x402 "${endpoint.name}" seller exited with code ${child.exitCode}; see ${options.logFile}`,
            );
        if (await portAnswers(port)) {
            const state: SellerState = {
                pid: child.pid!,
                port,
                url: `http://127.0.0.1:${port}${endpoint.path}`,
                endpoint: endpoint.name,
                payTo: options.payTo,
                chainId: options.chainId,
                startedAt: new Date().toISOString(),
            };
            const temp = `${options.stateFile}.${process.pid}.tmp`;
            writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
            renameSync(temp, options.stateFile);
            log(
                `x402 "${endpoint.name}" seller on ${state.url} (0.01 USDC per request, paid to ${options.payTo}); log ${options.logFile}`,
            );
            return state;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    child.kill("SIGKILL");
    throw new Error(`x402 "${endpoint.name}" seller did not start within 15s; see ${options.logFile}`);
}

/** Per-endpoint state file. */
export function stateFileFor(walletDir: string, endpoint: string): string {
    return join(walletDir, `x402-${endpoint}.json`);
}

/** Every seller state file in `walletDir`, including the pre-split `x402.json`. */
export function stateFiles(walletDir: string): string[] {
    let names: string[] = [];
    try {
        names = readdirSync(walletDir);
    } catch {
        return [];
    }
    return names
        .filter((name) => name === "x402.json" || /^x402-[a-z0-9-]+\.json$/.test(name))
        .map((name) => join(walletDir, name));
}

async function main(): Promise<void> {
    const command = process.argv[2] ?? "start";
    const { loadConfig } = await import("../../src/mcp/config.ts");
    const config = loadConfig();
    if (command === "stop") {
        const files = stateFiles(config.walletDir);
        if (!files.length) console.log("No x402 seller is running.");
        for (const file of files) stopSeller(file);
        return;
    }
    if (command === "status") {
        const files = stateFiles(config.walletDir);
        if (!files.length) console.log("not running");
        for (const file of files) {
            const state = readState(file);
            const name = state?.endpoint ?? DEFAULT_ENDPOINT;
            console.log(
                (await sellerRunning(state))
                    ? `${name}: running on ${state!.url} (pid ${state!.pid}, payee ${state!.payTo})`
                    : `${name}: not running`,
            );
        }
        return;
    }
    if (command !== "start") throw new Error(`usage: x402.ts start [endpoint] | stop | status (got "${command}")`);
    const names = process.argv[3] ? [process.argv[3]] : endpoints.map((entry) => entry.name);
    for (const name of names) resolveEndpoint(name); // fail fast, before any account or state work

    // The seller from before the per-endpoint split (x402.json) is replaced.
    const legacy = join(config.walletDir, "x402.json");
    if (existsSync(legacy)) stopSeller(legacy, () => {});

    const { openPublicStore } = await import("../../src/cli/accounts.ts");
    const { store } = await openPublicStore(false);
    const signing = store.selected();
    if (!signing) throw new Error("no wallet account yet: run `make demo` (it creates the wallet) first");
    let merchant = store.list().find((account) => account.label === MERCHANT_LABEL && account.source === "hd");
    if (!merchant) {
        merchant = { ...(await store.create(MERCHANT_LABEL)), selected: false };
        console.log(
            `Created the "${MERCHANT_LABEL}" account ${merchant.address} (HD index ${merchant.index}); your signing account is unchanged.`,
        );
    }
    if (merchant.address === signing.address)
        throw new Error("the merchant account must differ from the signing account");
    const facilitatorKey = await store.privateKeyFor(merchant.address);
    for (const name of names) {
        await startSeller({
            rpcUrl: config.rpcUrl,
            chainId: config.chainId,
            payTo: merchant.address,
            facilitatorKey,
            stateFile: stateFileFor(config.walletDir, name),
            logFile: join(config.walletDir, "x402.log"),
            endpoint: name,
        });
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    // As a script (not when tests import it): the same whole-process Tor
    // routing as the wallet server and CLI, before any connection opens. With
    // make demo's env (WALLET_TOR=1) every RPC call goes through Tor or fails.
    bootProcessTor();
    main().catch((error) => {
        console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    });
}
