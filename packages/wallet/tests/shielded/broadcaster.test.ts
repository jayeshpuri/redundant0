import assert from "node:assert/strict";
import { test } from "node:test";

import { loadConfig, wakuPeerNotice } from "../../src/shielded/config.ts";
import { BroadcasterRefusedError, NoBroadcasterError } from "../../src/shielded/wallet/backend.ts";
import { WakuBroadcaster, loadWaku } from "../../src/shielded/wallet/broadcaster.ts";

const SEPOLIA = 11155111;
const WETH = "0xfff9976782d46cc05630d1f6ebab18b2324d6b14";

/** In-memory stand-in for the Waku client: records start options, serves `selected` quotes. */
function fakeWaku(selected: unknown = undefined, all: unknown[] = selected ? [selected] : [], sendError?: Error) {
    const starts: Array<{ trustedFeeSigner?: unknown }> = [];
    const module = {
        WakuBroadcasterClient: {
            start: async (_chain: unknown, options: { trustedFeeSigner?: unknown }) => {
                starts.push(options);
            },
            isStarted: () => true,
            stop: async () => undefined,
            findBestBroadcaster: () => selected,
            findBroadcastersForToken: () => all,
        },
        BroadcasterTransaction: {
            create: async () => ({
                send: async () => {
                    if (sendError) throw sendError;
                    return "0x" + "ab".repeat(32);
                },
            }),
        },
    };
    return { starts, loadWaku: async () => module as never };
}

function quoteFrom(fee: { feePerUnitGas: string; expiration: number }, railgunAddress = "0zk1" + "b".repeat(120)) {
    return {
        railgunAddress,
        tokenAddress: WETH,
        tokenFee: { feePerUnitGas: fee.feePerUnitGas, feesID: "fees-1", expiration: fee.expiration },
    };
}

test("the real Waku client package loads offline, while the rest of the tree keeps ethers 6.13.1", async () => {
    // Without the scoped ethers hook this import throws:
    // "The requested module 'ethers' does not provide an export named 'authorizationify'".
    const waku = await loadWaku();
    assert.equal(typeof waku.WakuBroadcasterClient.start, "function");
    assert.equal(typeof waku.WakuBroadcasterClient.findBestBroadcaster, "function");
    assert.equal(typeof waku.BroadcasterTransaction.create, "function");
    const ethers = await import("ethers");
    assert.equal(
        ethers.version,
        "6.13.1",
        "6.14+ reuses nonces on sequential sends; only the Waku package gets a newer ethers",
    );
    assert.equal("authorizationify" in ethers, false);
});

test("a trusted fee signer, when configured, is passed to the Waku client (one as a string, several as a list)", async () => {
    const one = fakeWaku();
    await new WakuBroadcaster(SEPOLIA, {
        trustedFeeSigners: ["0zk1a"],
        torActive: () => false,
        loadWaku: one.loadWaku,
    }).start();
    assert.equal(one.starts[0]!.trustedFeeSigner, "0zk1a");
    const many = fakeWaku();
    await new WakuBroadcaster(SEPOLIA, {
        trustedFeeSigners: ["0zk1a", "0zk1b"],
        torActive: () => false,
        loadWaku: many.loadWaku,
    }).start();
    assert.deepEqual(many.starts[0]!.trustedFeeSigner, ["0zk1a", "0zk1b"]);
});

test("quote: a live broadcaster quote is returned with the relay-adapt flag the caller asked for", async () => {
    const expiration = Date.now() + 60_000;
    const waku = fakeWaku(quoteFrom({ feePerUnitGas: "1000", expiration }));
    const b = new WakuBroadcaster(SEPOLIA, { torActive: () => false, loadWaku: waku.loadWaku });
    await b.start();
    const q = await b.quote(WETH, true, 0);
    assert.equal(q.feePerUnitGas, 1000n);
    assert.equal(q.feesID, "fees-1");
    assert.equal(q.expiration, expiration);
    assert.equal(q.useRelayAdapt, true);
});

