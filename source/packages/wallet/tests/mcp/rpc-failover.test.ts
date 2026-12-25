/**
 * RPC failover (src/mcp/rpc-failover.ts, rpcCandidates in src/chains.ts) and
 * the wallet reconnecting after a failed startup (NormalWallet.connect).
 *
 * The bug this guards: one throttled (HTTP 429) or stalled RPC made ethers
 * retry or hang, the wallet never reconnected after a startup failure, and
 * the Pi footer showed "Wallet unavailable" for the whole session.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
    DEFAULT_SEPOLIA_RPC_URL,
    FALLBACK_SEPOLIA_RPC_URL,
    RETIRED_SEPOLIA_RPC_URLS,
    SEPOLIA_CHAIN_ID,
    rpcCandidates,
} from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { FailoverRpcProvider, RpcChainMismatchError, RpcUnavailableError } from "../../src/mcp/rpc-failover.ts";
import { NormalWallet } from "../../src/mcp/wallet.ts";

type Mode = "ok" | "429" | "stall" | "down" | "revert";

interface FakeRpc {
    url: string;
    mode: Mode;
    chainId: number;
    calls: string[];
    close: () => Promise<void>;
}

const servers: FakeRpc[] = [];
after(async () => {
    await Promise.all(servers.map((server) => server.close()));
});

/** A JSON-RPC endpoint whose behaviour the test switches with `mode`. */
async function fakeRpc(mode: Mode, chainId = SEPOLIA_CHAIN_ID, path = "/v2/secret-api-key-123456"): Promise<FakeRpc> {
    const state = { mode, chainId, calls: [] as string[] };
    const server: Server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
            const payload = JSON.parse(body) as { id: number; method: string } | Array<{ id: number; method: string }>;
            const list = Array.isArray(payload) ? payload : [payload];
            state.calls.push(...list.map((entry) => entry.method));
            if (state.mode === "stall") return; // never answers
            if (state.mode === "down") return void res.destroy();
            if (state.mode === "429") return void res.writeHead(429).end('{"error":"Monthly capacity limit exceeded"}');
            const answers = list.map(({ id, method }) => {
                if (method === "eth_chainId") return { jsonrpc: "2.0", id, result: `0x${state.chainId.toString(16)}` };
                if (state.mode === "revert" && method === "eth_call")
                    return { jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted", data: "0x" } };
                if (method === "eth_blockNumber") return { jsonrpc: "2.0", id, result: "0x10" };
                if (method === "eth_getBalance") return { jsonrpc: "2.0", id, result: "0xde0b6b3a7640000" };
                return { jsonrpc: "2.0", id, result: "0x" };
            });
            res.writeHead(200, { "content-type": "application/json" }).end(
                JSON.stringify(Array.isArray(payload) ? answers : answers[0]),
            );
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const fake: FakeRpc = {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
        get mode() {
            return state.mode;
        },
        set mode(value: Mode) {
            state.mode = value;
        },
        chainId,
        calls: state.calls,
        close: () =>
            new Promise<void>((resolve) => {
                server.closeAllConnections();
                server.close(() => resolve());
            }),
    };
    servers.push(fake);
    return fake;
}

const ADDRESS = "0x000000000000000000000000000000000000dEaD";

test("a throttled (HTTP 429) primary fails over at once to the next URL and stays there", async () => {
    const primary = await fakeRpc("429");
    const fallback = await fakeRpc("ok");
    const switches: string[] = [];
    const provider = new FailoverRpcProvider([primary.url, fallback.url], SEPOLIA_CHAIN_ID, {
        onSwitch: (from, to, reason) => switches.push(`${from} -> ${to}: ${reason}`),
    });
    try {
        const started = Date.now();
        assert.equal(await provider.getBalance(ADDRESS), 10n ** 18n);
        assert.ok(Date.now() - started < 3_000, "no 429 backoff loop");
        assert.equal(primary.calls.length, 1, "the 429 endpoint was asked once, not retried");
        assert.equal(provider.activeUrl, fallback.url);
        assert.equal(switches.length, 1);
        assert.match(switches[0]!, /HTTP 429/);
        assert.doesNotMatch(switches.join(" "), /secret-api-key/, "API keys never reach the log line");

        await provider.getBalance(ADDRESS);
        assert.equal(primary.calls.length, 1, "sticky: the next request goes straight to the fallback");
    } finally {
        provider.destroy();
    }
});

test("a stalled primary times out and the request is answered by the fallback", async () => {
    const primary = await fakeRpc("stall");
    const fallback = await fakeRpc("ok");
    const provider = new FailoverRpcProvider([primary.url, fallback.url], SEPOLIA_CHAIN_ID, { timeoutMs: 500 });
    try {
        const started = Date.now();
        assert.equal(await provider.getBlockNumber(), 16);
        assert.ok(Date.now() - started < 3_000, "bounded by the per-request timeout");
    } finally {
        provider.destroy();
    }
});

test("a fallback serving another chain is never used", async () => {
    const primary = await fakeRpc("down");
    const mainnet = await fakeRpc("ok", 1);
    const provider = new FailoverRpcProvider([primary.url, mainnet.url], SEPOLIA_CHAIN_ID, { timeoutMs: 500 });
    try {
        await assert.rejects(provider.getBalance(ADDRESS), (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.match(error.message, /serves chain 1, not 11155111/);
            assert.doesNotMatch(error.message, /secret-api-key/);
            return true;
        });
        assert.deepEqual(mainnet.calls, ["eth_chainId"], "only the chain check reached it");
    } finally {
        provider.destroy();
    }
});

test("a single RPC on the wrong chain reports the mismatch, not an outage", async () => {
    const wrong = await fakeRpc("ok", 1);
    const provider = new FailoverRpcProvider([wrong.url], SEPOLIA_CHAIN_ID);
    try {
        await assert.rejects(provider.verify(), RpcChainMismatchError);
        await assert.rejects(provider.verify(), /does not match configured chainId 11155111/);
    } finally {
        provider.destroy();
    }
});

test("a JSON-RPC error (a revert) is returned to the caller, not treated as an outage", async () => {
    const primary = await fakeRpc("revert");
    const fallback = await fakeRpc("ok");
    const provider = new FailoverRpcProvider([primary.url, fallback.url], SEPOLIA_CHAIN_ID);
    try {
        await assert.rejects(provider.call({ to: ADDRESS, data: "0x" }), /revert/);
        assert.equal(provider.activeUrl, primary.url, "no failover on an answered request");
        assert.ok(!fallback.calls.includes("eth_call"));
    } finally {
        provider.destroy();
    }
});

test("every URL down: one RpcUnavailableError naming each host, without keys", async () => {
    const a = await fakeRpc("down");
    const b = await fakeRpc("429");
    const provider = new FailoverRpcProvider([a.url, b.url], SEPOLIA_CHAIN_ID, { timeoutMs: 500 });
    try {
        await assert.rejects(provider.getBalance(ADDRESS), (error: unknown) => {
            assert.ok(error instanceof RpcUnavailableError, String(error));
            assert.equal(error.failures.length, 2);
            assert.doesNotMatch(error.message, /secret-api-key/);
            return true;
        });
    } finally {
        provider.destroy();
    }
});

test("rpcCandidates: team endpoints back each other up; a user's own RPC never falls back to ours", () => {
    assert.deepEqual(rpcCandidates(SEPOLIA_CHAIN_ID, DEFAULT_SEPOLIA_RPC_URL, {}), [
        DEFAULT_SEPOLIA_RPC_URL,
        FALLBACK_SEPOLIA_RPC_URL,
    ]);
    assert.deepEqual(rpcCandidates(SEPOLIA_CHAIN_ID, FALLBACK_SEPOLIA_RPC_URL, {}), [
        FALLBACK_SEPOLIA_RPC_URL,
        DEFAULT_SEPOLIA_RPC_URL,
    ]);
    const [retired] = [...RETIRED_SEPOLIA_RPC_URLS];
    assert.deepEqual(
        rpcCandidates(SEPOLIA_CHAIN_ID, retired!, {}),
        [DEFAULT_SEPOLIA_RPC_URL, FALLBACK_SEPOLIA_RPC_URL],
        "a saved retired default is skipped, not tried",
    );
    assert.deepEqual(rpcCandidates(SEPOLIA_CHAIN_ID, "https://my-node.example/rpc", {}), [
        "https://my-node.example/rpc",
    ]);
    assert.deepEqual(
        rpcCandidates(SEPOLIA_CHAIN_ID, "https://my-node.example/rpc", {
            WALLET_RPC_FALLBACK_URLS: " https://my-backup.example/rpc ,",
        }),
        ["https://my-node.example/rpc", "https://my-backup.example/rpc"],
        "the user's own listed fallbacks",
    );
    assert.match(FALLBACK_SEPOLIA_RPC_URL, /^https:\/\/eth-sepolia\./, "the fallback is a Sepolia endpoint");
});

test("a wallet whose RPC was down at startup reconnects on its own once the RPC answers", async () => {
    const rpc = await fakeRpc("down");
    const dir = mkdtempSync(join(tmpdir(), "pi-failover-"));
    const config = loadConfig({
        WALLET_DIR: dir,
        WALLET_NETWORKS_FILE: join(dir, "networks.json"),
        EVM_CHAIN_ID: String(SEPOLIA_CHAIN_ID),
        EVM_RPC_URL: rpc.url,
    });
    const wallet = await NormalWallet.connect(config, {
        address: ADDRESS,
        unlock: async () => {
            throw new Error("no signing in this test");
        },
    });
    try {
        assert.equal(wallet.connected, false, "startup failed");
        rpc.mode = "ok";
        for (let i = 0; !wallet.connected && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(wallet.connected, true, "reconnected in the background without a restart");
        assert.equal(await wallet.readProvider().getBalance(ADDRESS), 10n ** 18n);
    } finally {
        wallet.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
