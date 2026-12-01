/**
 * x402 pay-per-request end to end, offline: the real MCP server and the real
 * x402 sellers (packages/apis/, one process and port per API) settling Sepolia USDC
 * (EIP-3009 transferWithAuthorization) on an in-process fake Sepolia chain.
 * Swaps, vault deposits and 7702 run against live Sepolia (packages/wallet/tests/sepolia).
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
import {
    TEST_ADDR_0,
    TEST_KEY_0,
    call,
    connect,
    freePort,
    startFakeBridge,
    type FakeBridge,
} from "./helpers/harness.ts";
import { SEPOLIA, SEPOLIA_USDC, TEST_ADDR_3, startFundedChain, type FakeChain } from "./helpers/fake-chain.ts";

const MERCHANT = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955"; // test account #7
const FACILITATOR_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"; // test account #3 (funded)

const temp = mkdtempSync(join(tmpdir(), "agent-x402-"));
let chain: FakeChain;
let bridge: FakeBridge;
let client: Client;
let sellerUrl = "";
let blogsUrl = "";
const sellers: ChildProcess[] = [];
let walletConfig: ReturnType<typeof loadConfig>;
let walletPolicy: Parameters<typeof savePolicy>[1];

before(async () => {
    chain = await startFundedChain();
    chain.addToken({ address: SEPOLIA_USDC, symbol: "USDC", name: "USDC", decimals: 6, version: "2" });
    chain.setTokenBalance(SEPOLIA_USDC, TEST_ADDR_0, 1_000n * 10n ** 6n);

    const hnFixture = join(temp, "hn_front_page.json");
    writeFileSync(
        hnFixture,
        JSON.stringify({
            hits: [
                {
                    objectID: "101",
                    title: "First story",
                    url: "https://example.com/1",
                    points: 42,
                    num_comments: 7,
                    author: "alice",
                },
                { objectID: "102", title: "Ask HN: no url", url: null, points: 5, num_comments: 2, author: "bob" },
            ],
        }),
    );
    const startSeller = async (name: string, port: number) => {
        const child = spawn(process.execPath, [new URL("../../../apis/src/server.mjs", import.meta.url).pathname], {
            env: {
                ...process.env,
                X402_RPC_URL: chain.url,
                X402_USDC: SEPOLIA_USDC,
                X402_PAY_TO: MERCHANT,
                X402_FACILITATOR_KEY: FACILITATOR_KEY,
                X402_NETWORK: "sepolia",
                X402_ENDPOINT: name,
                X402_PORT: String(port),
                X402_PRICE: "10000",
                X402_PRICE_BLOGS: "10000",
                X402_HN_FIXTURE: hnFixture,
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
        sellers.push(child);
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`x402 ${name} seller did not start`)), 15_000);
            child.stdout!.on("data", (chunk) => {
                if (String(chunk).includes(`${name} seller on`)) {
                    clearTimeout(timer);
                    resolve();
                }
            });
        });
    };
    const weatherPort = await freePort();
    let blogsPort = await freePort();
    while (blogsPort === weatherPort) blogsPort = await freePort();
    await startSeller("weather", weatherPort);
    await startSeller("blogs", blogsPort);
    sellerUrl = `http://127.0.0.1:${weatherPort}/`;
    blogsUrl = `http://127.0.0.1:${blogsPort}/`;

    bridge = await startFakeBridge(temp);
    const walletDir = join(temp, "wallet");
    mkdirSync(walletDir, { recursive: true, mode: 0o700 });
    const env = {
        ...process.env,
        WALLET_DIR: walletDir,
        WALLET_KEY_FILE: join(walletDir, "key"),
        WALLET_NETWORKS_FILE: join(walletDir, "networks.json"),
        WALLET_POLICY_FILE: join(walletDir, "policy.json"),
        WALLET_POLICY_KEY_FILE: join(walletDir, "policy.key"),
        WALLET_LEDGER_FILE: join(walletDir, "ledger.jsonl"),
        WALLET_AUDIT_FILE: join(walletDir, "audit.jsonl"),
        CONTACTBOOK_FILE: join(temp, "contacts.json"),
        WALLET_APPROVAL_BRIDGE: bridge.file,
        WALLET_APPROVAL_TIMEOUT_MS: "20000",
        WALLET_SIGNER_ENABLED: "0",
        EVM_RPC_URL: chain.url,
        EVM_CHAIN_ID: String(SEPOLIA),
    };
    const config = loadConfig(env as NodeJS.ProcessEnv);
    writeFileSync(config.keyFile, `${TEST_KEY_0}\n`, { mode: 0o600 });
    writeFileSync(
        config.networksFile,
        JSON.stringify({ networks: [{ name: "Sepolia", chainId: SEPOLIA, rpcUrl: chain.url, nativeSymbol: "ETH" }] }),
    );
    writeFileSync(env.CONTACTBOOK_FILE, "[]");
    const base = initPolicy(config, { force: true }).policy;
    walletConfig = config;
    walletPolicy = {
        ...base,
        perTxCapWei: parseEther("1").toString(),
        tokens: [
            {
                chainId: SEPOLIA,
                address: SEPOLIA_USDC,
                symbol: "USDC",
                decimals: 6,
                maxPerTx: "1000000000",
                maxDaily: "10000000000",
            },
        ],
        agent: {
            mode: "guard",
            allowlists: { addresses: [], tokenRecipients: [MERCHANT] },
            outflow: { windowHours: 24, limitUsd: "1000" },
            prices: { ETH: "2000", WETH: "2000", USDC: "1" },
        },
    };
    savePolicy(config, walletPolicy);
    client = await connect(env);
});

after(async () => {
    await client?.close().catch(() => undefined);
    for (const child of sellers) child.kill("SIGTERM");
    await bridge?.close();
    await chain?.close();
    rmSync(temp, { recursive: true, force: true });
});

const usdcOf = (who: string) => chain.tokenBalance(SEPOLIA_USDC, who);

test("x402: inspect shows the price; pay settles on-chain once; declined pays nothing", async () => {
    const inspect = await call(client, "wallet_x402_inspect", { url: sellerUrl });
    assert.equal(inspect.paymentRequired, true, JSON.stringify(inspect));
    const accept = (inspect.accepts as Array<{ amount: string; asset: string; supported: boolean }>)[0]!;
    assert.deepEqual([accept.amount, accept.asset, accept.supported], ["0.01", "USDC", true]);

    const merchantBefore = usdcOf(MERCHANT);
    bridge.decisions.push(false);
    const declined = await call(client, "wallet_x402_pay", { url: sellerUrl });
    assert.equal(declined.state, "declined");
    assert.equal(usdcOf(MERCHANT), merchantBefore);

    bridge.decisions.push(true);
    const paid = await call(client, "wallet_x402_pay", {
        url: sellerUrl,
        maxAmount: "0.05",
        intent: "get the weather",
    });
    assert.equal(paid.state, "confirmed", JSON.stringify(paid));
    assert.match(String(paid.body), /sunny/);
    assert.equal((paid.settlement as { success: boolean }).success, true);
    assert.equal(usdcOf(MERCHANT) - merchantBefore, 10_000n);
    const settlement = chain.txs.at(-1)!;
    assert.equal(settlement.to?.toLowerCase(), SEPOLIA_USDC.toLowerCase(), "the facilitator settled through USDC");
    assert.equal(settlement.from, TEST_ADDR_3, "the facilitator, not the payer, sent the settlement");

    const tooExpensive = await call(client, "wallet_x402_pay", { url: sellerUrl, maxAmount: "0.001" });
    assert.equal(tooExpensive.state, "denied");
    assert.ok((tooExpensive.reasons as string[]).some((r) => r.startsWith("price_above_max")));
    const remote = await call(client, "wallet_x402_inspect", { url: "http://example.com/paid" });
    assert.match(String(remote.error), /https/);
});

test("x402 blogs: same paywall on its own port; malformed X-PAYMENT never settles; unknown paths 404", async () => {
    const inspect = await call(client, "wallet_x402_inspect", { url: blogsUrl });
    assert.equal(inspect.paymentRequired, true);
    const accept = (inspect.accepts as Array<{ amount: string; supported: boolean }>)[0]!;
    assert.deepEqual([accept.amount, accept.supported], ["0.01", true]);
    // The legacy /blogs path still answers on the same port.
    const legacy = await fetch(`${new URL(blogsUrl).origin}/blogs`);
    assert.equal(legacy.status, 402);

    const merchantBefore = usdcOf(MERCHANT);
    bridge.decisions.push(true);
    const paid = await call(client, "wallet_x402_pay", {
        url: blogsUrl,
        maxAmount: "0.05",
        intent: "read the Hacker News digest",
    });
    assert.equal(paid.state, "confirmed", JSON.stringify(paid));
    const digest = JSON.parse(String(paid.body)) as { stories: Array<{ title: string; url: string }>; stale: boolean };
    assert.equal(digest.stories.length, 2);
    assert.equal(digest.stories[0]!.title, "First story");
    assert.equal(digest.stories[1]!.url, "https://news.ycombinator.com/item?id=102");
    assert.equal((paid.settlement as { success: boolean }).success, true);
    assert.equal(usdcOf(MERCHANT) - merchantBefore, 10_000n);

    // Malformed X-PAYMENT: the seller refuses with 402 and nothing settles.
    const malformed = await fetch(blogsUrl, { headers: { "X-PAYMENT": Buffer.from("not json").toString("base64") } });
    assert.equal(malformed.status, 402);
    assert.match(String(((await malformed.json()) as { error?: string }).error), /not base64 JSON/);
    assert.equal(usdcOf(MERCHANT), merchantBefore + 10_000n);

    // Unknown path stays a plain 404, no payment requirement advertised.
    const missing = await fetch(`${new URL(blogsUrl).origin}/nope`);
    assert.equal(missing.status, 404);
});

/** The policy with USDC's 24h cap set to `maxDaily` base units. */
const withUsdcDailyCap = (maxDaily: string) => ({
    ...walletPolicy,
    tokens: walletPolicy.tokens.map((t) => (t.symbol === "USDC" ? { ...t, maxDaily } : t)),
});

