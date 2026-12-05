import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

import walletApprovalBridge from "../../approval-bridge.ts";
import { startPiWallet } from "../../pi-wallet-client.ts";
import type { ApprovalBridgeInfo, WalletStatusSource } from "../../src/bridge.ts";
import { call, connect, startFakeBridge, testApprovalHandlers } from "./helpers/harness.ts";

type Handler = (event: unknown, ctx: unknown) => Promise<void>;

test("Pi's HTTP server rejects password, approval, and policy requests even with its valid token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wallet-no-password-http-"));
    process.env.WALLET_APPROVAL_BRIDGE = join(dir, "approval.json");
    delete process.env.WALLET_PI_MANAGED;
    const handlers = new Map<string, Handler>();
    walletApprovalBridge({
        on: (name: string, handler: Handler) => handlers.set(name, handler),
    } as unknown as ExtensionAPI);
    try {
        await handlers.get("session_start")?.({}, {});
        const endpoint = JSON.parse(readFileSync(process.env.WALLET_APPROVAL_BRIDGE, "utf8")) as ApprovalBridgeInfo;
        for (const path of ["/password", "/approve", "/policy-update"]) {
            const response = await fetch(`${endpoint.url}${path}`, {
                method: "POST",
                headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
                body: JSON.stringify({ title: "Unexpected prompt" }),
            });
            assert.equal(response.status, 404, path);
        }
    } finally {
        await handlers.get("session_shutdown")?.({}, {});
        rmSync(dir, { recursive: true, force: true });
    }
});

test("Pi starts its wallet, answers over stdio, and exposes no password tool or secret in tool output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wallet-password-stdio-"));
    const bridge = await startFakeBridge(dir);
    const tools = new Map<string, ToolDefinition>();
    const password = "test wallet password for the pipe";
    Object.assign(process.env, {
        WALLET_DIR: dir,
        WALLET_APPROVAL_BRIDGE: bridge.file,
        WALLET_APPROVAL_MODE: "auto",
        WALLET_APPROVAL_TIMEOUT_MS: "1000",
        WALLET_KEYSTORE_SCRYPT_N: "1024",
        WALLET_SIGNER_ENABLED: "0",
        WALLET_TOR: "0",
    });
    const cards: string[] = [];
    let aborted!: () => void;
    const promptAborted = new Promise<void>((resolve) => {
        aborted = resolve;
    });
    const pi = { registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool) } as unknown as ExtensionAPI;
    let registerStatusSource!: (source: WalletStatusSource) => void;
    let rejectStatusSource!: (error: Error) => void;
    const statusSource = new Promise<WalletStatusSource>((resolve, reject) => {
        registerStatusSource = resolve;
        rejectStatusSource = reject;
    });
    const child = startPiWallet(
        pi,
        async (card, signal) => {
            cards.push(card.title);
            if (cards.length > 1) {
                await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
                aborted();
            }
            return password;
        },
        testApprovalHandlers(bridge),
        registerStatusSource,
    );
    try {
        await child.ready;
        const tool = tools.get("mcp__pi_wallet__wallet_account_create");
        assert.ok(tool);
        assert.equal(tool.exposure, "deferred");
        assert.ok(![...tools.keys()].some((name) => name.includes("password")));
        const sourceTimer = setTimeout(() => rejectStatusSource(new Error("Missing private status source")), 5_000);
        try {
            const { port, token } = await statusSource;
            const status = await fetch(`http://127.0.0.1:${port}/status`, {
                headers: { authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(5_000),
            });
            assert.equal(status.status, 200);
            await status.body?.cancel();
        } finally {
            clearTimeout(sourceTimer);
        }
        bridge.decisions.push(true);
        const result = await tool.execute("create", { label: "Test" }, undefined, undefined, {} as never);
        assert.deepEqual(cards, ["Wallet password"]);
        assert.match(JSON.stringify(result), /applied/);
        assert.ok(!JSON.stringify(result).includes(password));

        bridge.decisions.push(true);
        const timedOut = await tool.execute("timeout", { label: "Test 2" }, undefined, undefined, {} as never);
        await promptAborted;
        assert.match(JSON.stringify(timedOut), /prompt failed or timed out/);
        assert.ok(!JSON.stringify(timedOut).includes(password));
    } finally {
        await child.close();
        await bridge.close();
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a standalone wallet without a password handler fails closed even after approval", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wallet-no-private-channel-"));
    const bridge = await startFakeBridge(dir);
    // A second path to the HTTP approval endpoint does not opt the MCP client into password requests.
    const file = join(dir, "alternate-approval.json");
    copyFileSync(bridge.file, file);
    const client = await connect(
        { WALLET_DIR: dir, WALLET_APPROVAL_BRIDGE: file, WALLET_TOR: "0" },
        testApprovalHandlers(bridge),
    );
    try {
        bridge.decisions.push(true);
        const result = await call(client, "wallet_account_create", { label: "Must not be created" });
        assert.equal(result.state, "failed");
        assert.match(String(result.error), /No private password connection/);
        assert.equal(bridge.passwordPrompts.length, 0);
    } finally {
        await client.close();
        await bridge.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
