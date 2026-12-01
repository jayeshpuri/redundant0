import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
    isOurSeller,
    readState,
    sellerRunning,
    startSeller,
    stateFileFor,
    stateFiles,
    stopSeller,
} from "../../scripts/live/x402.ts";
import { SEPOLIA, TEST_ADDR_1, startFundedChain, type FakeChain } from "../mcp/helpers/fake-chain.ts";
import { startFakeChainRpc } from "../mcp/helpers/fake-chain-rpc.ts";

// Test account #8 of the public test mnemonic: a facilitator on a throwaway chain.
const FACILITATOR_KEY = "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97";
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"; // not a token on the fake chain; the seller only reads it lazily

let chain: FakeChain | undefined;
const dir = mkdtempSync(join(tmpdir(), "live-x402-"));
const stateFile = join(dir, "x402.json");
const logFile = join(dir, "x402.log");
const quiet = () => {};

before(async () => {
    chain = await startFundedChain();
});

after(async () => {
    stopSeller(stateFile, quiet);
    await chain?.close();
    rmSync(dir, { recursive: true, force: true });
});

test("start runs the seller on 127.0.0.1, records 0600 state, and a second start reuses it", async () => {
    const state = await startSeller({
        rpcUrl: chain!.url,
        chainId: SEPOLIA,
        payTo: TEST_ADDR_1,
        facilitatorKey: FACILITATOR_KEY,
        stateFile,
        logFile,
        usdc: USDC,
        log: quiet,
    });
    assert.match(state.url, /^http:\/\/127\.0\.0\.1:\d+\/weather$/);
    assert.equal(state.payTo, TEST_ADDR_1);
    assert.equal(statSync(stateFile).mode & 0o777, 0o600);
    assert.equal(await sellerRunning(readState(stateFile)), true);
    const health = await fetch(state.url.replace("/weather", "/health"));
    assert.equal(health.status, 200);
    const unpaid = await fetch(state.url);
    assert.equal(unpaid.status, 402, "an unpaid request gets the 402 payment requirement");

    const again = await startSeller({
        rpcUrl: chain!.url,
        chainId: SEPOLIA,
        payTo: TEST_ADDR_1,
        facilitatorKey: FACILITATOR_KEY,
        stateFile,
        logFile,
        usdc: USDC,
        log: quiet,
    });
    assert.equal(again.pid, state.pid, "reused, not a second seller");
});

test("stop ends the seller and removes the state; stopping again is harmless", async () => {
    const state = readState(stateFile);
    assert.ok(state);
    assert.equal(stopSeller(stateFile, quiet), true);
    assert.equal(existsSync(stateFile), false);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await sellerRunning(state), false);
    assert.equal(stopSeller(stateFile, quiet), false);
});

test("a stale state file pointing at someone else's pid is never signalled", () => {
    execFileSync("sh", [
        "-c",
        `printf '{"pid":${process.pid},"port":1,"url":"x","payTo":"x","chainId":11155111}' > '${stateFile}'`,
    ]);
    // process.pid is this test runner, not an x402 seller: stop must not kill it.
    assert.equal(stopSeller(stateFile, quiet), true);
    assert.equal(existsSync(stateFile), false);
});

test("the seller check never trusts a pid it cannot identify (macOS has no /proc)", () => {
    assert.equal(isOurSeller(process.pid), false, "this test runner is not the seller");
    assert.equal(
        isOurSeller(process.pid, () => undefined),
        false,
        "an unreadable command line is not ours",
    );
    assert.equal(
        isOurSeller(process.pid, () => "node /somewhere/else.mjs"),
        false,
    );
    assert.equal(
        isOurSeller(process.pid, () => `node ${new URL("../../../apis/src/server.mjs", import.meta.url).pathname}`),
        true,
    );
});

test("a stale state file with this runner's pid is never signalled, with or without a chain", () => {
    const file = join(dir, "stale.json");
    execFileSync("sh", [
        "-c",
        `printf '{"pid":${process.pid},"port":1,"url":"x","payTo":"x","chainId":11155111}' > '${file}'`,
    ]);
    assert.equal(stopSeller(file, quiet), true);
    assert.equal(existsSync(file), false);
});

