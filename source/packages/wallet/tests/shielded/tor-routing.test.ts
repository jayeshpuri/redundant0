import assert from "node:assert/strict";
import http from "node:http";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { after, afterEach, test } from "node:test";
import { gzipSync } from "node:zlib";
import { JsonRpcProvider } from "ethers";

import { loadConfig } from "../../src/shielded/config.ts";
import {
    bootProcessTor,
    assertTransport,
    installedRpcRoute,
    verifySigningRoute,
    installTorProcessRouting,
    isLoopbackHost,
    processTorPlan,
    processTorExitState,
    verifyProcessTorExit,
    torRoutingEndpoint,
    uninstallDirectEgressTap,
    uninstallTorProcessRouting,
} from "../../src/shielded/tor.ts";

const nativeFetch = globalThis.fetch;
const nativeHttpAgent = http.globalAgent;

/** Local origin server the fake SOCKS proxy tunnels into. Records Host headers. */
async function originServer(): Promise<{ server: http.Server; port: number; hosts: string[] }> {
    const hosts: string[] = [];
    const server = http.createServer((req, res) => {
        hosts.push(String(req.headers.host));
        if (req.url === "/redirect") {
            res.writeHead(302, { location: "/hello" }).end();
        } else if (req.url?.startsWith("/redirect-to?")) {
            res.writeHead(302, { location: new URL(req.url, "http://origin").searchParams.get("url")! }).end();
        } else if (req.url === "/gzip") {
            res.writeHead(200, { "content-encoding": "gzip", "content-type": "text/plain" }).end(
                gzipSync("compressed via socks"),
            );
        } else if (req.url === "/rpc") {
            let raw = "";
            req.on("data", (chunk) => (raw += chunk));
            req.on("end", () => {
                const body = JSON.parse(raw) as { id: number } | Array<{ id: number }>;
                const answer = (msg: { id: number }) => ({ jsonrpc: "2.0", id: msg.id, result: "0xaa36a7" });
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)));
            });
        } else {
            res.writeHead(200, { "content-type": "text/plain" }).end("hello via socks");
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, port: (server.address() as AddressInfo).port, hosts };
}

/** Minimal SOCKS5 server: no-auth, CONNECT, then pipes every tunnel to the origin. */
async function fakeSocks(
    originPort: number,
): Promise<{ server: Server; endpoint: string; targets: Array<{ host: string; port: number; atyp: number }> }> {
    const targets: Array<{ host: string; port: number; atyp: number }> = [];
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        let stage = 0;
        let buf = Buffer.alloc(0);
        const onData = (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            if (stage === 0) {
                if (buf.length < 2 || buf.length < 2 + buf[1]) return;
                buf = buf.subarray(2 + buf[1]);
                socket.write(Buffer.from([0x05, 0x00]));
                stage = 1;
            }
            if (buf.length < 5) return;
            const atyp = buf[3];
            let host: string;
            let end: number;
            if (atyp === 0x03) {
                if (buf.length < 5 + buf[4] + 2) return;
                host = buf.subarray(5, 5 + buf[4]).toString();
                end = 5 + buf[4];
            } else if (atyp === 0x01) {
                if (buf.length < 10) return;
                host = [...buf.subarray(4, 8)].join(".");
                end = 8;
            } else {
                socket.destroy();
                return;
            }
            targets.push({ host, port: buf.readUInt16BE(end), atyp });
            const rest = buf.subarray(end + 2);
            socket.off("data", onData);
            socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
            const upstream = connect(originPort, "127.0.0.1");
            sockets.add(upstream);
            if (rest.length) upstream.write(rest);
            socket.pipe(upstream).pipe(socket);
            upstream.on("error", () => socket.destroy());
        };
        socket.on("data", onData);
        socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const close = server.close.bind(server);
    server.close = ((cb?: (err?: Error) => void) => {
        for (const s of sockets) s.destroy();
        return close(cb);
    }) as typeof server.close;
    return { server, endpoint: `127.0.0.1:${(server.address() as AddressInfo).port}`, targets };
}

function httpGet(url: string): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        }).on("error", reject);
    });
}

/** A non-loopback address of this machine, to prove nothing goes direct. */
function lanAddress(): string | undefined {
    for (const list of Object.values(networkInterfaces())) {
        for (const entry of list ?? []) {
            if (entry.family === "IPv4" && !entry.internal) return entry.address;
        }
    }
    return undefined;
}

