#!/usr/bin/env node
// Start, stop and check our zkAPI operator stack (plan Z2, Z6, D8, D9).
//
//   node packages/zkapi/scripts/operator.mjs up [--rpc URL] [--indexer-rpc URL] [--indexer-only]
//   node packages/zkapi/scripts/operator.mjs down
//   node packages/zkapi/scripts/operator.mjs status
//   node packages/zkapi/scripts/operator.mjs gateway       (internal: run by `up`)
//
// Native binaries (zkapi/target/release), all bound to 127.0.0.1:
//   zkapi-indexerd   127.0.0.1:3001   vault events → Merkle tree
//   zkapi serverd    127.0.0.1:3000   protocol server; mints OpenRouter child keys
//   gateway          127.0.0.1:8480   one origin like OA's nginx: /health,
//                                     /v1/attestation, /v2/* → serverd; /v1/tree/* → indexer
//   zkapi-clientd serve               our local client daemon (127.0.0.1:8787), started
//                                     once its profile exists (make zkapi-client-config);
//                                     it deposits what reaches its funding address
// Put a public HTTPS name in front of the gateway (a tunnel or reverse
// proxy; see docs/zkapi-operations.md): zkapi-clientd reaches the operator only over
// HTTPS on port 443 to a public hostname, and through Tor.
//
// Secrets (the signing seeds and the OpenRouter management key) are read
// from their 0600 files and reach serverd through its environment only. The
// challenger is off (D9): the only depositor is us.

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    ZKAPI_SRC,
    clientReady,
    CHAIN_ID,
    LEASE_TTL_SECONDS,
    PRICE_FEED,
    SETTLEMENT_DEADLINE_SECONDS,
    SETTLEMENT_GRACE_SECONDS,
    VAULT_PARAMS,
    fail,
    getViaTor,
    parseArgs,
    paths,
    privateDir,
    readSecret,
    redactUrl,
    resolveRpc,
    rpc,
    run,
} from "./lib.mjs";

const P = paths();
const RELEASE = join(ZKAPI_SRC, "target", "release");
const ZKAPI = join(RELEASE, "zkapi");
const INDEXERD = join(RELEASE, "zkapi-indexerd");
const SETUP_DIR = join(ZKAPI_SRC, "protocol", "setup", "v2-concession-dev");
const SERVER = { host: "127.0.0.1", port: Number(process.env.ZKAPI_SERVER_PORT || 3000) };
const INDEXER = { host: "127.0.0.1", port: Number(process.env.ZKAPI_INDEXER_PORT || 3001) };
const GATEWAY = { host: "127.0.0.1", port: Number(process.env.ZKAPI_GATEWAY_PORT || 8480) };
const SELF = fileURLToPath(import.meta.url);

// ------------------------------------------------------------------ processes

const pidFile = (name) => join(P.run, `${name}.pid`);
const logFile = (name) => join(P.logs, `${name}.log`);

/** Whether a process command line is the one we are looking for. Pure, for tests. */
export function commandMatches(cmdline, marker) {
    return typeof cmdline === "string" && cmdline.includes(marker);
}

/**
 * A process's command line. /proc is Linux-only; ps works on every platform
 * we run on (macOS has no /proc, which previously made every liveness check
 * fail and left the daemons unstoppable and ports occupied).
 */
function pidCommand(pid) {
    try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8");
    } catch {
        const out = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 2_000 });
        return out.status === 0 ? (out.stdout ?? "") : "";
    }
}

