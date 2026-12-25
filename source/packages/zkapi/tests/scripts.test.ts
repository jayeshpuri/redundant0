/**
 * Operator scripts, offline: the gateway's routing (OA's nginx rules) and
 * limits against fake upstreams on loopback, and the deploy script's input
 * checks. No chain, no binaries.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const OPERATOR = join(import.meta.dirname, "..", "scripts", "operator.mjs");
const DEPLOY = join(import.meta.dirname, "..", "scripts", "deploy.mjs");

async function listen(server: Server): Promise<number> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as AddressInfo).port;
}

function upstream(name: string): Server {
    return createServer((req, res) => {
        let size = 0;
        req.on("data", (chunk) => (size += chunk.length));
        req.on("end", () =>
            res
                .writeHead(200, { "content-type": "application/json" })
                .end(JSON.stringify({ upstream: name, path: req.url, size })),
        );
    });
}

const server = upstream("server");
const indexer = upstream("indexer");
let gateway: ChildProcess;
let gatewayPort = 0;
const home = mkdtempSync(join(tmpdir(), "zkapi-scripts-"));

before(async () => {
    const serverPort = await listen(server);
    const indexerPort = await listen(indexer);
    const probe = createServer();
    gatewayPort = await listen(probe);
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    gateway = spawn(process.execPath, [OPERATOR, "gateway"], {
        env: {
            ...process.env,
            ZKAPI_HOME: home,
            ZKAPI_SERVER_PORT: String(serverPort),
            ZKAPI_INDEXER_PORT: String(indexerPort),
            ZKAPI_GATEWAY_PORT: String(gatewayPort),
        },
        stdio: "ignore",
    });
    for (let i = 0; i < 50; i += 1) {
        try {
            if ((await fetch(`http://127.0.0.1:${gatewayPort}/gateway-health`)).ok) return;
        } catch {
            // not up yet
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("gateway did not start");
});

after(async () => {
    gateway?.kill("SIGTERM");
    await Promise.all([server, indexer].map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    rmSync(home, { recursive: true, force: true });
});

async function get(path: string, init?: RequestInit) {
    const response = await fetch(`http://127.0.0.1:${gatewayPort}${path}`, init);
    const text = await response.text();
    return {
        status: response.status,
        body: text ? (JSON.parse(text) as { upstream?: string; path?: string; size?: number }) : undefined,
    };
}

test("the gateway routes like OA's nginx: server paths, indexer tree, 404 elsewhere", async () => {
    assert.deepEqual((await get("/health")).body?.upstream, "server");
    assert.deepEqual((await get("/v1/attestation")).body?.upstream, "server");
    assert.deepEqual((await get("/v2/openrouter/leases", { method: "POST", body: "{}" })).body?.upstream, "server");
    assert.deepEqual((await get("/v1/tree/root?x=1")).body, {
        upstream: "indexer",
        path: "/v1/tree/root?x=1",
        size: 0,
    });
    for (const path of ["/", "/admin/status", "/v1/models", "/health/../admin", "/v3/x", "/proofs/request.pk"]) {
        assert.equal((await fetch(`http://127.0.0.1:${gatewayPort}${path}`)).status, 404, path);
    }
});

test("the gateway refuses bodies over 1 MiB", async () => {
    const big = "x".repeat((1 << 20) + 1);
    const result = await fetch(`http://127.0.0.1:${gatewayPort}/v2/withdraw/clearance`, {
        method: "POST",
        body: big,
    }).catch(() => undefined);
    assert.ok(!result || result.status === 413, `status ${result?.status}`);
    assert.equal((await get("/v2/x", { method: "POST", body: "y".repeat(1000) })).body?.size, 1000);
});

function deploy(args: string[], env: Record<string, string> = {}) {
    return spawnSync(process.execPath, [DEPLOY, ...args], {
        env: { ...process.env, ZKAPI_HOME: home, HOME: home, ...env },
        encoding: "utf8",
    });
}

test("deploy.mjs refuses to deploy without a private deployer key", () => {
    const result = deploy(["contracts", "--yes", "--rpc", "http://127.0.0.1:9"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /deployer key \(plan D1\) is missing/);
});

test("deploy.mjs profiles needs a finalized deployment and a public HTTPS operator URL", () => {
    const noDeployment = deploy(["profiles", "--public-url", "https://zkapi.example.org"]);
    assert.match(noDeployment.stderr, /no finalized/);
    assert.equal(deploy(["bogus"]).status, 2);

    mkdirSync(join(home, "operator"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "operator", "deployment.json"), "{}");
    for (const url of [
        "http://zkapi.example.org",
        "https://127.0.0.1",
        "https://localhost",
        "https://10.1.2.3",
        "https://zkapi.example.org:8443",
        "https://u:p@zkapi.example.org",
        "https://zkapi.example.org/?k=1",
    ]) {
        const result = deploy(["profiles", "--public-url", url, "--rpc", "https://rpc.example.org"]);
        assert.equal(result.status, 1, url);
        assert.match(result.stderr, /public operator URL must be/, url);
    }
    const noUrl = deploy(["profiles", "--rpc", "https://rpc.example.org"]);
    assert.match(noUrl.stderr, /not a URL/);
    const httpRpc = deploy([
        "profiles",
        "--public-url",
        "https://zkapi.example.org",
        "--rpc",
        "http://rpc.example.org",
    ]);
    assert.match(httpRpc.stderr, /RPC must be https/);
});

test("deploy.mjs repin replaces the pinned client profile only when just the URL/RPC changed", () => {
    const repinHome = mkdtempSync(join(tmpdir(), "zkapi-repin-"));
    try {
        const run = (args: string[]) =>
            spawnSync(process.execPath, [DEPLOY, ...args], {
                env: { ...process.env, ZKAPI_HOME: repinHome, HOME: repinHome },
                encoding: "utf8",
            });
        const base = {
            deployment_id: "dep-1",
            contract_address: "0xabc",
            rpc_url: "https://rpc.example.org",
            protocol_server_url: "https://old.trycloudflare.com",
            indexer_url: "https://old.trycloudflare.com",
        };
        const pinnedDir = join(repinHome, "client", "zkapi", "sepolia", "dep-1");
        const pinned = join(pinnedDir, "deployment-manifest.json");
        const profile = join(repinHome, "deployment-public.json");

        writeFileSync(profile, JSON.stringify(base));
        assert.match(run(["repin"]).stdout, /not set up yet/, "no client yet: nothing to do");

        mkdirSync(pinnedDir, { recursive: true });
        writeFileSync(pinned, JSON.stringify(base));
        assert.match(run(["repin"]).stdout, /already current/);

        const moved = {
            ...base,
            protocol_server_url: "https://new.trycloudflare.com",
            indexer_url: "https://new.trycloudflare.com",
        };
        writeFileSync(profile, JSON.stringify(moved));
        const ok = run(["repin"]);
        assert.equal(ok.status, 0, ok.stderr);
        assert.match(ok.stdout, /updated the client's pinned profile \(indexer_url, protocol_server_url\)/);
        assert.deepEqual(JSON.parse(readFileSync(pinned, "utf8")), moved);
        assert.equal(statSync(pinned).mode & 0o777, 0o600);
        assert.deepEqual(JSON.parse(readFileSync(`${pinned}.before-repin.bak`, "utf8")), base);

        writeFileSync(profile, JSON.stringify({ ...moved, contract_address: "0xdef" }));
        const refused = run(["repin"]);
        assert.equal(refused.status, 1);
        assert.match(refused.stderr, /also changes contract_address.*Nothing replaced/);
        assert.deepEqual(JSON.parse(readFileSync(pinned, "utf8")), moved, "unchanged");
    } finally {
        rmSync(repinHome, { recursive: true, force: true });
    }
});

test("operator.mjs status works with nothing deployed and nothing running", () => {
    const empty = mkdtempSync(join(tmpdir(), "zkapi-empty-"));
    after(() => rmSync(empty, { recursive: true, force: true }));
    const result = spawnSync(process.execPath, [OPERATOR, "status"], {
        env: {
            ...process.env,
            ZKAPI_HOME: empty,
            ZKAPI_SERVER_PORT: "9",
            ZKAPI_INDEXER_PORT: "9",
            ZKAPI_GATEWAY_PORT: "9",
        },
        encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /indexer +stopped/);
    assert.match(result.stdout, /OpenRouter management key: missing/);
    assert.match(result.stdout, /deployment: not deployed/);
});

test("the indexer RPC check refuses a free-tier getLogs limit and accepts a full range", async () => {
    const { INDEXER_LOG_RANGE, logRangeProblem } = (await import(OPERATOR)) as {
        INDEXER_LOG_RANGE: number;
        logRangeProblem: (url: string, vault: string) => Promise<string | undefined>;
    };
    const fakeRpc = (maxRange: number) =>
        createServer((req, res) => {
            let body = "";
            req.on("data", (chunk) => (body += chunk));
            req.on("end", () => {
                const call = JSON.parse(body) as {
                    id: number;
                    method: string;
                    params: Array<{ fromBlock: string; toBlock: string }>;
                };
                const reply = (payload: object) =>
                    res
                        .writeHead(200, { "content-type": "application/json" })
                        .end(JSON.stringify({ jsonrpc: "2.0", id: call.id, ...payload }));
                if (call.method === "eth_blockNumber") return reply({ result: "0xbacd22" });
                const range = Number(call.params[0]!.toBlock) - Number(call.params[0]!.fromBlock) + 1;
                if (range > maxRange)
                    return reply({ error: { code: -32600, message: `up to a ${maxRange} block range` } });
                return reply({ result: [] });
            });
        });
    const limited = fakeRpc(10);
    const full = fakeRpc(50_000);
    try {
        const vault = "0x4F711A7C11b451aBe17fC66Ba037DD5d9159d421";
        assert.match(
            (await logRangeProblem(`http://127.0.0.1:${await listen(limited)}`, vault)) ?? "",
            /10 block range/,
        );
        assert.equal(await logRangeProblem(`http://127.0.0.1:${await listen(full)}`, vault), undefined);
        assert.ok(INDEXER_LOG_RANGE > 12, "above the indexer's confirmations");
        assert.match(
            (await logRangeProblem("http://127.0.0.1:1", vault)) ?? "",
            /./,
            "an unreachable RPC is a problem too",
        );
    } finally {
        limited.close();
        full.close();
    }
});

test("the clientd supervisor backs off 5 s → 60 s and resets after a long run", async () => {
    const { nextRestartDelay } = (await import(OPERATOR)) as {
        nextRestartDelay: (previousMs: number, ranMs: number) => number;
    };
    const delays: number[] = [];
    let delay = 0;
    for (let i = 0; i < 6; i += 1) delays.push((delay = nextRestartDelay(delay, 1_000)));
    assert.deepEqual(delays, [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    assert.equal(nextRestartDelay(60_000, 10 * 60_000), 5_000, "a serve that ran 10 minutes restarts quickly");
});

test("clientDaemonPids recognises only our supervisor and clientd from ps output", async () => {
    const { clientDaemonPids, commandMatches } = (await import(OPERATOR)) as {
        clientDaemonPids: (
            psOutput: string,
            opts: { operatorScript: string; clientdBinary: string; configDir: string },
        ) => { supervisors: number[]; serves: number[] };
        commandMatches: (cmdline: string | undefined, marker: string) => boolean;
    };
    assert.equal(commandMatches("node /op.mjs clientd-supervise", "clientd-supervise"), true);
    assert.equal(commandMatches(undefined, "clientd-supervise"), false);
    assert.equal(commandMatches("", "clientd-supervise"), false);

    const ps = [
        "  100 node /somewhere/operator.mjs clientd-supervise",
        "  101 /state/bin/zkapi-clientd --config-dir /state/client serve",
        `  102 /state/bin/zkapi-clientd --config-dir /other/client serve`,
        "  103 /usr/bin/sleep 600",
        "  104 node /other/repo/operator.mjs clientd-supervise",
        "not a process line",
    ].join("\n");
    const found = clientDaemonPids(ps, {
        operatorScript: "/somewhere/operator.mjs",
        clientdBinary: "/state/bin/zkapi-clientd",
        configDir: "/state/client",
    });
    assert.deepEqual(found.supervisors, [100]);
    assert.deepEqual(found.serves, [101]);
});

test("clientd-stop stops a running supervisor and its clientd by command line, no pidfile needed", async () => {
    // The pidfiles can be lost (the state directory was removed while the
    // daemons ran): identification must work from ps alone, on macOS as well
    // as Linux. A fake zkapi-clientd stands in for the real binary.
    const home = mkdtempSync(join(tmpdir(), "zkapi-clientd-stop-"));
    try {
        mkdirSync(join(home, "bin"), { recursive: true, mode: 0o700 });
        const fake = join(home, "bin", "zkapi-clientd");
        writeFileSync(fake, "#!/bin/sh\nexec sleep 600\n", { mode: 0o755 });
        const env = { ...process.env, ZKAPI_HOME: home };
        const supervisor = spawn(process.execPath, [OPERATOR, "clientd-supervise"], { env, stdio: "ignore" });
        assert.ok(Number.isInteger(supervisor.pid) && supervisor.pid > 1);

        const alive = (pid: number) => {
            try {
                process.kill(pid, 0);
                return true;
            } catch {
                return false;
            }
        };
        const psAx = () => (spawnSync("ps", ["ax", "-o", "pid=,command="], { encoding: "utf8" }).stdout ?? "");
        const serveLine = () =>
            psAx()
                .split("\n")
                .find((line) => line.includes(fake) && line.includes(`--config-dir ${join(home, "client")}`));

        let serve: number | undefined;
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
            const line = serveLine();
            if (line) {
                serve = Number(/^\s*(\d+)/.exec(line)?.[1]);
                if (serve) break;
            }
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.ok(serve, "the supervisor started the fake clientd serve");
        assert.ok(alive(supervisor.pid!) && alive(serve!), "both daemons are running");

        // No pidfile exists: this is exactly the orphan case.
        const stop = spawnSync(process.execPath, [OPERATOR, "clientd-stop"], { env, encoding: "utf8", timeout: 60_000 });
        assert.equal(stop.status, 0, stop.stdout + stop.stderr);
        assert.match(stop.stdout, /clientd: {2}stopped/);

        const gone = Date.now() + 15_000;
        while (Date.now() < gone && (alive(supervisor.pid!) || (serve !== undefined && alive(serve)))) {
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.equal(alive(supervisor.pid!), false, "the supervisor exited (SIGTERM, then its child)");
        assert.equal(alive(serve!), false, "the clientd exited, so its port closes");

        const again = spawnSync(process.execPath, [OPERATOR, "clientd-stop"], { env, encoding: "utf8", timeout: 60_000 });
        assert.equal(again.status, 0, again.stdout + again.stderr);
        assert.match(again.stdout, /clientd: {2}not running/);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