afterEach(() => {
    uninstallTorProcessRouting();
    uninstallDirectEgressTap();
});
after(() => {
    uninstallTorProcessRouting();
    uninstallDirectEgressTap();
});

test("assertTransport break-glass returns direct status without installing Tor", async () => {
    const cfg = loadConfig({ WALLET_SIGNER_TOR_BREAKGLASS: "1" });
    const status = await assertTransport(cfg);
    assert.equal(status.proxy, "bypassed");
    assert.equal(torRoutingEndpoint(), undefined);
    assert.equal(http.globalAgent, nativeHttpAgent);
    installTorProcessRouting("127.0.0.1:1");
    await assertTransport(cfg);
    assert.equal(torRoutingEndpoint(), undefined, "status also matches an already-routed process");
});

test("release signer refuses developer bypass", async () => {
    await assert.rejects(
        assertTransport({ ...loadConfig({ WALLET_SIGNER_TOR_BREAKGLASS: "1" }), release: true }),
        /refused/,
    );
});

test("explicit startup route survives conflicting signer initialization and routes ordinary wallet requests", async () => {
    const origin = await originServer();
    const proxy = await fakeSocks(origin.port);
    try {
        const env = { WALLET_TOR: "1", WALLET_TOR_SOCKS: proxy.endpoint, WALLET_SIGNER_TOR_BREAKGLASS: "1" };
        bootProcessTor(env, () => {});
        await assert.rejects(assertTransport(loadConfig(env)), /conflicts/);
        assert.equal(torRoutingEndpoint(), proxy.endpoint);
        assert.equal(await (await fetch("http://ordinary-wallet.invalid/hello")).text(), "hello via socks");
        assert.equal(proxy.targets.at(-1)?.host, "ordinary-wallet.invalid");
    } finally {
        uninstallTorProcessRouting();
        origin.server.closeAllConnections();
        await Promise.all([
            new Promise<void>((r) => origin.server.close(() => r())),
            new Promise<void>((r) => proxy.server.close(() => r())),
        ]);
    }
});

test("a connected SOCKS endpoint needs its own exit proof before signing", async () => {
    const origin = await originServer();
    const proxy = await fakeSocks(origin.port);
    try {
        const cfg = loadConfig({ WALLET_TOR_SOCKS: proxy.endpoint });
        assert.equal(installedRpcRoute(), "direct");
        assert.match((await assertTransport(cfg, { probeExit: false })).detail, /exit unverified/);
        assert.equal(installedRpcRoute(), "socks");
        await assert.rejects(verifySigningRoute({ ...cfg, torSocks: "127.0.0.1:1" }), /does not match/);
        await verifySigningRoute(cfg, {
            exitCheck: async (endpoint) => {
                assert.equal(endpoint, proxy.endpoint);
                return { tor: true, detail: "fixture exit confirmed" };
            },
        });
        assert.equal(installedRpcRoute(), "tor");
        await assert.rejects(
            verifySigningRoute(cfg, { exitCheck: async () => ({ tor: false, detail: "fixture outage" }) }),
            /fixture outage/,
        );
        assert.equal(installedRpcRoute(), "socks");
    } finally {
        uninstallTorProcessRouting();
        origin.server.closeAllConnections();
        await Promise.all([
            new Promise<void>((r) => origin.server.close(() => r())),
            new Promise<void>((r) => proxy.server.close(() => r())),
        ]);
    }
});

test("boot routing is reported as Tor once the background exit check confirms it, and not after a failed check", async () => {
    assert.equal(
        await verifyProcessTorExit(async () => ({ tor: true, detail: "unused" })),
        false,
        "no routing, no Tor",
    );
    assert.equal(processTorExitState().state, "unchecked");
    try {
        installTorProcessRouting("127.0.0.1:9");
        assert.equal(installedRpcRoute(), "socks", "boot routing starts unverified");
        let calls = 0;
        const confirm = async (endpoint: string) => {
            calls += 1;
            assert.equal(endpoint, "127.0.0.1:9");
            return { tor: true, detail: "fixture exit confirmed" };
        };
        const pending = verifyProcessTorExit(confirm);
        assert.equal(processTorExitState().state, "checking");
        assert.equal(await verifyProcessTorExit(confirm), true, "a concurrent read shares the same check");
        assert.equal(await pending, true);
        assert.equal(calls, 1);
        assert.equal(processTorExitState().state, "verified");
        assert.equal(installedRpcRoute(), "tor");
    } finally {
        uninstallTorProcessRouting();
    }
    try {
        installTorProcessRouting("127.0.0.1:9");
        assert.equal(
            await verifyProcessTorExit(async () => ({ tor: false, detail: "fixture: not a Tor exit" })),
            false,
        );
        assert.deepEqual(processTorExitState(), { state: "failed", detail: "fixture: not a Tor exit" });
        assert.equal(installedRpcRoute(), "socks");
    } finally {
        uninstallTorProcessRouting();
    }
});