/** The pid in the pid file, if that process is alive and is still ours. */
function livePid(name, marker) {
    const file = pidFile(name);
    if (!existsSync(file)) return undefined;
    const pid = Number(readFileSync(file, "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 1) return undefined;
    try {
        process.kill(pid, 0);
    } catch {
        return undefined;
    }
    return commandMatches(pidCommand(pid), marker) ? pid : undefined;
}

function startDetached(name, command, args, env) {
    privateDir(P.logs);
    privateDir(P.run);
    const out = openSync(logFile(name), "a", 0o600);
    const child = spawn(command, args, { detached: true, stdio: ["ignore", out, out], env, cwd: P.operator });
    closeSync(out);
    writeFileSync(pidFile(name), `${child.pid}\n`, { mode: 0o600 });
    child.unref();
    return child.pid;
}

async function stop(name, marker) {
    const pid = livePid(name, marker);
    rmSync(pidFile(name), { force: true });
    if (!pid) return false;
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 50; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        try {
            process.kill(pid, 0);
        } catch {
            return true;
        }
    }
    process.kill(pid, "SIGKILL");
    return true;
}

/** Graceful TERM, then KILL after a wait. Never signals a pid we cannot identify. */
async function terminate(pid) {
    try {
        process.kill(pid, "SIGTERM");
    } catch {
        return false;
    }
    for (let i = 0; i < 25; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        try {
            process.kill(pid, 0);
        } catch {
            return true;
        }
    }
    try {
        process.kill(pid, "SIGKILL");
    } catch {
        /* already gone */
    }
    return true;
}

/**
 * Our client daemons in `ps ax` output, by command line: the supervisor
 * (`operator.mjs clientd-supervise`) and `zkapi-clientd --config-dir <ours>
 * serve`. Pure, for tests. The pidfiles can be gone (the state directory was
 * removed while daemons ran), so this is how a re-join recognises and stops
 * leftovers that still occupy the API port with stale credentials.
 */
export function clientDaemonPids(psOutput, { operatorScript, clientdBinary, configDir }) {
    const supervisors = [];
    const serves = [];
    for (const line of String(psOutput).split("\n")) {
        const match = /^\s*(\d+)\s+(.*\S)\s*$/.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        const command = match[2];
        if (!Number.isInteger(pid) || pid <= 1) continue;
        if (command.includes("clientd-supervise") && command.includes(operatorScript)) supervisors.push(pid);
        else if (
            command.includes(clientdBinary) &&
            command.includes(`--config-dir ${configDir}`) &&
            /\bserve\b/.test(command)
        )
            serves.push(pid);
    }
    return { supervisors, serves };
}

function psAx() {
    const out = spawnSync("ps", ["ax", "-o", "pid=,command="], { encoding: "utf8", timeout: 5_000 });
    return out.status === 0 ? (out.stdout ?? "") : "";
}

/** Stop every client daemon of ours the pidfiles do not know about. */
async function stopOrphanClients(exceptPid) {
    const found = clientDaemonPids(psAx(), {
        operatorScript: SELF,
        clientdBinary: join(P.bin, "zkapi-clientd"),
        configDir: P.client,
    });
    let stopped = 0;
    for (const pid of found.supervisors) {
        if (pid === exceptPid) continue;
        if (await terminate(pid)) stopped += 1;
    }
    for (const pid of found.serves) {
        if (pid === exceptPid) continue;
        if (await terminate(pid)) stopped += 1;
    }
    return stopped;
}

/** Stop the client daemon: the pidfile-tracked supervisor first, then any orphan. */
async function stopClient() {
    const pid = livePid("clientd", CLIENTD_MARKER);
    rmSync(pidFile("clientd"), { force: true });
    let stopped = 0;
    if (pid) stopped += (await terminate(pid)) ? 1 : 0;
    stopped += await stopOrphanClients(pid);
    console.log(stopped ? "clientd:  stopped" : "clientd:  not running");
    return stopped;
}

async function health(url, timeoutMs = 4_000) {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
        const text = await response.text();
        let body;
        try {
            body = JSON.parse(text);
        } catch {
            body = text.slice(0, 200);
        }
        return { ok: response.ok, status: response.status, body };
    } catch (error) {
        return { ok: false, status: 0, body: String(error?.cause?.code ?? error?.message ?? error) };
    }
}

/** A cloud operator's URL: direct, else through Tor (some networks block its hostname). */
async function remoteHealth(url, timeoutMs = 10_000) {
    const direct = await health(url, timeoutMs);
    if (direct.ok) return direct;
    const tor = await getViaTor(url, 40_000);
    return tor.ok ? tor : direct;
}