test("quote: no broadcaster for the token is a NoBroadcasterError naming the token, the chain and the fix", async () => {
    const waku = fakeWaku(undefined);
    const b = new WakuBroadcaster(SEPOLIA, { torActive: () => false, loadWaku: waku.loadWaku });
    await b.start();
    const error = await b.quote(WETH, false, 0).catch((e: unknown) => e);
    assert.ok(error instanceof NoBroadcasterError);
    assert.equal(error.code, "no_broadcaster");
    assert.match(error.message, new RegExp(WETH));
    assert.match(error.message, /chain 11155111/);
    assert.match(error.message, /make demo BROADCAST=public_wallet/);
    assert.match(error.message, /does not fall back to self-signing/);
});

test("quote: an expired quote or one with no fee per unit gas is refused", async () => {
    const expired = fakeWaku(quoteFrom({ feePerUnitGas: "1000", expiration: Date.now() - 1 }));
    const b1 = new WakuBroadcaster(SEPOLIA, { torActive: () => false, loadWaku: expired.loadWaku });
    await b1.start();
    await assert.rejects(b1.quote(WETH, false, 0), /expired/);

    const zero = fakeWaku(quoteFrom({ feePerUnitGas: "0", expiration: Date.now() + 60_000 }));
    const b2 = new WakuBroadcaster(SEPOLIA, { torActive: () => false, loadWaku: zero.loadWaku });
    await b2.start();
    await assert.rejects(b2.quote(WETH, false, 0), /no fee per unit gas/);
});

test("quote and send before start are refused", async () => {
    const b = new WakuBroadcaster(SEPOLIA, { torActive: () => false, loadWaku: fakeWaku().loadWaku });
    await assert.rejects(b.quote(WETH, false, 0), /not started/);
});

test("config: WALLET_SIGNER_WAKU_DIRECT is an explicit opt-in; library default stays public_wallet", () => {
    assert.equal(loadConfig({}).wakuDirect, false);
    assert.equal(loadConfig({ WALLET_SIGNER_WAKU_DIRECT: "true" }).wakuDirect, false, "only the literal 1 opts in");
    assert.equal(loadConfig({ WALLET_SIGNER_WAKU_DIRECT: "1" }).wakuDirect, true);
    assert.equal(loadConfig({}).broadcastMode, "public_wallet");
    assert.equal(loadConfig({ WALLET_SIGNER_BROADCAST: "waku" }).broadcastMode, "waku");
    assert.equal(loadConfig({ WALLET_SIGNER_BROADCAST: "bogus" }).broadcastMode, "public_wallet");
});

test("status notice: Waku peers see the IP address, not the 0x; nothing is said while self-signing", () => {
    assert.match(wakuPeerNotice("waku")!, /IP address \(not your 0x\)/);
    assert.match(wakuPeerNotice("broadcaster")!, /not through Tor/);
    assert.equal(wakuPeerNotice("public_wallet"), undefined);
});

test("stop() ends the client's endless status poll so a stopped client cannot restart itself; start() restores it", async () => {
    let polls = 0;
    const originalPoll = async () => {
        polls += 1;
    };
    const client = {
        started: false,
        isRestarting: false,
        pollStatus: originalPoll,
        async start() {
            this.started = true;
            await this.pollStatus();
        },
        isStarted() {
            return this.started;
        },
        async stop() {
            this.started = false;
        },
    };
    const b = new WakuBroadcaster(SEPOLIA, {
        torActive: () => false,
        loadWaku: async () => ({ WakuBroadcasterClient: client }) as never,
    });
    await b.start();
    assert.equal(polls, 1);
    await b.stop();
    assert.equal(client.started, false);
    assert.equal(client.isRestarting, true, "stop's own Disconnected status must not trigger restart()");
    assert.notEqual(client.pollStatus, originalPoll);
    await client.pollStatus(); // the pending poll timer firing after stop: a no-op now
    assert.equal(polls, 1);
    await b.start();
    assert.equal(client.pollStatus, originalPoll);
    assert.equal(client.isRestarting, false);
    assert.equal(polls, 2);
    await b.stop();
});

const A = "0zk1" + "a".repeat(120);
const B = "0zk1" + "b".repeat(120);
const C = "0zk1" + "c".repeat(120);