test("external redirects cannot reach local/private services; explicit loopback still works", async () => {
    const origin = await originServer();
    const proxy = await fakeSocks(origin.port);
    try {
        installTorProcessRouting(proxy.endpoint);
        for (const host of [
            "127.0.0.1",
            "[::1]",
            "localhost",
            "127.1",
            "10.0.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "[::ffff:127.0.0.1]",
            "[fc00::1]",
        ]) {
            const hits = origin.hosts.length;
            await assert.rejects(
                fetch(
                    `http://external.example/redirect-to?url=${encodeURIComponent(`http://${host}:${origin.port}/secret`)}`,
                ),
                /cross-origin redirect refused/,
            );
            assert.equal(origin.hosts.length, hits + 1, "only the external origin was reached");
        }
        const direct = await fetch(`http://127.0.0.1:${origin.port}/hello`);
        assert.equal(await direct.text(), "hello via socks");
    } finally {
        uninstallTorProcessRouting();
        origin.server.closeAllConnections();
        await Promise.all([
            new Promise<void>((resolve) => origin.server.close(() => resolve())),
            new Promise<void>((resolve) => proxy.server.close(() => resolve())),
        ]);
    }
});

test("processTorPlan: explicit opt-in, Railgun signer auto-on, and the off cases", () => {
    assert.deepEqual(processTorPlan({ WALLET_TOR: "1" }), {
        enabled: true,
        socks: "127.0.0.1:9050",
        reason: "WALLET_TOR=1",
    });
    assert.equal(
        processTorPlan({ WALLET_TOR: "1", WALLET_TOR_SOCKS: "10.0.0.2:9150", WALLET_SIGNER_TOR_SOCKS: "x:1" }).socks,
        "10.0.0.2:9150",
    );
    assert.equal(
        loadConfig({ WALLET_TOR_SOCKS: "10.0.0.2:9150", WALLET_SIGNER_TOR_SOCKS: "x:1" }).torSocks,
        "10.0.0.2:9150",
    );
    assert.equal(
        processTorPlan({ WALLET_TOR: "1", WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:9150" }).socks,
        "127.0.0.1:9150",
    );

    // The real Railgun signer requires Tor anyway: route from startup.
    assert.equal(processTorPlan({ WALLET_SIGNER_ENABLED: "1" }).enabled, true);
    assert.equal(processTorPlan({ WALLET_SIGNER_ENABLED: "1", WALLET_SHIELDED_BACKEND: "railgun" }).enabled, true);
    // Explicit WALLET_TOR=1 wins over a signer break-glass.
    assert.equal(processTorPlan({ WALLET_TOR: "1", WALLET_SIGNER_TOR_BREAKGLASS: "1" }).enabled, true);

    for (const env of [
        {},
        { WALLET_TOR: "0", WALLET_SIGNER_ENABLED: "1" },
        { WALLET_SIGNER_ENABLED: "0" },
        { WALLET_SIGNER_ENABLED: "1", WALLET_SHIELDED_BACKEND: "mock" },
        { WALLET_SIGNER_ENABLED: "1", WALLET_SIGNER_TOR_BREAKGLASS: "1" },
        { WALLET_TOR: "yes" },
    ]) {
        assert.equal(processTorPlan(env).enabled, false, JSON.stringify(env));
    }
});

test("isLoopbackHost: only loopback stays direct", () => {
    for (const host of [
        "localhost",
        "LOCALHOST",
        "api.localhost",
        "127.0.0.1",
        "127.8.9.10",
        "::1",
        "[::1]",
        "localhost.",
    ]) {
        assert.equal(isLoopbackHost(host), true, host);
    }
    for (const host of [
        "10.0.0.1",
        "192.168.1.5",
        "0.0.0.0",
        "example.com",
        "localhost.evil.com",
        "abc.onion",
        "::2",
        "128.0.0.1",
    ]) {
        assert.equal(isLoopbackHost(host), false, host);
    }
});

test("bootProcessTor installs routing only when the plan is on", () => {
    const lines: string[] = [];
    assert.equal(bootProcessTor({}, (l) => lines.push(l)).enabled, false);
    assert.equal(torRoutingEndpoint(), undefined);
    // Tor off: fetch is only wrapped to record egress (route "direct").
    assert.equal(globalThis.fetch.name, "egressFetch");

    assert.equal(
        bootProcessTor({ WALLET_TOR: "1", WALLET_TOR_SOCKS: "127.0.0.1:1" }, (l) => lines.push(l)).enabled,
        true,
    );
    assert.equal(torRoutingEndpoint(), "127.0.0.1:1");
    assert.equal(globalThis.fetch.name, "torFetch", "Tor replaces the direct tap");
    assert.match(lines.join("\n"), /SOCKS5 127\.0\.0\.1:1.*no direct fallback/);
    uninstallTorProcessRouting();
    assert.equal(globalThis.fetch, nativeFetch, "uninstall goes back to the native fetch, not the tap");
});

test("installTorProcessRouting refuses a malformed SOCKS endpoint", () => {
    assert.throws(() => installTorProcessRouting("no-port"), /invalid SOCKS endpoint/);
    assert.throws(() => installTorProcessRouting("127.0.0.1:99999"), /invalid SOCKS port/);
    assert.equal(torRoutingEndpoint(), undefined);
});

test("fetch, http.get (axios path) and ethers RPC all tunnel through SOCKS with remote DNS", async () => {
    const origin = await originServer();
    const socks = await fakeSocks(origin.port);
    try {
        installTorProcessRouting(socks.endpoint);

        // Global fetch: x402 paid APIs, Railgun POI checks.
        const res = await fetch("http://paid-api.invalid/weather");
        assert.equal(res.status, 200);
        assert.equal(await res.text(), "hello via socks");
        assert.equal(res.url, "http://paid-api.invalid/weather");

        // Default http agent: axios / @whatwg-node fetch inside the Railgun SDK.
        const viaHttp = await httpGet("http://ppoi.invalid:8080/x");
        assert.equal(viaHttp.body, "hello via socks");

        // ethers JSON-RPC: wallet reads, Uniswap quotes and swaps.
        const provider = new JsonRpcProvider("http://sepolia-rpc.invalid/rpc", undefined, { staticNetwork: true });
        assert.equal(await provider.send("eth_chainId", []), "0xaa36a7");
        provider.destroy();

        // Hostnames reach the proxy unresolved (ATYP 0x03): DNS happens inside Tor.
        assert.deepEqual(
            socks.targets.map((t) => `${t.atyp}:${t.host}:${t.port}`),
            ["3:paid-api.invalid:80", "3:ppoi.invalid:8080", "3:sepolia-rpc.invalid:80"],
        );
        assert.deepEqual(origin.hosts, ["paid-api.invalid", "ppoi.invalid:8080", "sepolia-rpc.invalid"]);
    } finally {
        socks.server.close();
        origin.server.close();
    }
});

test("routed fetch follows redirects, honors redirect:error, decodes gzip, and posts bodies", async () => {
    const origin = await originServer();
    const socks = await fakeSocks(origin.port);
    try {
        installTorProcessRouting(socks.endpoint);

        const followed = await fetch("http://api.invalid/redirect");
        assert.equal(await followed.text(), "hello via socks");
        assert.equal(followed.redirected, true);
        assert.equal(followed.url, "http://api.invalid/hello");

        await assert.rejects(fetch("http://api.invalid/redirect", { redirect: "error" }), /redirect .* refused/);

        const manual = await fetch("http://api.invalid/redirect", { redirect: "manual" });
        assert.equal(manual.status, 302);

        const gz = await fetch("http://api.invalid/gzip");
        assert.equal(await gz.text(), "compressed via socks");
        assert.equal(gz.headers.get("content-encoding"), null);

        const posted = await fetch("http://api.invalid/rpc", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "eth_chainId", params: [] }),
        });
        assert.deepEqual(await posted.json(), { jsonrpc: "2.0", id: 7, result: "0xaa36a7" });
    } finally {
        socks.server.close();
        origin.server.close();
    }
});