test("x402 pay counts against the token's signed 24h cap (shared with prepare_payment)", async () => {
    const merchantBefore = usdcOf(MERCHANT);
    savePolicy(walletConfig, withUsdcDailyCap("1"));
    try {
        const capped = await call(client, "wallet_x402_pay", { url: sellerUrl, maxAmount: "0.05" });
        assert.equal(capped.state, "denied", JSON.stringify(capped));
        assert.ok((capped.reasons as string[]).includes("token_daily_cap:USDC"), JSON.stringify(capped));
    } finally {
        savePolicy(walletConfig, walletPolicy);
    }
    assert.equal(usdcOf(MERCHANT), merchantBefore);
});

test("x402 pay re-checks the policy after approval: a cap lowered meanwhile means nothing is signed", async () => {
    const merchantBefore = usdcOf(MERCHANT);
    bridge.beforeDecision = () => {
        savePolicy(walletConfig, withUsdcDailyCap("1"));
    };
    bridge.decisions.push(true);
    try {
        const paid = await call(client, "wallet_x402_pay", { url: sellerUrl, maxAmount: "0.05" });
        assert.equal(paid.state, "denied", JSON.stringify(paid));
        assert.match(String(paid.error), /re-check after approval; nothing was signed/);
        assert.ok((paid.reasons as string[]).includes("token_daily_cap:USDC"));
    } finally {
        savePolicy(walletConfig, walletPolicy);
    }
    assert.equal(usdcOf(MERCHANT), merchantBefore, "the seller was never paid");
});