async function waitFor(url, seconds, acceptStatus = (s) => s === 200) {
    for (let i = 0; i < seconds; i += 1) {
        const result = await health(url, 2_000);
        if (acceptStatus(result.status)) return result;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    return health(url);
}

export function deploymentFacts() {
    if (!existsSync(P.trusted) || !existsSync(P.deployment)) {
        fail(`no deployment profile (${P.trusted}); run make zkapi-deploy first`);
    }
    const deployment = JSON.parse(readFileSync(P.deployment, "utf8"));
    const trusted = JSON.parse(readFileSync(P.trusted, "utf8")).trusted_deployment;
    const vault = trusted?.contract_address ?? deployment.vault;
    const deployBlock = trusted?.deploy_block ?? deployment.deployBlock;
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(vault)) || !Number.isSafeInteger(Number(deployBlock)))
        fail("the deployment profile has no vault address or deploy block");
    return {
        vault,
        deployBlock: Number(deployBlock),
        requestChargeCap: String(trusted?.request_charge_cap ?? VAULT_PARAMS.REQUEST_CHARGE_CAP),
    };
}

// The indexer reads vault events with eth_getLogs over up to this many blocks
// (zkapi-indexerd's default), and needs it above its confirmations (12).
export const INDEXER_LOG_RANGE = 1000;
const INDEXER_RPC_FILE = join(P.operator, "indexer-rpc.txt");

/**
 * Why `url` cannot serve the indexer, or undefined when it can: one
 * eth_getLogs over INDEXER_LOG_RANGE blocks below the head. Free RPC tiers
 * often allow 10 (Alchemy) or 100 (dRPC) blocks, and the indexer then
 * retries forever without ever becoming ready.
 */
