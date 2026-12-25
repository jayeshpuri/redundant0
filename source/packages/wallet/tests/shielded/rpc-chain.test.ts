/**
 * The live (Railgun) backend must refuse an RPC whose actual chain differs
 * from the configured one (issue #14). The provider below the engine is
 * pinned with staticNetwork, so without an explicit check a misconfigured
 * RPC URL would be silently operated under the configured chain ID.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { RailgunBackend, type RailgunBackendOptions } from "../../src/shielded/wallet/railgun.ts";
import { startFakeChain, type FakeChain } from "../mcp/helpers/fake-chain.ts";
import { startFakeChainRpc, type FakeChainRpc } from "../mcp/helpers/fake-chain-rpc.ts";
import { assertRpcChainId, readRpcChainId } from "../../src/rpc-chain.ts";

// "Wrong chain" in these tests is Base Sepolia (84532), configured as Sepolia.
let wrongChain: FakeChain;
let sepoliaStub: FakeChainRpc;
let localStub: FakeChainRpc;
const dir = mkdtempSync(join(tmpdir(), "rpc-chain-"));

before(async () => {
    wrongChain = await startFakeChain({ chainId: 84532 });
    sepoliaStub = await startFakeChainRpc(11155111);
    localStub = await startFakeChainRpc(84532);
});

after(async () => {
    await wrongChain.close();
    await sepoliaStub.close();
    await localStub.close();
    rmSync(dir, { recursive: true, force: true });
});

function backendOpts(overrides: Partial<RailgunBackendOptions>): RailgunBackendOptions {
    return {
        dir,
        chainId: 11155111,
        rpcUrls: [wrongChain.url],
        poiNodes: [],
        poiMode: "off",
        broadcastMode: "public_wallet",
        debug: false,
        ...overrides,
    };
}

test("the Railgun backend refuses an RPC on a different chain, before the engine starts", async () => {
    // The RPC is a node on Base Sepolia (84532), the config claims Sepolia (11155111).
    const backend = new RailgunBackend(backendOpts({ chainId: 11155111 }));
    await assert.rejects(
        () => backend.start(),
        (error: unknown) => {
            assert.match(
                error instanceof Error ? error.message : String(error),
                /reports chain 84532.*configured for 11155111/s,
                "the mismatch is named clearly, before anything is signed",
            );
            return true;
        },
    );
});

test("the chain check runs before any heavy engine work", async () => {
    // start() must fail on the mismatch within a second: the engine boot
    // (merkletree DB, snark artifacts, POI) is far slower than eth_chainId.
    const backend = new RailgunBackend(backendOpts({ chainId: 11155111 }));
    const began = Date.now();
    await assert.rejects(() => backend.start());
    assert.ok(Date.now() - began < 5_000, "the RPC check happens first, fail closed and fast");
    rmSync(join(dir, "railgun-db"), { recursive: true, force: true });
});

test("a mainnet RPC chain is refused by the testnet lock before anything else", () => {
    // The constructor check is config-side; the RPC check above is wire-side.
    assert.throws(() => new RailgunBackend(backendOpts({ chainId: 1 })), /not a test network/);
});

const MARKERS = ["USERMARKER", "PASSMARKER", "PATHMARKER", "QUERYMARKER"];
const withMarkers = (url: string) => {
    const u = new URL(url);
    return `${u.protocol}//USERMARKER:PASSMARKER@${u.host}/v2/PATHMARKER?apikey=QUERYMARKER`;
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

test("a chain mismatch names the RPC by host only: no userinfo, path or query (#29)", async () => {
    const url = withMarkers(localStub.url);
    await assert.rejects(
        () => assertRpcChainId(url, 11155111, "the signer"),
        (error: unknown) => {
            const text = messageOf(error);
            assert.match(text, /reports chain 84532/);
            assert.match(text, /configured for 11155111/);
            assert.ok(text.includes(new URL(localStub.url).host), "the host still identifies the endpoint");
            for (const marker of MARKERS) assert.ok(!text.includes(marker), `${marker} leaked: ${text}`);
            return true;
        },
    );
});

test("an unreachable RPC is reported without its credentials either", async () => {
    await assert.rejects(
        () => readRpcChainId("http://USERMARKER:PASSMARKER@127.0.0.1:1/v2/PATHMARKER?apikey=QUERYMARKER"),
        (error: unknown) => {
            const text = messageOf(error);
            assert.match(text, /cannot read the chain ID of RPC 127\.0\.0\.1:1/);
            for (const marker of MARKERS) assert.ok(!text.includes(marker), `${marker} leaked: ${text}`);
            return true;
        },
    );
});

test("the Railgun start error carries no URL credentials (#29)", async () => {
    const backend = new RailgunBackend(backendOpts({ chainId: 11155111, rpcUrls: [withMarkers(localStub.url)] }));
    await assert.rejects(
        () => backend.start(),
        (error: unknown) => {
            for (const marker of MARKERS) assert.ok(!messageOf(error).includes(marker));
            return true;
        },
    );
});

test("a correct primary with a wrong-chain fallback RPC is refused at start (#30)", async () => {
    const backend = new RailgunBackend(backendOpts({ chainId: 11155111, rpcUrls: [sepoliaStub.url, localStub.url] }));
    await assert.rejects(() => backend.start(), /reports chain 84532.*configured for 11155111/s);
});

test("simulate() never trusts a result from an RPC on another chain (#30)", async () => {
    const backend = new RailgunBackend(backendOpts({ chainId: 11155111, rpcUrls: [localStub.url] }));
    const before = localStub.methods.length;
    const result = await backend.simulate({
        raw: { to: "0x0000000000000000000000000000000000000001", data: "0x" },
    } as never);
    assert.equal(result.ok, false);
    assert.match(result.reason ?? "", /reports chain 84532/);
    assert.deepEqual(localStub.methods.slice(before), ["eth_chainId"], "no eth_call was sent to the wrong chain");
});

test("simulate() on a matching RPC still runs the call", async () => {
    const backend = new RailgunBackend(backendOpts({ chainId: 11155111, rpcUrls: [sepoliaStub.url] }));
    const result = await backend.simulate({
        raw: { to: "0x0000000000000000000000000000000000000001", data: "0x" },
    } as never);
    assert.equal(result.ok, true);
    assert.ok(sepoliaStub.methods.includes("eth_call"));
});
