import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { JsonRpcProvider, getAddress, parseEther } from "ethers";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy } from "../../src/mcp/policy.ts";
import { startFakeBridge, type FakeBridge } from "./helpers/harness.ts";
import { startFundedChain, type FakeChain } from "./helpers/fake-chain.ts";

const CHAIN_A = 11155111;
const CHAIN_B = 84532; // Base Sepolia
const OWNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const RECIPIENT = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
const temp = mkdtempSync(join(tmpdir(), "wallet-networks-"));
after(() => rmSync(temp, { recursive: true, force: true }));

async function startChain(chainId: number): Promise<FakeChain> {
    return startFundedChain(chainId);
}

async function stopChain(chain: FakeChain): Promise<void> {
    await chain.close();
}

// Never fall through to the default ~/.pi bridge: that is a live Pi session's popup.
// This fake bridge denies every approval.
const bridgeDir = mkdtempSync(join(tmpdir(), "wallet-bridge-"));
let denyBridge: FakeBridge;
before(async () => {
    denyBridge = await startFakeBridge(bridgeDir);
});
after(async () => {
    await denyBridge?.close();
    rmSync(bridgeDir, { recursive: true, force: true });
});

async function connect(env: Record<string, string>): Promise<Client> {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [new URL("../../src/mcp/server.ts", import.meta.url).pathname],
        env: { WALLET_APPROVAL_BRIDGE: denyBridge.file, ...env },
        stderr: "pipe",
    });
    const client = new Client({ name: "wallet-networks-test", version: "0.1.0" });
    await client.connect(transport);
    return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
    const response = (await client.callTool({ name, arguments: args })) as {
        content?: Array<{ text?: string }>;
    };
    return JSON.parse(response.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

test("the demo can start the wallet MCP offline and pick up a verified RPC edit", async () => {
    const unavailable = await startChain(CHAIN_A);
    const replacement = await startChain(CHAIN_A);
    const dir = mkdtempSync(join(temp, "defer-rpc-"));
    const networksFile = join(dir, "networks.json");
    const client = await connect({
        WALLET_DIR: dir,
        WALLET_PRIVATE_KEY: OWNER_KEY,
        EVM_RPC_URL: unavailable.url,
        EVM_CHAIN_ID: String(CHAIN_A),
        WALLET_NETWORKS_FILE: networksFile,
        WALLET_DEFER_RPC: "1",
        WALLET_TOR: "0",
        WALLET_SIGNER_ENABLED: "0",
    });
    try {
        const offline = await call(client, "wallet_status", {});
        assert.equal(offline.configured, true);
        assert.equal(offline.connected, false);
        assert.match(String(offline.error), /unavailable at startup; reconnecting in the background/);
        assert.deepEqual(
            unavailable.methods,
            [],
            "startup does not block on the endpoint that failed setup's check (it is retried later, in the background)",
        );

        writeFileSync(
            networksFile,
            JSON.stringify({
                activeChainId: CHAIN_A,
                networks: [{ name: "Sepolia", chainId: CHAIN_A, rpcUrl: replacement.url, nativeSymbol: "ETH" }],
            }),
        );
        const online = await call(client, "wallet_status", {});
        assert.equal(online.connected, true);
        assert.ok(replacement.methods.includes("eth_chainId"), "the replacement RPC is still chain-verified");
    } finally {
        await client.close();
        await stopChain(unavailable);
        await stopChain(replacement);
    }
});

test("network switching: policy-allowed chains pay, unknown/denied chains do not", async () => {
    const chainA = await startChain(CHAIN_A);
    const chainB = await startChain(CHAIN_B);
    const providerA = new JsonRpcProvider(chainA.url, CHAIN_A);
    const providerB = new JsonRpcProvider(chainB.url, CHAIN_B);

    const contactbook = join(temp, "contacts.json");
    writeFileSync(
        contactbook,
        JSON.stringify([
            {
                id: "alice-a",
                name: "Alice",
                address: RECIPIENT,
                chain: `eip155:${CHAIN_A}`,
                aliases: [],
                notes: "",
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-02T00:00:00.000Z",
            },
            {
                id: "alice-b",
                name: "Alice",
                address: RECIPIENT,
                chain: `eip155:${CHAIN_B}`,
                aliases: [],
                notes: "",
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-02T00:00:00.000Z",
            },
        ]),
    );

    const networksFile = join(temp, "networks.json");
    const writeNetworks = (includeBeta: boolean) => {
        writeFileSync(
            networksFile,
            JSON.stringify({
                activeChainId: CHAIN_A,
                networks: [
                    { name: "Alpha", chainId: CHAIN_A, rpcUrl: chainA.url, nativeSymbol: "ETH" },
                    ...(includeBeta
                        ? [{ name: "Beta", chainId: CHAIN_B, rpcUrl: chainB.url, nativeSymbol: "ETH" }]
                        : []),
                    { name: "Ethereum", chainId: 1, rpcUrl: "http://127.0.0.1:1", nativeSymbol: "ETH" },
                ],
            }),
        );
    };
    const flip = (activeChainId: number, alphaRpc = chainA.url) =>
        writeFileSync(
            networksFile,
            `${JSON.stringify(
                {
                    activeChainId,
                    networks: [
                        { name: "Alpha", chainId: CHAIN_A, rpcUrl: alphaRpc, nativeSymbol: "ETH" },
                        { name: "Beta", chainId: CHAIN_B, rpcUrl: chainB.url, nativeSymbol: "ETH" },
                        { name: "Ethereum", chainId: 1, rpcUrl: "http://127.0.0.1:1", nativeSymbol: "ETH" },
                    ],
                },
                null,
                2,
            )}
`,
        );
    writeNetworks(false);

    const env = {
        ...process.env,
        WALLET_DIR: temp,
        WALLET_PRIVATE_KEY: OWNER_KEY,
        EVM_RPC_URL: chainA.url,
        EVM_CHAIN_ID: String(CHAIN_A),
        WALLET_NETWORKS_FILE: networksFile,
        CONTACTBOOK_FILE: contactbook,
        WALLET_POLICY_FILE: join(temp, "policy.json"),
        WALLET_POLICY_KEY_FILE: join(temp, "policy.key"),
        WALLET_LEDGER_FILE: join(temp, "ledger.jsonl"),
        WALLET_AUDIT_FILE: join(temp, "audit.jsonl"),
        WALLET_DRAFT_TTL_MS: "120000",
        WALLET_APPROVAL_TIMEOUT_MS: "5000",
    } as Record<string, string>;

    const config = loadConfig(env);
    initPolicy(config, {
        force: true,
        policy: {
            chains: [CHAIN_A, CHAIN_B],
            perTxCapWei: parseEther("0.5").toString(),
            dailyCapWei: parseEther("1").toString(),
            autoApproveBelowWei: parseEther("0.1").toString(),
            sessions: [
                {
                    id: "demo-a",
                    actions: ["transfer_eth"],
                    token: "ETH",
                    chainId: CHAIN_A,
                    capWei: parseEther("0.1").toString(),
                    perTxCapWei: parseEther("0.5").toString(),
                    startsAt: 0,
                    expiresAt: 4_102_444_800_000,
                },
                {
                    id: "demo-b",
                    actions: ["transfer_eth"],
                    token: "ETH",
                    chainId: CHAIN_B,
                    capWei: parseEther("0.1").toString(),
                    perTxCapWei: parseEther("0.5").toString(),
                    startsAt: 0,
                    expiresAt: 4_102_444_800_000,
                },
            ],
        },
    });

    let client: Client | undefined;
    try {
        client = await connect(env);

        const listed = await call(client, "wallet_networks", {});
        assert.equal(listed.activeChainId, CHAIN_A);
        let networks = listed.networks as Array<Record<string, unknown>>;
        assert.equal(
            networks.find((network) => network.chainId === CHAIN_B),
            undefined,
        );
        // Known-chains lock: mainnet entries load like any other (approval-gated,
        // real funds); its RPC here is dead, so nothing ever switches to it.
        assert.notEqual(
            networks.find((network) => network.chainId === 1),
            undefined,
        );

        const mismatch = await call(client, "prepare_payment", {
            to: RECIPIENT,
            amount: "0.01",
            token: "ETH",
            sessionId: "demo-a",
            chainId: CHAIN_B,
        });
        assert.equal(mismatch.status, "failed");
        assert.deepEqual(mismatch.reasons, ["network_mismatch"]);

        const sentA = await call(client, "prepare_payment", {
            to: RECIPIENT,
            amount: "0.05",
            token: "ETH",
            sessionId: "demo-a",
        });
        assert.equal(sentA.status, "sent");
        const txA = await providerA.getTransaction(sentA.txHash as string);
        assert.ok(txA);
        assert.equal(txA.value, parseEther("0.05"));

        // Add Beta while the MCP server is running. switchNetwork reloads the file.
        writeNetworks(true);
        const afterAdd = await call(client, "wallet_networks", {});
        networks = afterAdd.networks as Array<Record<string, unknown>>;
        assert.equal(networks.find((network) => network.chainId === CHAIN_B)?.policyAllowed, true);

        const switched = await call(client, "wallet_switch_network", { chainId: CHAIN_B });
        assert.equal(switched.status, "switched");
        assert.equal(switched.chainId, CHAIN_B);

        const status = await call(client, "wallet_status", {});
        assert.equal(status.chainId, CHAIN_B, JSON.stringify(status));
        assert.equal((status.network as Record<string, unknown>).name, "Beta");

        // /networks writes an approved switch straight to networks.json; the
        // running server adopts a real disk change on the next status poll (the
        // Pi footer reads exactly this call), verified against the RPC. Two
        // steps make the change real: the disk first moves to the tool's chain
        // (a no-op adoption), then back - and the server follows back.

        flip(CHAIN_B);
        let adopted = await call(client, "wallet_status", {});
        assert.equal(adopted.chainId, CHAIN_B, "a disk change to the current chain is recorded without a restart");

        flip(CHAIN_A);
        adopted = await call(client, "wallet_status", {});
        assert.equal(adopted.chainId, CHAIN_A, "the wallet adopted the file's active chain without a restart");
        assert.equal((adopted.network as Record<string, unknown>).name, "Alpha");

        // Restore the state the rest of this test expects: Beta active.
        flip(CHAIN_B);
        adopted = await call(client, "wallet_status", {});
        assert.equal(adopted.chainId, CHAIN_B);

        // /networks can also EDIT the active network's RPC (e.g. swapping the
        // default endpoint for your own): the server adopts the new endpoint
        // on the next status poll, wire-verified, instead of keeping the old one
        // until a restart.
        const chainA2 = await startChain(CHAIN_A);
        try {
            flip(CHAIN_A, chainA2.url);
            adopted = await call(client, "wallet_status", {});
            assert.equal(adopted.chainId, CHAIN_A, "the file still activates Alpha");
            assert.match(
                String((adopted as Record<string, unknown>).rpcUrl),
                new RegExp(`127\\.0\\.0\\.1:${chainA2.url.split(":").pop()}`),
                "the wallet now reads balances through the NEW RPC",
            );

            // The payment path syncs from disk BEFORE building a draft: an edit that
            // just happened (no status poll in between) still routes the very next
            // payment through the chosen endpoint, on the chosen chain only.
            const paid = await call(client, "prepare_payment", {
                to: RECIPIENT,
                amount: "0.01",
                token: "ETH",
                sessionId: "demo-a",
            });
            assert.equal(paid.status, "sent", JSON.stringify(paid));
            const onNewRpc = await new JsonRpcProvider(chainA2.url, CHAIN_A, { staticNetwork: true }).getTransaction(
                paid.txHash as string,
            );
            assert.ok(onNewRpc, "the transaction went through the NEWLY chosen RPC, not the old one");
            assert.equal(onNewRpc.value, parseEther("0.01"));
        } finally {
            await stopChain(chainA2);
            flip(CHAIN_B);
            adopted = await call(client, "wallet_status", {});
            assert.equal(adopted.chainId, CHAIN_B);
        }

        const resolved = await call(client, "resolve_recipient", { input: "Alice" });
        assert.equal(resolved.source, "contact_name");
        assert.equal(resolved.address, RECIPIENT);

        const wrongSession = await call(client, "prepare_payment", {
            to: RECIPIENT,
            amount: "0.01",
            token: "ETH",
            sessionId: "demo-a",
        });
        assert.equal(wrongSession.status, "denied");
        assert.ok((wrongSession.reasons as string[]).includes("session_invalid"));

        const sentB = await call(client, "prepare_payment", {
            to: RECIPIENT,
            amount: "0.05",
            token: "ETH",
            sessionId: "demo-b",
        });
        assert.equal(sentB.status, "sent");
        const txB = await providerB.getTransaction(sentB.txHash as string);
        assert.ok(txB);
        assert.equal(txB.value, parseEther("0.05"));

        const denied = await call(client, "wallet_switch_network", { chainId: 777777 }); // not a known network
        assert.equal(denied.status, "denied");
        assert.deepEqual(denied.reasons, ["unknown_chain"]);

        const unknown = await call(client, "wallet_switch_network", { chainId: 421614 }); // a testnet (Arbitrum Sepolia), but not configured
        assert.equal(unknown.status, "failed");
        assert.deepEqual(unknown.reasons, ["network_not_found"]);

        const ledger = readFileSync(env.WALLET_LEDGER_FILE!, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as Record<string, unknown>);
        // Two payments from the main flow, plus the one that proved the
        // payment path adopts a just-edited RPC.
        assert.equal(ledger.length, 3);
        assert.deepEqual(new Set(ledger.map((entry) => entry.chainId)), new Set([CHAIN_A, CHAIN_B]));
    } finally {
        await client?.close().catch(() => undefined);
        providerA.destroy();
        providerB.destroy();
        await stopChain(chainA);
        await stopChain(chainB);
    }
});