test("loopback traffic stays direct (approval bridge, local paid APIs)", async () => {
    const origin = await originServer();
    const socks = await fakeSocks(origin.port);
    try {
        installTorProcessRouting(socks.endpoint);
        assert.equal(await (await fetch(`http://127.0.0.1:${origin.port}/hello`)).text(), "hello via socks");
        assert.equal((await httpGet(`http://localhost:${origin.port}/hello`)).body, "hello via socks");
        const provider = new JsonRpcProvider(`http://127.0.0.1:${origin.port}/rpc`, undefined, { staticNetwork: true });
        assert.equal(await provider.send("eth_chainId", []), "0xaa36a7");
        provider.destroy();
        assert.equal(socks.targets.length, 0);
    } finally {
        socks.server.close();
        origin.server.close();
    }
});

test("fails closed: a dead proxy errors every client and nothing goes direct", async (t) => {
    const lan = lanAddress();
    const origin = http.createServer((_req, res) => res.end("LEAKED"));
    let hits = 0;
    origin.on("request", () => (hits += 1));
    await new Promise<void>((resolve) => origin.listen(0, "0.0.0.0", resolve));
    const port = (origin.address() as AddressInfo).port;
    try {
        installTorProcessRouting("127.0.0.1:1");
        const target = lan ? `http://${lan}:${port}` : "http://direct-target.invalid";

        await assert.rejects(fetch(`${target}/x`), /fetch failed/);
        await assert.rejects(httpGet(`${target}/x`), /ECONNREFUSED/);
        const provider = new JsonRpcProvider(`${target}/rpc`, undefined, { staticNetwork: true });
        await assert.rejects(provider.send("eth_chainId", []));
        provider.destroy();

        if (!lan) t.diagnostic("no non-loopback IPv4 interface; direct-leak counter not exercised");
        assert.equal(hits, 0, "a request reached the origin without Tor");
    } finally {
        origin.close();
    }
});

