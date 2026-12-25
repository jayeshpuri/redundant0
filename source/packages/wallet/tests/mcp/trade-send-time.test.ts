import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { AbiCoder, type JsonRpcProvider } from "ethers";
import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
import { startFakeBridge, TEST_KEY_0 } from "./helpers/harness.ts";
import { SEPOLIA, TEST_ADDR_1, startFundedChain } from "./helpers/fake-chain.ts";

test("approval-time pool move is refreshed before the pipeline cap check and prevents broadcast", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trade-send-time-"));
    const chain = await startFundedChain();
    const bridge = await startFakeBridge(dir);
    const oldEnv = { ...process.env };
    let provider: JsonRpcProvider | undefined;
    try {
        const walletDir = join(dir, "wallet");
        mkdirSync(walletDir);
        Object.assign(process.env, {
            WALLET_DIR: walletDir,
            WALLET_KEY_FILE: join(walletDir, "key"),
            WALLET_NETWORKS_FILE: join(walletDir, "networks.json"),
            WALLET_POLICY_FILE: join(walletDir, "policy.json"),
            WALLET_POLICY_KEY_FILE: join(walletDir, "policy.key"),
            WALLET_LEDGER_FILE: join(walletDir, "ledger.jsonl"),
            WALLET_AUDIT_FILE: join(walletDir, "audit.jsonl"),
            CONTACTBOOK_FILE: join(dir, "contacts.json"),
            WALLET_APPROVAL_BRIDGE: bridge.file,
            WALLET_APPROVAL_MODE: "auto",
            WALLET_NOTIFICATIONS: "0",
            WALLET_SIGNER_ENABLED: "0",
            EVM_RPC_URL: chain.url,
            EVM_CHAIN_ID: String(SEPOLIA),
        });
        const config = loadConfig();
        writeFileSync(config.keyFile, TEST_KEY_0, { mode: 0o600 });
        writeFileSync(
            config.networksFile,
            JSON.stringify({
                networks: [{ name: "Sepolia", chainId: SEPOLIA, rpcUrl: chain.url, nativeSymbol: "ETH" }],
            }),
        );
        writeFileSync(process.env.CONTACTBOOK_FILE!, "[]");
        const base = initPolicy(config, { force: true }).policy;
        savePolicy(config, {
            ...base,
            agent: {
                mode: "guard",
                allowlists: { addresses: [TEST_ADDR_1], tokenRecipients: [] },
                outflow: { windowHours: 24, limitUsd: "15" },
                prices: { ETH: "2000" },
            },
        });
        // executeCalls runs in-process here: answer its approval request through a
        // stub of the private Pi connection (the stdio harness is not involved).
        const { APPROVE, setPrivateWalletConnection } = await import("../../src/mcp/private-channel.ts");
        setPrivateWalletConnection({
            getClientCapabilities: () => ({ experimental: { [APPROVE]: {} } }),
            request: async () => {
                await bridge.beforeDecision?.();
                return { allowed: bridge.decisions.shift() ?? false };
            },
        } as unknown as Server);
        const { runtime } = await import("../../src/mcp/state.ts");
        const { executeCalls } = await import("../../src/mcp/agent/context.ts");
        const { refreshTradeOutflowAtSendTime } = await import("../../src/mcp/agent/trade.ts");
        const { encodePath } = await import("../../src/mcp/agent/market.ts");
        provider = runtime.wallet!.readProvider();
        const item = {
            symbol: "MEME*",
            amount: 1n,
            decimals: 18,
            // The trade tool names the sold token and vets it (extraAllowed below).
            asset: TEST_ADDR_1,
            valueAs: { symbol: "ETH", amount: 5n * 10n ** 15n, decimals: 18 },
        };
        let poolOutput = item.valueAs.amount; // $10 at proposal time.
        const events: string[] = [];
        bridge.beforeDecision = () => {
            events.push("approval");
            poolOutput = 8n * 10n ** 15n; // $16, now above the signed $15 cap.
        };
        bridge.decisions.push(true);
        const quoter = {
            call: async () => {
                events.push("quote");
                return AbiCoder.defaultAbiCoder().encode(
                    ["uint256", "uint160[]", "uint32[]", "uint256"],
                    [poolOutput, [], [], 100_000n],
                );
            },
        } as unknown as JsonRpcProvider;
        const result = await executeCalls({
            kind: "swap",
            title: "Swap",
            summary: "Sell MEME for ETH",
            calls: [{ to: TEST_ADDR_1, value: 0n, data: "0x" }],
            outflows: [item],
            extraAllowed: [TEST_ADDR_1],
            sendTimeRefresh: async () => {
                await refreshTradeOutflowAtSendTime(
                    quoter,
                    TEST_ADDR_1,
                    encodePath([TEST_ADDR_1, runtime.wallet!.address], [3000]),
                    1n,
                    1n,
                    { symbol: "ETH", decimals: 18 },
                    item,
                );
            },
        });
        assert.deepEqual(events, ["approval", "quote"], JSON.stringify(result));
        assert.equal(result.ok, false);
        assert.equal(result.request.state, "denied");
        assert.match(result.request.error!, /re-check at send time/);
        assert.equal(chain.txs.length, 0, "no signed transaction reached the chain");
    } finally {
        provider?.destroy();
        await bridge.close();
        await chain.close();
        for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
        Object.assign(process.env, oldEnv);
        rmSync(dir, { recursive: true, force: true });
    }
});