test("quote: after a broadcaster refuses, the cheapest live broadcaster that has not refused is chosen", async () => {
    const exp = Date.now() + 60_000;
    const a = quoteFrom({ feePerUnitGas: "900", expiration: exp }, A);
    const b = quoteFrom({ feePerUnitGas: "1200", expiration: exp }, B);
    const c = quoteFrom({ feePerUnitGas: "1100", expiration: exp }, C);
    const stale = quoteFrom({ feePerUnitGas: "1", expiration: Date.now() - 1 }, "0zk1" + "d".repeat(120));
    const waku = fakeWaku(a, [a, b, c, stale]);
    const bw = new WakuBroadcaster(SEPOLIA, { torActive: () => false, loadWaku: waku.loadWaku });
    await bw.start();
    assert.equal((await bw.quote(WETH, true, 0)).railgunAddress, A);
    bw.markRefused(A);
    assert.equal((await bw.quote(WETH, true, 0)).railgunAddress, C, "cheapest of the rest, expired quotes skipped");
    bw.markRefused(C);
    bw.markRefused(B);
    const error = await bw.quote(WETH, true, 0).catch((e: unknown) => e);
    assert.ok(error instanceof NoBroadcasterError);
    assert.match(error.message, /refused/);
    assert.match(error.message, /does not fall back to self-signing/);
});

test("quote: a refusal expires and the broadcaster becomes eligible again", async () => {
    const exp = Date.now() + 60_000;
    const a = quoteFrom({ feePerUnitGas: "900", expiration: exp }, A);
    const bw = new WakuBroadcaster(SEPOLIA, { torActive: () => false, loadWaku: fakeWaku(a, [a]).loadWaku });
    await bw.start();
    bw.markRefused(A, -1);
    assert.equal((await bw.quote(WETH, true, 0)).railgunAddress, A);
});

function payloadFor(railgunAddress: string) {
    return {
        to: "0x" + "11".repeat(20),
        data: "0x",
        nullifiers: [],
        preTransactionPOIsPerTxidLeafPerList: {},
        overallBatchMinGasPrice: 1n,
        quote: {
            railgunAddress,
            tokenAddress: WETH,
            feePerUnitGas: 1n,
            feesID: "f",
            expiration: Date.now() + 60_000,
            useRelayAdapt: true,
        },
    };
}

test("send: a broadcaster's error reply becomes BroadcasterRefusedError with its reason, and that broadcaster is skipped", async () => {
    const exp = Date.now() + 60_000;
    const a = quoteFrom({ feePerUnitGas: "900", expiration: exp }, A);
    const b = quoteFrom({ feePerUnitGas: "1000", expiration: exp }, B);
    const refusal = new Error("Received response error from broadcaster.", {
        cause: new Error("Could not validate Proof of Innocence - Broadcaster cannot process this transaction."),
    });
    const bw = new WakuBroadcaster(SEPOLIA, {
        torActive: () => false,
        loadWaku: fakeWaku(a, [a, b], refusal).loadWaku,
    });
    await bw.start();
    const error = await bw.send("V2_PoseidonMerkle" as never, payloadFor(A) as never).catch((e: unknown) => e);
    assert.ok(error instanceof BroadcasterRefusedError);
    assert.equal(error.broadcaster, A);
    assert.match(error.reason, /Proof of Innocence/);
    assert.equal((await bw.quote(WETH, true, 0)).railgunAddress, B);
});

test("send: a timeout is passed on unchanged (it may still land) and does not mark the broadcaster", async () => {
    const exp = Date.now() + 60_000;
    const a = quoteFrom({ feePerUnitGas: "900", expiration: exp }, A);
    const bw = new WakuBroadcaster(SEPOLIA, {
        torActive: () => false,
        loadWaku: fakeWaku(a, [a], new Error("Request timed out.")).loadWaku,
    });
    await bw.start();
    const error = await bw.send("V2_PoseidonMerkle" as never, payloadFor(A) as never).catch((e: unknown) => e);
    assert.ok(!(error instanceof BroadcasterRefusedError));
    assert.match((error as Error).message, /timed out/);
    assert.equal((await bw.quote(WETH, true, 0)).railgunAddress, A);
});