export async function logRangeProblem(url, vault) {
    try {
        const head = Number(BigInt(await rpc(url, "eth_blockNumber")));
        const to = head - 20;
        const from = Math.max(0, to - INDEXER_LOG_RANGE + 1);
        await rpc(url, "eth_getLogs", [
            { address: vault, fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` },
        ]);
        return undefined;
    } catch (error) {
        return String(error?.message ?? error).slice(0, 200);
    }
}

/** --indexer-rpc > ZKAPI_INDEXER_RPC_URL > the one remembered from an earlier up > the operator RPC. */
export function resolveIndexerRpc(args, rpcUrl) {
    const given = args["indexer-rpc"] ?? process.env.ZKAPI_INDEXER_RPC_URL;
    if (given) {
        if (!/^https?:\/\//.test(given)) fail(`--indexer-rpc must be an http(s) URL`);
        writeFileSync(INDEXER_RPC_FILE, `${given}\n`, { mode: 0o600 });
        return given;
    }
    if (existsSync(INDEXER_RPC_FILE)) return readFileSync(INDEXER_RPC_FILE, "utf8").trim();
    return rpcUrl;
}

// ------------------------------------------------------------------ commands

/** The remote operator this machine uses ({url, host?}), when it runs elsewhere. */
export function remoteOperator() {
    if (!existsSync(P.remote)) return undefined;
    try {
        const value = JSON.parse(readFileSync(P.remote, "utf8"));
        if (typeof value?.url === "string" && value.url.startsWith("https://")) return value;
    } catch {
        // fall through
    }
    fail(`${P.remote} is not {"url": "https://…"}; fix or delete it`);
}

async function up(args) {
    const remote = remoteOperator();
    if (remote) {
        // The operator runs elsewhere (cloud): only our client runs here.
        const outside = await remoteHealth(`${remote.url}/health`, 15_000);
        console.log(
            `operator: ${remote.url} /health ${outside.status || "unreachable"}${outside.viaTor ? " (through Tor)" : ""}${outside.ok ? "" : " (the client retries until it answers)"}`,
        );
        privateDir(P.operator);
        await startClient({
            PATH: process.env.PATH ?? "",
            HOME: process.env.HOME ?? "",
            RUST_LOG: process.env.RUST_LOG ?? "info",
        });
        return;
    }
    for (const binary of [ZKAPI, INDEXERD]) {
        if (!existsSync(binary)) fail(`${binary} is missing; run make zkapi-build`);
    }
    const { vault, deployBlock, requestChargeCap } = deploymentFacts();
    const rpcUrl = resolveRpc(args.rpc);
    privateDir(P.operator);
    privateDir(P.indexerDir);
    const indexerRpc = resolveIndexerRpc(args, rpcUrl);
    const baseEnv = {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        RUST_LOG: process.env.RUST_LOG ?? "info",
    };

    // 1. Indexer.
    if (livePid("indexer", "zkapi-indexerd")) console.log("indexer:  already running");
    else {
        const problem = await logRangeProblem(indexerRpc, vault);
        if (problem) {
            fail(
                `the indexer's RPC ${redactUrl(indexerRpc)} refuses eth_getLogs over ${INDEXER_LOG_RANGE} blocks:\n  ${problem}\n` +
                    `Give the indexer another Sepolia RPC (it only reads public vault events), once; it is remembered:\n` +
                    `  make zkapi-up INDEXER_RPC=https://ethereum-sepolia-rpc.publicnode.com`,
            );
        }
        if (indexerRpc !== rpcUrl) console.log(`indexer:  RPC ${redactUrl(indexerRpc)}`);
        startDetached(
            "indexer",
            INDEXERD,
            [
                "--listen",
                `${INDEXER.host}:${INDEXER.port}`,
                "--rpc-url",
                indexerRpc,
                "--max-block-range",
                String(INDEXER_LOG_RANGE),
                "--contract-address",
                vault,
                "--from-block",
                String(deployBlock),
                "--chain-id",
                String(CHAIN_ID),
                "--confirmations",
                "12",
                "--max-head-age-secs",
                "180",
                "--cursor-path",
                join(P.indexerDir, "indexer.cursor"),
                "--bootstrap-from-state",
            ],
            baseEnv,
        );
        console.log(`indexer:  started (log ${logFile("indexer")})`);
    }
    // A replaying or stale indexer answers 503; serverd tolerates that (as in compose.yml).
    const indexerHealth = await waitFor(
        `http://${INDEXER.host}:${INDEXER.port}/health`,
        30,
        (s) => s === 200 || s === 503,
    );
    console.log(`indexer:  /health ${indexerHealth.status || "unreachable"}`);
    if (args["indexer-only"]) return;

    // 2. Database bound to our deployment (idempotent: create or migrate).
    const dbInit = await run(
        ZKAPI,
        ["--proof-setup-dir", SETUP_DIR, "db", "init", "--deployment", P.trusted, "--db", P.serverDb],
        { capture: true, env: baseEnv },
    );
    if (dbInit.code !== 0 && !/held|running/i.test(dbInit.stderr))
        fail(`zkapi db init failed: ${dbInit.stderr.trim()}`);

    // 3. Server (needs the OpenRouter management key).
    if (livePid("server", "serverd")) console.log("server:   already running");
    else if (!existsSync(P.managementKey)) {
        console.log(
            `server:   not started: ${P.managementKey} is missing (the OpenRouter management key; see docs/zkapi-operations.md)`,
        );
    } else {
        const env = {
            ...baseEnv,
            ZKAPI_STATE_SEED: readSecret(P.stateSeed, "state seed"),
            ZKAPI_CLEAR_SEED: readSecret(P.clearSeed, "clearance seed"),
            ZKAPI_OPENROUTER_MANAGEMENT_KEY: readSecret(P.managementKey, "OpenRouter management key"),
            ZKAPI_NATIVE_BILLING_RPC_URL: rpcUrl,
            ZKAPI_NATIVE_PRICE_FEED_ADDRESS: PRICE_FEED,
            ZKAPI_NATIVE_PRICE_FEED_DECIMALS: "8",
            ZKAPI_NATIVE_PRICE_MAX_AGE_SECONDS: "4500",
            ZKAPI_OPENROUTER_SETTLEMENT_DEADLINE_SECONDS: String(SETTLEMENT_DEADLINE_SECONDS),
            ZKAPI_DEPLOYMENT_MANIFEST: P.trusted,
            // With a shared password, every protocol request must carry it.
            ...(existsSync(P.testnetPassword)
                ? { ZKAPI_TESTNET_PASSWORD: readSecret(P.testnetPassword, "testnet password") }
                : {}),
        };
        startDetached(
            "server",
            ZKAPI,
            [
                "--protocol-version",
                "2",
                "--chain-id",
                String(CHAIN_ID),
                "--contract-address",
                vault,
                "--request-charge-cap",
                requestChargeCap,
                "--proof-setup-dir",
                SETUP_DIR,
                "serverd",
                "--listen",
                `${SERVER.host}:${SERVER.port}`,
                "--indexer-url",
                `http://${INDEXER.host}:${INDEXER.port}`,
                "--root-poll-interval-ms",
                "1000",
                "--openrouter-lease-ttl-seconds",
                String(LEASE_TTL_SECONDS),
                "--openrouter-settlement-grace-seconds",
                String(SETTLEMENT_GRACE_SECONDS),
                "--db-path",
                P.serverDb,
            ],
            env,
        );
        console.log(`server:   started (log ${logFile("server")})`);
        const serverHealth = await waitFor(`http://${SERVER.host}:${SERVER.port}/health`, 60);
        console.log(
            `server:   /health ${serverHealth.status || "unreachable"}${serverHealth.ok ? "" : ` (see ${logFile("server")})`}`,
        );
    }

    // 4. Gateway.
    if (livePid("gateway", SELF)) console.log("gateway:  already running");
    else {
        startDetached("gateway", process.execPath, [SELF, "gateway"], baseEnv);
        const gatewayHealth = await waitFor(`http://${GATEWAY.host}:${GATEWAY.port}/gateway-health`, 10);
        console.log(
            `gateway:  http://${GATEWAY.host}:${GATEWAY.port} ${gatewayHealth.ok ? "up" : "not answering"}; put your public HTTPS name in front of it`,
        );
    }
    await startClient(baseEnv);
    console.log(`RPC:      ${redactUrl(rpcUrl)}`);
}

/**
 * zkapi-clientd serve under a small supervisor (`operator.mjs clientd-supervise`),
 * detached. serve exits on one failed wallet RPC call (20 s over Tor) or when
 * the operator is briefly unreachable; the supervisor restarts it. Normal log
 * level records no prompt or answer text.
 */
const CLIENTD_MARKER = "clientd-supervise";

async function startClient(baseEnv) {
    const binary = join(P.bin, "zkapi-clientd");
    if (!existsSync(binary) || !clientReady(P.root)) {
        console.log(
            existsSync(join(P.client, "config.json"))
                ? "clientd:  the client setup did not finish (make zkapi-join resumes it)"
                : "clientd:  no client profile yet (make zkapi-build, then make zkapi-client-config)",
        );
        return;
    }
    if (livePid("clientd", CLIENTD_MARKER)) {
        console.log("clientd:  already running");
        return;
    }
    // The pidfile can be gone while our daemon still occupies the API port
    // (the state directory was removed, or an older config left it running):
    // stop those leftovers before spawning, or serve cannot bind and every
    // later setup reports "port occupied but not authenticated".
    await stopOrphanClients();
    startDetached("clientd", process.execPath, [SELF, CLIENTD_MARKER], baseEnv);
    console.log(
        `clientd:  serve started, restarted if it exits (log ${logFile("clientd")}); it prints the funding address there and waits for /zkapi fund`,
    );
}

/** Backoff after serve exits: 5 s doubling to 60 s; reset once it ran 5 minutes. */
export function nextRestartDelay(previousMs, ranMs) {
    if (ranMs >= 5 * 60_000) return 5_000;
    return Math.min(60_000, Math.max(5_000, previousMs * 2));
}

function superviseClient() {
    const binary = join(P.bin, "zkapi-clientd");
    let child;
    let stopping = false;
    let delay = 0;
    const startOnce = () => {
        const started = Date.now();
        child = spawn(binary, ["--config-dir", P.client, "serve"], { stdio: "inherit", env: process.env });
        child.on("exit", (code, signal) => {
            child = undefined;
            if (stopping) return process.exit(0);
            delay = nextRestartDelay(delay, Date.now() - started);
            console.log(
                `[supervisor] zkapi-clientd serve exited (${signal ?? `code ${code}`}); restarting in ${delay / 1000} s`,
            );
            setTimeout(() => !stopping && startOnce(), delay);
        });
    };
    const shutdown = () => {
        stopping = true;
        if (child) child.kill("SIGTERM");
        else process.exit(0);
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    startOnce();
}

async function down() {
    const stopped = [];
    for (const [name, marker] of [
        ["clientd", CLIENTD_MARKER],
        ["gateway", SELF],
        ["server", "serverd"],
        ["indexer", "zkapi-indexerd"],
    ]) {
        if (await stop(name, marker)) stopped.push(name);
    }
    // Ports must close even when the pidfiles were lost with the state dir.
    if ((await stopOrphanClients()) > 0 && !stopped.includes("clientd")) stopped.push("clientd");
    console.log(stopped.length ? `stopped: ${stopped.join(", ")}` : "nothing was running");
}

async function status() {
    const remote = remoteOperator();
    if (remote) {
        const [server, indexer] = await Promise.all([
            remoteHealth(`${remote.url}/health`),
            remoteHealth(`${remote.url}/indexer/health`),
        ]);
        const facts = (body) =>
            body && typeof body === "object"
                ? ["status", "contract_address", "testnet_password_required", "head_block", "current_root"]
                      .filter((key) => body[key] !== undefined)
                      .map((key) => `${key}=${JSON.stringify(body[key])}`)
                      .join(" ")
                : "";
        console.log(`operator  remote ${remote.url}${remote.host ? ` (${remote.host})` : ""}`);
        console.log(
            `server    /health ${server.status || "unreachable"}${server.viaTor ? " (through Tor)" : ""} ${facts(server.body)}`,
        );
        console.log(
            `indexer   /health ${indexer.status || "unreachable"}${indexer.viaTor ? " (through Tor)" : ""} ${facts(indexer.body)}`,
        );
        console.log(
            `clientd   ${livePid("clientd", CLIENTD_MARKER) ? "running" : "stopped"}  (zkapi-clientd serve; log ${logFile("clientd")})`,
        );
        return;
    }
    const publicUrl = existsSync(P.publicUrl) ? readFileSync(P.publicUrl, "utf8").trim() : undefined;
    const [indexer, server, gateway, outside] = await Promise.all([
        health(`http://${INDEXER.host}:${INDEXER.port}/health`),
        health(`http://${SERVER.host}:${SERVER.port}/health`),
        health(`http://${GATEWAY.host}:${GATEWAY.port}/gateway-health`),
        publicUrl ? health(`${publicUrl}/health`, 8_000) : Promise.resolve(undefined),
    ]);
    const summary = (body) => {
        if (!body || typeof body !== "object") return String(body ?? "");
        const keys = [
            "status",
            "contract_address",
            "chain_id",
            "testnet_password_required",
            "request_modes",
            "root_status",
            "root_agrees",
            "current_root",
            "root",
            "head_block",
            "stale",
        ];
        return (
            keys
                .filter((key) => body[key] !== undefined)
                .map((key) => `${key}=${JSON.stringify(body[key])}`)
                .join(" ") || JSON.stringify(body).slice(0, 300)
        );
    };
    console.log(
        `indexer   ${livePid("indexer", "zkapi-indexerd") ? "running" : "stopped"}  /health ${indexer.status || "-"} ${summary(indexer.body)}`,
    );
    console.log(
        `server    ${livePid("server", "serverd") ? "running" : "stopped"}  /health ${server.status || "-"} ${summary(server.body)}`,
    );
    console.log(
        `gateway   ${livePid("gateway", SELF) ? "running" : "stopped"}  ${gateway.ok ? "up" : "down"} http://${GATEWAY.host}:${GATEWAY.port}`,
    );
    console.log(
        `clientd   ${livePid("clientd", CLIENTD_MARKER) ? "running" : "stopped"}  (zkapi-clientd serve; log ${logFile("clientd")})`,
    );
    console.log(
        `public    ${publicUrl ? `${publicUrl} /health ${outside?.status || "unreachable"}` : "no public URL yet (make zkapi-deploy ZKAPI_PUBLIC_URL=…)"}`,
    );
    console.log(
        `OpenRouter management key: ${existsSync(P.managementKey) ? "present" : `missing (${P.managementKey})`}`,
    );
    console.log(
        `testnet password: ${existsSync(P.testnetPassword) ? `on (server requires it; ${server.body?.testnet_password_required === true ? "confirmed by /health" : "restart the server to apply"})` : "off: anyone with the URL and faucet ETH can buy keys (make zkapi-password)"}`,
    );
    console.log(`deployment: ${existsSync(P.deployment) ? P.deployment : "not deployed"}`);
}

// ------------------------------------------------------------------- gateway

/** OA's nginx routes (docker/aws/nginx.conf), minus the static proof files. */
export function route(method, path) {
    const bare = path.split("?")[0];
    if (bare === "/health" || bare === "/v1/attestation" || bare.startsWith("/v2/")) return SERVER;
    if (bare.startsWith("/v1/tree/")) return INDEXER;
    return undefined;
}

const MAX_BODY = 1 << 20; // client_max_body_size 1m
const POST_RATE = 20; // r/s, with a burst of 200 (zkapi_v2_post)

function gateway() {
    let tokens = 200;
    let last = Date.now();
    const server = createServer((req, res) => {
        if (req.url === "/gateway-health")
            return void res.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok"}');
        const target = route(req.method ?? "GET", req.url ?? "/");
        if (!target) return void res.writeHead(404).end();
        if (req.method === "POST") {
            const now = Date.now();
            tokens = Math.min(200, tokens + ((now - last) / 1000) * POST_RATE);
            last = now;
            if (tokens < 1)
                return void res
                    .writeHead(503, { "retry-after": "5", "cache-control": "no-store" })
                    .end('{"error":{"code":"rate_limited"}}');
            tokens -= 1;
        }
        const declared = Number(req.headers["content-length"] ?? 0);
        if (declared > MAX_BODY) return void res.writeHead(413).end();
        const headers = { ...req.headers, connection: "close" };
        delete headers["transfer-encoding"];
        const upstream = httpRequest(
            { ...target, method: req.method, path: req.url, headers, timeout: 180_000 },
            (response) => {
                res.writeHead(response.statusCode ?? 502, response.headers);
                response.pipe(res);
            },
        );
        upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
        upstream.on("error", () => {
            if (!res.headersSent) res.writeHead(502).end();
            else res.destroy();
        });
        let seen = 0;
        req.on("data", (chunk) => {
            seen += chunk.length;
            if (seen > MAX_BODY) {
                upstream.destroy();
                if (!res.headersSent) res.writeHead(413).end();
                req.destroy();
            }
        });
        req.pipe(upstream);
    });
    server.listen(GATEWAY.port, GATEWAY.host, () =>
        console.log(`gateway listening on http://${GATEWAY.host}:${GATEWAY.port}`),
    );
    const close = () => server.close(() => process.exit(0));
    process.on("SIGTERM", close);
    process.on("SIGINT", close);
}

if (process.argv[1] === SELF) {
    const [command, ...rest] = process.argv.slice(2);
    const args = parseArgs(rest, { rpc: "value", "indexer-rpc": "value", "indexer-only": "bool" });
    switch (command) {
        case "up":
            await up(args);
            break;
        case "down":
            await down();
            break;
        case "clientd-stop":
            await stopClient();
            break;
        case "status":
            await status();
            break;
        case "gateway":
            gateway();
            break;
        case CLIENTD_MARKER:
            superviseClient();
            break;
        default:
            console.error(
                "usage: operator.mjs up [--rpc URL] [--indexer-rpc URL] [--indexer-only] | down | clientd-stop | status",
            );
            process.exit(2);
    }
}
