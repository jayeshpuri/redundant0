import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";
import { test } from "node:test";

import type { SignerConfig } from "../../src/shielded/config.ts";
import { assertTransport, checkTransport, socksHandshake } from "../../src/shielded/tor.ts";

const base: SignerConfig = {
    dir: ":memory:",
    chainId: 11155111,
    idleLockMs: 0,
    approvalTimeoutMs: 60_000,
    rpcUrls: ["http://127.0.0.1:1"],
    poiNodes: [],
    poiMode: "off",
    broadcastMode: "public_wallet",
    wakuFeeSigners: [],
    wakuDirect: false,
    confirmations: 1,
    receiptTimeoutMs: 1_000,
    torMode: "docker",
    torSocks: "127.0.0.1:1",
    torBreakglass: false,
    release: false,
    railgunDebug: false,
};

async function fakeSocks(reply: Buffer): Promise<{ server: Server; port: number }> {
    const server = createServer((socket) => {
        socket.once("data", () => socket.end(reply));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return { server, port: address.port };
}

test("SOCKS5 handshake accepts no-auth and user/pass proxies", async () => {
    for (const reply of [Buffer.from([0x05, 0x00]), Buffer.from([0x05, 0x02])]) {
        const { server, port } = await fakeSocks(reply);
        try {
            const result = await socksHandshake(`127.0.0.1:${port}`, 1000);
            assert.equal(result.ok, true, result.detail);
        } finally {
            server.close();
        }
    }
});

test("SOCKS5 handshake rejects a non-proxy or a rejected greeting", async () => {
    const { server, port } = await fakeSocks(Buffer.from([0x04, 0x00]));
    try {
        const result = await socksHandshake(`127.0.0.1:${port}`, 1000);
        assert.equal(result.ok, false);
        assert.match(result.detail, /not a SOCKS5/);
    } finally {
        server.close();
    }
});

test("a missing proxy fails closed", async () => {
    const status = await checkTransport(base, { probeExit: false });
    assert.equal(status.proxy, "down");
    assert.equal(status.ready, false);
    await assert.rejects(() => assertTransport(base, { probeExit: false }), /Tor is not ready/);
});

test("a listening proxy is enough for the cheap per-draft check", async () => {
    const { server, port } = await fakeSocks(Buffer.from([0x05, 0x00]));
    try {
        const status = await checkTransport({ ...base, torSocks: `127.0.0.1:${port}` }, { probeExit: false });
        assert.equal(status.proxy, "up");
        assert.equal(status.ready, true);
        assert.equal(status.exit, "unchecked");
    } finally {
        server.close();
    }
});

test("release builds refuse the break-glass bypass", async () => {
    await assert.rejects(
        () => checkTransport({ ...base, torBreakglass: true, release: true }),
        /refused in release builds/,
    );
});

test("development break-glass is explicit and marked", async () => {
    const status = await checkTransport({ ...base, torBreakglass: true, release: false });
    assert.equal(status.ready, true);
    assert.equal(status.proxy, "bypassed");
    assert.match(status.detail, /BREAK-GLASS/);
});
