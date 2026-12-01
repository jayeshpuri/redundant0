import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { startTorBridge } from "../src/runtime/tor.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { createSandboxedBashOperations, initializeRuntime, probeRuntime, resetRuntime } from "../src/runtime.ts";

async function listen(server: Server): Promise<number> {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    return address.port;
}

async function close(server: Server): Promise<void> {
    (server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
}

test("Tor bridge sends HTTP and CONNECT destinations through SOCKS with remote names", async (t) => {
    const destinations: string[] = [];
    const target = createHttpServer((_request, response) => response.end("through-tor"));
    const targetPort = await listen(target);
    t.after(() => close(target));
    let tlsPort: number | undefined;
    const certificateDir = mkdtempSync(join(tmpdir(), "sandbox-tor-tls-"));
    t.after(() => rmSync(certificateDir, { recursive: true, force: true }));
    try {
        const keyPath = join(certificateDir, "key.pem");
        const certificatePath = join(certificateDir, "cert.pem");
        execFileSync(
            "openssl",
            [
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                keyPath,
                "-out",
                certificatePath,
                "-subj",
                "/CN=tls.invalid",
                "-days",
                "1",
            ],
            { stdio: "ignore" },
        );
        const tlsTarget = createHttpsServer(
            { key: readFileSync(keyPath), cert: readFileSync(certificatePath) },
            (_request, response) => response.end("through-tor-tls"),
        );
        tlsPort = await listen(tlsTarget);
        t.after(() => close(tlsTarget));
    } catch {
        t.diagnostic("OpenSSL unavailable; skipping the local TLS fixture");
    }
    const socks = createServer((client) => {
        client.on("error", () => {});
        let phase = 0;
        let buffered = Buffer.alloc(0);
        client.on("data", (chunk) => {
            buffered = Buffer.concat([buffered, chunk]);
            if (phase === 0 && buffered.length >= 3) {
                assert.deepEqual([...buffered.subarray(0, 3)], [5, 1, 2]);
                buffered = buffered.subarray(3);
                client.write(Buffer.from([5, 2]));
                phase = 1;
            }
            if (phase === 1 && buffered.length >= 2) {
                const usernameLength = buffered[1]!;
                if (buffered.length < 3 + usernameLength) return;
                const passwordLength = buffered[2 + usernameLength]!;
                if (buffered.length < 3 + usernameLength + passwordLength) return;
                assert.equal(
                    buffered.subarray(2, 2 + usernameLength).toString(),
                    buffered.subarray(3 + usernameLength, 3 + usernameLength + passwordLength).toString(),
                );
                buffered = buffered.subarray(3 + usernameLength + passwordLength);
                client.write(Buffer.from([1, 0]));
                phase = 2;
            }
            if (phase === 2 && buffered.length >= 7 + buffered[4]!) {
                const length = buffered[4]!;
                const destination = buffered.subarray(5, 5 + length).toString();
                destinations.push(`${destination}:${buffered.readUInt16BE(5 + length)}`);
                buffered = buffered.subarray(7 + length);
                const remotePort = destination === "tls.invalid" ? tlsPort! : targetPort;
                const remote = connect(remotePort, "127.0.0.1", () => {
                    client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, remotePort >> 8, remotePort & 255]));
                    if (buffered.length) remote.write(buffered);
                    client.removeAllListeners("data");
                    client.pipe(remote).pipe(client);
                });
                remote.once("error", () => client.destroy());
                phase = 3;
            }
        });
    });
    const socksPort = await listen(socks);
    t.after(() => close(socks));
    const bridge = await startTorBridge(`tor://127.0.0.1:${socksPort}`);
    t.after(() => bridge.close());
    const proxy = new URL(bridge.url);

    const responseBody = await new Promise<string>((resolve, reject) => {
        const request = httpRequest(
            {
                hostname: proxy.hostname,
                port: proxy.port,
                method: "GET",
                path: "http://example.invalid/demo",
                headers: { Host: "example.invalid" },
            },
            (response) => {
                assert.equal(response.statusCode, 200);
                let body = "";
                response.on("data", (chunk) => {
                    body += chunk;
                });
                response.on("end", () => resolve(body));
            },
        );
        request.once("error", reject);
        request.end();
    });
    assert.equal(responseBody, "through-tor");
    const tunneled = await new Promise<string>((resolve, reject) => {
        const client = connect(Number(proxy.port), proxy.hostname);
        let data = "";
        let sentRequest = false;
        client.once("error", reject);
        client.on("data", (chunk) => {
            data += chunk.toString();
            if (!sentRequest && data.includes("200 Connection Established")) {
                sentRequest = true;
                client.write("GET /tunnel HTTP/1.1\r\nHost: example.invalid\r\nConnection: close\r\n\r\n");
            }
            if (data.includes("through-tor")) {
                client.destroy();
                resolve(data);
            }
        });
        client.once("connect", () =>
            client.write("CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid:443\r\n\r\n"),
        );
    });
    assert.match(tunneled, /through-tor/);
    assert.deepEqual(destinations, ["example.invalid:80", "example.invalid:443"]);

    const config = {
        ...DEFAULT_CONFIG,
        network: {
            ...DEFAULT_CONFIG.network,
            allowBashNetwork: true,
            allowedDomains: ["example.invalid", "tls.invalid"],
            torSocksEndpoint: `tor://127.0.0.1:${socksPort}`,
        },
    };
    const runtime = probeRuntime();
    t.after(() => resetRuntime(runtime));
    await initializeRuntime(runtime, config, process.cwd());
    let sandboxOutput = "";
    const sandboxResult = await createSandboxedBashOperations({
        runtime,
        config,
        cwd: process.cwd(),
        shellPath: "/bin/sh",
    }).exec("curl --max-time 5 --silent --show-error http://example.invalid/demo", process.cwd(), {
        timeout: 8,
        onData: (chunk) => {
            sandboxOutput += chunk.toString();
        },
    });
    assert.equal(sandboxResult.exitCode, 0, sandboxOutput);
    assert.equal(sandboxOutput, "through-tor");
    assert.deepEqual(destinations, ["example.invalid:80", "example.invalid:443", "example.invalid:80"]);
    if (tlsPort) {
        let tlsOutput = "";
        const tlsResult = await createSandboxedBashOperations({
            runtime,
            config,
            cwd: process.cwd(),
            shellPath: "/bin/sh",
        }).exec("curl -k --max-time 5 --silent --show-error https://tls.invalid/demo", process.cwd(), {
            timeout: 8,
            onData: (chunk) => {
                tlsOutput += chunk.toString();
            },
        });
        assert.equal(tlsResult.exitCode, 0, tlsOutput);
        assert.equal(tlsOutput, "through-tor-tls");
        assert.equal(destinations.at(-1), "tls.invalid:443");
    }
});

test("Tor configuration fails closed when the SOCKS listener is absent", async () => {
    await assert.rejects(startTorBridge("tor://example.com:9050"), /must be tor/);
    const server = createServer();
    const port = await listen(server);
    await close(server);
    await assert.rejects(startTorBridge(`tor://127.0.0.1:${port}`));
    const impostor = createServer((socket) => socket.once("data", () => socket.end(Buffer.from([5, 255]))));
    const impostorPort = await listen(impostor);
    try {
        await assert.rejects(startTorBridge(`tor://127.0.0.1:${impostorPort}`), /rejected the handshake/);
    } finally {
        await close(impostor);
    }
});