test("non-http(s) fetch targets are refused rather than sent around Tor", async () => {
    installTorProcessRouting("127.0.0.1:1");
    await assert.rejects(fetch("ftp://files.invalid/x"), /cannot be routed through Tor/);
});

test("uninstall restores the native fetch and agents; repeated installs must use the same endpoint", () => {
    installTorProcessRouting("127.0.0.1:1");
    installTorProcessRouting("127.0.0.1:1");
    assert.throws(() => installTorProcessRouting("127.0.0.1:2"), /Tor SOCKS endpoint mismatch/);
    assert.equal(torRoutingEndpoint(), "127.0.0.1:1");
    assert.notEqual(globalThis.fetch, nativeFetch);
    assert.notEqual(http.globalAgent, nativeHttpAgent);
    uninstallTorProcessRouting();
    assert.equal(torRoutingEndpoint(), undefined);
    assert.equal(globalThis.fetch, nativeFetch);
    assert.equal(http.globalAgent, nativeHttpAgent);
});

test("the Waku broadcaster refuses to start while Tor routing is on (libp2p would bypass Tor)", async () => {
    const { WakuBroadcaster } = await import("../../src/shielded/wallet/broadcaster.ts");
    const waku = new WakuBroadcaster(11155111, { trustedFeeSigners: ["0zk1q"], torActive: () => true });
    await assert.rejects(waku.start(), /refused while Tor routing is on/);
});

test("WALLET_SIGNER_WAKU_DIRECT=1 lets the Waku broadcaster start next to Tor, and says it is direct", async () => {
    const { WakuBroadcaster } = await import("../../src/shielded/wallet/broadcaster.ts");
    let starts = 0;
    const fake = {
        WakuBroadcasterClient: {
            start: async () => {
                starts += 1;
            },
            isStarted: () => true,
            stop: async () => undefined,
        },
    };
    const refused = new WakuBroadcaster(11155111, { torActive: () => true, loadWaku: async () => fake as never });
    await assert.rejects(refused.start(), /WALLET_SIGNER_WAKU_DIRECT=1/);
    assert.equal(starts, 0, "refused before the Waku client is touched");
    const direct = new WakuBroadcaster(11155111, {
        wakuDirect: true,
        torActive: () => true,
        loadWaku: async () => fake as never,
    });
    await direct.start();
    assert.equal(starts, 1);
    assert.equal(direct.directUnderTor(), true);
});

test("a bracketed IPv6 SOCKS endpoint parses to the bare address", async () => {
    const { splitEndpoint } = await import("../../src/shielded/tor.ts");
    assert.deepEqual(splitEndpoint("[::1]:9050"), { host: "::1", port: 9050 });
    assert.deepEqual(splitEndpoint("127.0.0.1:9150"), { host: "127.0.0.1", port: 9150 });
});