test("a mainnet chain id is refused before anything starts", async () => {
    await assert.rejects(
        startSeller({
            rpcUrl: "http://127.0.0.1:1",
            chainId: 1,
            payTo: TEST_ADDR_1,
            facilitatorKey: FACILITATOR_KEY,
            stateFile: join(dir, "m.json"),
            logFile,
            log: quiet,
        }),
        /not a test network/,
    );
    assert.equal(existsSync(join(dir, "m.json")), false);
});

test("a different endpoint replaces the running seller instead of reporting it (#28)", async () => {
    const opts = {
        rpcUrl: chain!.url,
        chainId: SEPOLIA,
        payTo: TEST_ADDR_1,
        facilitatorKey: FACILITATOR_KEY,
        stateFile,
        logFile,
        usdc: USDC,
        log: quiet,
    };
    const healthOf = async (state: { url: string; port: number }) =>
        ((await (await fetch(`http://127.0.0.1:${state.port}/health`)).json()) as { endpoint: string }).endpoint;
    try {
        const weather = await startSeller({ ...opts, endpoint: "weather" });
        assert.equal(await healthOf(weather), "weather");

        const blogs = await startSeller({ ...opts, endpoint: "blogs" });
        assert.notEqual(blogs.pid, weather.pid, "weather -> blogs started a new seller");
        assert.equal(blogs.endpoint, "blogs");
        assert.match(blogs.url, /\/blogs$/);
        assert.equal(await healthOf(blogs), "blogs", "the returned URL really serves blogs");
        assert.equal(await sellerRunning(weather), false, "the weather seller was stopped, not leaked");

        const blogsAgain = await startSeller({ ...opts, endpoint: "blogs" });
        assert.equal(blogsAgain.pid, blogs.pid, "the same endpoint is still reused");

        const weatherAgain = await startSeller({ ...opts, endpoint: "weather" });
        assert.notEqual(weatherAgain.pid, blogs.pid, "blogs -> weather started a new seller");
        assert.equal(await healthOf(weatherAgain), "weather");
        assert.equal(readState(stateFile)?.endpoint, "weather");
    } finally {
        stopSeller(stateFile, quiet);
    }
});

test("an RPC on another chain is refused before any seller starts or state is written (#14)", async () => {
    const stub = await startFakeChainRpc(84532);
    const file = join(dir, "wrong-chain.json");
    try {
        await assert.rejects(
            startSeller({
                rpcUrl: stub.url,
                chainId: SEPOLIA,
                payTo: TEST_ADDR_1,
                facilitatorKey: FACILITATOR_KEY,
                stateFile: file,
                logFile,
                usdc: USDC,
                log: quiet,
            }),
            /reports chain 84532.*configured for 11155111/s,
        );
        assert.equal(existsSync(file), false, "no state written");
        assert.deepEqual(stub.methods, ["eth_chainId"], "only the chain was asked; no balance read, no spawn");
    } finally {
        await stub.close();
    }
});

test("make demo runs one seller per endpoint: stateFiles finds each file (and the pre-split x402.json), nothing else", () => {
    const walletDir = mkdtempSync(join(tmpdir(), "live-x402-files-"));
    try {
        assert.deepEqual(stateFiles(walletDir), []);
        for (const name of [
            "x402-weather.json",
            "x402-blogs.json",
            "x402.json",
            "x402.log",
            "x402-../evil.json",
            "deployments.json",
        ]) {
            if (!name.includes("/")) writeFileSync(join(walletDir, name), "{}");
        }
        assert.equal(stateFileFor(walletDir, "blogs"), join(walletDir, "x402-blogs.json"));
        assert.deepEqual(
            stateFiles(walletDir).sort(),
            [
                join(walletDir, "x402-blogs.json"),
                join(walletDir, "x402-weather.json"),
                join(walletDir, "x402.json"),
            ].sort(),
        );
        assert.deepEqual(stateFiles(join(walletDir, "missing")), [], "a missing wallet dir has no sellers");
    } finally {
        rmSync(walletDir, { recursive: true, force: true });
    }
});
