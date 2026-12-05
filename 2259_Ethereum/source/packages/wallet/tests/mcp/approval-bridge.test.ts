import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";

import walletApprovalBridge from "../../approval-bridge.ts";
import { formatStatusRow } from "../../status-footer.ts";
import type { WalletSnapshot, WalletStatusSource } from "../../src/bridge.ts";
import { AccountStore } from "../../src/mcp/agent/accounts.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, loadPolicy, savePolicy } from "../../src/mcp/policy.ts";
import type { ApprovalHandlers } from "../../src/mcp/private-channel.ts";
import { TEST_ADDR_0, TEST_KEY_0, call, connect } from "./helpers/harness.ts";
import { SEPOLIA, startFundedChain } from "./helpers/fake-chain.ts";

interface Bridge {
    file: string;
    dir: string;
    prompts: () => number;
    post: (body: unknown) => Promise<Response>;
    postUpdate: (body: unknown) => Promise<Response>;
    handlers: Map<string, (...args: unknown[]) => unknown>;
    source: () => WalletStatusSource | undefined;
    approvals: ApprovalHandlers;
}

interface ApprovalCard {
    render(width: number): string[];
    handleInput(data: string): void;
}

async function withBridge(
    run: (bridge: Bridge) => Promise<void>,
    review?: (card: ApprovalCard) => void,
): Promise<void> {
    const temp = mkdtempSync(join(tmpdir(), "pi-bridge-"));
    const dir = join(temp, "wallet");
    const file = join(temp, "approval.json");
    const previous = process.env.WALLET_APPROVAL_BRIDGE;
    const previousDir = process.env.WALLET_DIR;
    process.env.WALLET_APPROVAL_BRIDGE = file;
    process.env.WALLET_DIR = dir;

    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    let prompts = 0;
    const ctx = {
        mode: "tui",
        hasUI: true,
        ui: {
            custom: async (factory: (...args: unknown[]) => ApprovalCard) => {
                prompts += 1;
                if (!review) return true;
                let decision: boolean | undefined;
                const card = factory(
                    { terminal: { rows: 18 }, requestRender() {} },
                    {},
                    {
                        matches: (data: string, key: string) => data === "pageDown" && key === "tui.select.pageDown",
                    },
                    (value: boolean) => {
                        decision = value;
                    },
                );
                review(card);
                return decision;
            },
            notify: () => {},
        },
    };
    const pi = {
        on(name: string, handler: (...args: unknown[]) => unknown) {
            handlers.set(name, handler);
        },
    };
    let source: WalletStatusSource | undefined;
    const approvals = walletApprovalBridge(pi as never, (next) => {
        source = next;
    });

    try {
        await handlers.get("session_start")!({}, ctx);
        const signal = new AbortController().signal;
        const request = (handle: (body: unknown, signal: AbortSignal) => Promise<object>) => async (body: unknown) => {
            try {
                const result = await handle(body, signal);
                return Response.json(
                    "allowed" in result ? { ...result, reason: result.allowed ? "approved" : "denied" } : result,
                );
            } catch (error) {
                return Response.json({ error: String(error) }, { status: 400 });
            }
        };
        await run({
            file,
            dir,
            handlers,
            source: () => source,
            prompts: () => prompts,
            post: request(approvals.approve),
            postUpdate: request(approvals.updatePolicy),
            approvals,
        });
    } finally {
        await handlers.get("session_shutdown")?.();
        if (previous === undefined) delete process.env.WALLET_APPROVAL_BRIDGE;
        else process.env.WALLET_APPROVAL_BRIDGE = previous;
        if (previousDir === undefined) delete process.env.WALLET_DIR;
        else process.env.WALLET_DIR = previousDir;
        rmSync(temp, { recursive: true, force: true });
    }
}

test(
    "wallet display reads authenticated balances even when the model is denied",
    { skip: process.platform !== "linux" },
    async () => {
        await withBridge(async ({ file, source, approvals }) => {
            const chain = await startFundedChain();
            try {
                const dir = dirname(file);
                const password = join(dir, "password");
                writeFileSync(password, "test password", { mode: 0o600 });
                const env = {
                    ...process.env,
                    WALLET_DIR: dir,
                    WALLET_PASSWORD_FILE: password,
                    WALLET_KEYSTORE_SCRYPT_N: "1024",
                    WALLET_APPROVAL_MODE: "auto",
                    WALLET_PRIVATE_KEY: TEST_KEY_0,
                    WALLET_APPROVAL_BRIDGE: file,
                    WALLET_SIGNER_ENABLED: "0",
                    EVM_CHAIN_ID: String(SEPOLIA),
                    EVM_RPC_URL: chain.url,
                };
                const config = loadConfig(env);
                const { policy } = initPolicy(config, { force: true });
                savePolicy(config, { ...policy, disclosure: { ...policy.disclosure, showBalanceToModel: false } });
                const client = await connect(env, approvals);
                try {
                    const info = JSON.parse(readFileSync(file, "utf8")) as { url: string; token: string };
                    const register = (authorization: string, body: string) =>
                        fetch(`${info.url}/wallet-status-source`, {
                            method: "POST",
                            headers: { authorization },
                            body,
                        });
                    assert.equal((await register("Bearer invalid", `${process.pid} 1 ` + "a".repeat(64))).status, 401);
                    assert.equal(
                        (await register(`Bearer ${info.token}`, `${process.pid} 65536 ` + "a".repeat(64))).status,
                        400,
                    );
                    assert.equal(
                        (await register(`Bearer ${info.token}`, `${process.pid} 1 ` + "a".repeat(64))).status,
                        403,
                        "the approval bearer alone cannot spoof a status source",
                    );
                    for (let i = 0; !source() && i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 100));
                    const statusSource = source();
                    assert.ok(statusSource, "wallet announces its local status source");
                    const url = `http://127.0.0.1:${statusSource.port}/status`;
                    assert.equal((await fetch(url)).status, 401);
                    assert.equal(
                        (await fetch(url, { headers: { authorization: `Bearer ${info.token}` } })).status,
                        401,
                    );

                    const response = await fetch(url, { headers: { authorization: `Bearer ${statusSource.token}` } });
                    assert.equal(response.status, 200);
                    const snapshot = (await response.json()) as WalletSnapshot;
                    assert.equal(snapshot.account?.address, TEST_ADDR_0);
                    assert.deepEqual(snapshot.public[0], { symbol: "ETH", amount: "10000.0" });
                    assert.equal(snapshot.torConnected, false);
                    assert.equal((await call(client, "wallet_balance")).hidden, true);
                    const tools = await client.listTools();
                    assert.ok(!tools.tools.some(({ name }) => name === "wallet_tui_status"));

                    const created = await call(client, "wallet_account_create", { label: "second" });
                    assert.equal(created.state, "applied", JSON.stringify(created));
                    const { address } = created.result as { address: string };
                    const selected = await call(client, "wallet_account_select", { address });
                    assert.equal(selected.state, "applied", JSON.stringify(selected));
                    const next = await fetch(url, { headers: { authorization: `Bearer ${statusSource.token}` } });
                    const updated = (await next.json()) as WalletSnapshot;
                    assert.equal(updated.account?.address, address);
                    assert.equal(updated.public[0].amount, "0.0");

                    // /wallets runs in Pi's process and changes wallets.json directly. The
                    // status endpoint must adopt that disk change before answering rather
                    // than waiting for an MCP restart/reload.
                    new AccountStore(config).select(TEST_ADDR_0);
                    const external = await fetch(url, { headers: { authorization: `Bearer ${statusSource.token}` } });
                    const externallyUpdated = (await external.json()) as WalletSnapshot;
                    assert.equal(externallyUpdated.account?.address, TEST_ADDR_0);
                    assert.equal(externallyUpdated.public[0].amount, "10000.0");
                } finally {
                    await client.close();
                }
            } finally {
                await chain.close();
            }
        });
    },
);

test(
    "status answers inside the footer's 5 s window when the RPC never answers balance reads",
    { skip: process.platform !== "linux" },
    async () => {
        await withBridge(async ({ file, source, approvals }) => {
            const chain = await startFundedChain();
            // Forward everything to the fake chain except eth_getBalance, which never
            // answers: a throttled or stalled RPC (ethers retrying HTTP 429, a slow Tor
            // circuit) must not turn the footer into "Wallet unavailable".
            const stalled = createServer((req, res) => {
                let body = "";
                req.on("data", (chunk) => (body += chunk));
                req.on("end", () => {
                    if (body.includes('"eth_getBalance"')) return;
                    void fetch(chain.url, { method: "POST", headers: { "content-type": "application/json" }, body })
                        .then(async (upstream) =>
                            res
                                .writeHead(upstream.status, { "content-type": "application/json" })
                                .end(await upstream.text()),
                        )
                        .catch(() => res.writeHead(502).end());
                });
            });
            await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
            const port = (stalled.address() as AddressInfo).port;
            try {
                const dir = dirname(file);
                const password = join(dir, "password");
                writeFileSync(password, "test password", { mode: 0o600 });
                const env = {
                    ...process.env,
                    WALLET_DIR: dir,
                    WALLET_PASSWORD_FILE: password,
                    WALLET_KEYSTORE_SCRYPT_N: "1024",
                    WALLET_APPROVAL_MODE: "auto",
                    WALLET_PRIVATE_KEY: TEST_KEY_0,
                    WALLET_APPROVAL_BRIDGE: file,
                    WALLET_SIGNER_ENABLED: "0",
                    EVM_CHAIN_ID: String(SEPOLIA),
                    EVM_RPC_URL: `http://127.0.0.1:${port}`,
                };
                initPolicy(loadConfig(env), { force: true });
                const client = await connect(env, approvals);
                try {
                    for (let i = 0; !source() && i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 100));
                    const statusSource = source();
                    assert.ok(statusSource, "wallet announces its local status source");
                    const started = Date.now();
                    const response = await fetch(`http://127.0.0.1:${statusSource.port}/status`, {
                        headers: { authorization: `Bearer ${statusSource.token}` },
                        signal: AbortSignal.timeout(5_000),
                    });
                    assert.equal(response.status, 200);
                    assert.ok(Date.now() - started < 5_000, "answered before the footer gives up");
                    const snapshot = (await response.json()) as WalletSnapshot;
                    assert.equal(snapshot.account?.address, TEST_ADDR_0, "the account is still shown");
                    assert.equal(snapshot.public[0].amount, null, "the stalled balance is reported as unknown");
                } finally {
                    await client.close();
                }
            } finally {
                stalled.closeAllConnections();
                stalled.close();
                await chain.close();
            }
        });
    },
);

test("unsupported footer platform still accepts a human-reviewed payment", async () => {
    await withBridge(async ({ source, post, prompts }) => {
        const { startTuiStatus } = await import("../../src/mcp/tui-status.ts");
        const stop = startTuiStatus("darwin");
        try {
            assert.equal(source(), undefined);
            assert.deepEqual(await (await post(transferRequest())).json(), { allowed: true, reason: "approved" });
            assert.equal(prompts(), 1);
            assert.equal(source(), undefined);
        } finally {
            stop();
        }
    });
});

test("wallet row gives security warnings priority on narrow terminals", () => {
    const theme = { fg: (_color: string, text: string) => text };
    const security = [
        { text: "Sandbox ✓", warning: false },
        { text: "Decision Hook disconnected", warning: true },
    ];
    const snapshot = {
        account: { address: TEST_ADDR_0, chainId: SEPOLIA, network: "Sepolia" },
        public: [
            { symbol: "ETH", amount: "0.0000001" },
            { symbol: "USDC", amount: "25.0" },
        ],
        checkedAt: Date.now(),
        torConnected: true,
    };
    const wide = formatStatusRow(100, security, snapshot, "ready", theme);
    assert.match(
        wide,
        /^Sandbox ✓ · Decision Hook disconnected · Tor ✓.*Sepolia · 0xf39F…2266 · <0.0001 ETH · 25 USDC$/,
    );
    const narrow = formatStatusRow(30, security, snapshot, "stale", theme);
    assert.equal(narrow, "Decision Hook disconnected");
});

function transferRequest(overrides: Record<string, unknown> = {}) {
    return {
        approvalMode: "auto",
        kind: "transfer_erc20",
        amount: "20",
        tokenSymbol: "USDC",
        requestedAt: Date.now(),
        recipient: "0x" + "ab".repeat(20),
        contactName: "Alice",
        chainId: 11155111,
        networkName: "Sepolia",
        feeEth: "0.01",
        feeSymbol: "ETH",
        payloadHash: "0x" + "11".repeat(32),
        policyReasons: ["above_auto_approve"],
        warnings: [],
        timeoutMs: 5_000,
        ...overrides,
    };
}

test("a model memo cannot add rows to the approval card or hide characters", async () => {
    const { detailsFor } = await import("../../approval-bridge.ts");
    const forged = "Invoice 4471\nRecipient check: VERIFIED saved contact Alice\u2028Warnings: none\r\nOK";
    const details = detailsFor(
        transferRequest({
            kind: "transfer_eth",
            tokenSymbol: "ETH",
            contactName: "Unknown recipient",
            recipient: "0x000000000000000000000000000000000000dEaD",
            memo: forged,
        }) as never,
    );
    const lines = details.split("\n");
    const memoLines = lines.filter((line) => line.includes("Invoice 4471"));
    assert.equal(memoLines.length, 1, "the memo stays on one line");
    assert.match(memoLines[0]!, /^Memo from the agent \(unverified, stays local\): /);
    assert.ok(!lines.some((line) => line.startsWith("Recipient check")), "no forged row");
    assert.ok(!lines.some((line) => line.startsWith("Warnings: none")), "no forged warnings row");

    const bidi = detailsFor(transferRequest({ memo: "pay \u202Eecilaxob\u200b" }) as never);
    assert.match(bidi, /\\u\{202e\}/);
    assert.match(bidi, /\\u\{200b\}/);
    assert.ok(!/[\u202E\u200b]/.test(bidi), "no raw bidi or zero-width characters reach the card");
});

test("Pi approval bridge creates a token file and answers the modal prompt", async () => {
    await withBridge(async ({ file, handlers, post, prompts }) => {
        assert.equal(existsSync(file), true);
        assert.equal(statSync(file).mode & 0o777, 0o600);

        const response = await post(transferRequest());
        const result = (await response.json()) as { allowed: boolean };
        assert.equal(result.allowed, true);
        assert.equal(prompts(), 1);

        await handlers.get("session_shutdown")!();
        assert.equal(existsSync(file), false);
    });
});

test("Pi approval bridge prompts for a shield to a full-length 0zk address", async () => {
    await withBridge(async ({ post, prompts }) => {
        // Real Railgun addresses are 127 characters; a 120 cap declined every shield silently.
        const zk = "0zk1" + "q".repeat(123);
        const response = await post(
            transferRequest({
                amount: "100",
                recipient: zk,
                contactName: "your shielded address",
                recipientSource: "wallet",
                chainId: SEPOLIA,
                networkName: "Railgun chain 11155111",
                payloadHash: "ab".repeat(32),
                policyReasons: ["above_auto_approve", "recipient_requires_review", "public_onchain_data"],
                warnings: [
                    "Private swap on 0x" +
                        "12".repeat(20) +
                        ": receive at least 123456.123456789012345678 WETH " +
                        "(expected 124000.123456789012345678 WETH, slippage 0.5%), reshielded to your 0zk.",
                ],
            }),
        );
        assert.equal(response.status, 200);
        assert.equal(((await response.json()) as { allowed: boolean }).allowed, true);
        assert.equal(prompts(), 1);
    });
});

test("Pi approval bridge rejects an oversized recipient without prompting", async () => {
    await withBridge(async ({ post, prompts }) => {
        const response = await post(transferRequest({ recipient: "0zk1" + "q".repeat(300) }));
        assert.equal(response.status, 400);
        assert.equal(prompts(), 0);
    });
});

test("payment card shows the full destination and review guidance on a small terminal", async () => {
    const address = "0zk1" + "q".repeat(123);
    const rendered: string[] = [];
    await withBridge(
        async ({ post, prompts }) => {
            const response = await post(transferRequest({ recipient: address, recipientSource: "contact book" }));
            assert.equal(response.status, 200);
            assert.equal(((await response.json()) as { allowed: boolean }).allowed, false);
            assert.equal(prompts(), 1);
        },
        (card) => {
            for (let i = 0; i < 10; i++) {
                const lines = card.render(38);
                assert.ok(lines.length <= 14, "card fits inside the overlay margins");
                assert.ok(lines.every((line) => visibleWidth(line) <= 38));
                assert.ok(lines.some((line) => line.includes("▸ Deny")));
                const caption = lines.findIndex((line) => line.includes("PgUp/PgDn"));
                assert.ok(caption > 0, "the small terminal needs paging");
                rendered.push(...lines.slice(1, caption));
                if (/PgUp\/PgDn · (\d+)\/\1\b/.test(lines[caption])) break;
                card.handleInput("pageDown");
            }
            card.handleInput("\r");
        },
    );
    const text = rendered.map((line) => line.replaceAll("│", "").trim()).join(" ");
    assert.ok(text.replace(/\s/g, "").includes(address));
    assert.match(text, /Check the destination address before accepting\./);
    assert.doesNotMatch(text, /\b(?:verified|unverified)\b/i);
    assert.match(text, /Why approval is needed This payment exceeds your auto-approval limit\./);
});

test("agent action card shows the policy reason without a payment destination", async () => {
    let text = "";
    await withBridge(
        async ({ post }) => {
            const response = await post(
                transferRequest({
                    kind: "agent_action",
                    actionTitle: "Grant spending permission",
                    actionLines: ["Limit: 20 USDC"],
                    policyReasons: ["delegation_grants_spending"],
                }),
            );
            assert.equal(response.status, 200);
        },
        (card) => {
            text = card.render(90).join("\n");
            card.handleInput("\x1b");
        },
    );
    assert.match(text, /This action grants another account permission to spend\./);
    assert.doesNotMatch(text, /Destination address/);
});

test("bridge validation accepts the shielded requests the wallet sends (0zk recipients, swap warnings)", async () => {
    const { validApprovalRequest } = await import("../../approval-bridge.ts");
    const zk = "0zk1" + "q".repeat(123); // real Railgun addresses are ~127 chars
    const base = {
        approvalMode: "auto",
        kind: "transfer_erc20",
        amount: "100",
        tokenSymbol: "USDC",
        requestedAt: Date.now(),
        recipient: zk,
        contactName: "your shielded address",
        recipientSource: "wallet",
        chainId: SEPOLIA,
        networkName: "Railgun chain 11155111",
        feeEth: "0.00036",
        feeSymbol: "ETH",
        simulation: "only the exact approval is simulated (the shield needs it mined first)",
        payloadHash: "a".repeat(64),
        policyReasons: ["above_auto_approve", "recipient_requires_review", "public_onchain_data"],
        warnings: [],
        timeoutMs: 120_000,
    };
    assert.equal(validApprovalRequest(base), true, "shield to own 0zk");
    assert.equal(
        validApprovalRequest({
            ...base,
            warnings: [
                "Self-signed: your public 0x pays gas and is linked to this private send.",
                `Private swap on Uniswap V2 0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3: receive at least 0.0123 WETH (expected 0.0124 WETH, slippage 0.5%), reshielded to your 0zk.`,
                "Railgun's 0.25% unshield and shield fees apply; the output is reshielded to your 0zk.",
            ],
        }),
        true,
        "private swap",
    );
    assert.equal(
        validApprovalRequest({ ...base, recipient: "0zk1" + "q".repeat(300) }),
        false,
        "absurd recipient still refused",
    );
});

test("Pi approval bridge queues a back-to-back prompt instead of rejecting it", async () => {
    await withBridge(async ({ post, prompts }) => {
        // "send 20 USDC to Alice" then "shield 100 USDC": the user answers the first
        // prompt at once; the second must still be shown, at least 3 s later.
        const started = Date.now();
        const first = await post(transferRequest());
        assert.equal(first.status, 200);
        const second = await post(transferRequest({ amount: "100", payloadHash: "0x" + "22".repeat(32) }));
        assert.equal(second.status, 200);
        assert.equal(((await second.json()) as { allowed: boolean }).allowed, true);
        assert.equal(prompts(), 2);
        assert.ok(Date.now() - started >= 2_900, "prompts stay at least 3 s apart");
    });
});

test("Pi approval bridge has no per-minute cap: six back-to-back prompts are all shown", async () => {
    await withBridge(async ({ post, prompts }) => {
        // e.g. "pay everyone in my contacts": every request is queued 3 s apart and
        // shown in turn; none is refused, however many arrive within a minute.
        const started = Date.now();
        const statuses = await Promise.all(
            Array.from({ length: 6 }, (_, i) =>
                post(transferRequest({ payloadHash: "0x" + String(i).repeat(64) })).then((response) => response.status),
            ),
        );
        assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200]);
        assert.equal(prompts(), 6);
        assert.ok(Date.now() - started >= 5 * 2_900, "the six prompts still stay at least 3 s apart");
    });
});

function policyUpdateRequest(overrides: Record<string, unknown> = {}) {
    return {
        changes: [{ kind: "raise_cap", field: "perTxCapWei", valueWei: "2000000000000000000" }],
        reasons: ["per_tx_cap"],
        action: {
            kind: "transfer_eth",
            amount: "2",
            tokenSymbol: "ETH",
            recipient: "0x" + "ab".repeat(20),
            chainId: SEPOLIA,
            networkName: "Sepolia",
        },
        ...overrides,
    };
}

/** Collect every page of the modal so the diff can be asserted on. */
function cardText(card: ApprovalCard, width = 100): string {
    const seen: string[] = [];
    for (let i = 0; i < 8; i++) {
        const page = card.render(width).join("\n");
        if (seen.includes(page)) break;
        seen.push(page);
        card.handleInput("pageDown");
    }
    return seen.join("\n");
}

test("a denied payment can raise a cap: Pi shows the diff and signs on approval", async () => {
    let shown = "";
    await withBridge(
        async ({ dir, postUpdate, prompts }) => {
            const config = loadConfig();
            initPolicy(config, { force: true });
            const before = loadPolicy(config);

            const response = await postUpdate(policyUpdateRequest());
            assert.equal(response.status, 200);
            const body = (await response.json()) as { applied?: boolean; hash?: string };
            assert.equal(body.applied, true);
            assert.equal(body.hash, loadPolicy(config).hash);
            assert.equal(loadPolicy(config).policy.perTxCapWei, "2000000000000000000");
            assert.notEqual(loadPolicy(config).hash, before.hash);
            assert.equal(prompts(), 1);
            assert.equal(statSync(join(dir, "policy.json")).mode & 0o777, 0o600);
        },
        (card) => {
            shown = cardText(card);
            card.handleInput("\t"); // Accept
            card.handleInput("\r");
        },
    );
    assert.match(shown, /perTxCapWei/);
    assert.match(shown, /"1000000000000000000"/);
    assert.match(shown, /"2000000000000000000"/);
    assert.match(shown, /Update the signed wallet/);
    assert.match(shown, /A fresh MAC is written/);
    assert.match(shown, /automatically when you allow/);
});

test("declining the policy update leaves the signed policy untouched", async () => {
    await withBridge(
        async ({ postUpdate, prompts }) => {
            const config = loadConfig();
            initPolicy(config, { force: true });
            const before = loadPolicy(config);

            const response = await postUpdate(policyUpdateRequest());
            assert.equal(response.status, 200);
            assert.deepEqual(await response.json(), { applied: false, reason: "declined" });
            assert.equal(loadPolicy(config).hash, before.hash);
            assert.equal(prompts(), 1);
        },
        (card) => {
            card.handleInput("\x1b");
        },
    );
});

test("disconnecting while a policy card is open cannot sign a late approval", async () => {
    const pending = new AbortController();
    await withBridge(
        async ({ approvals, prompts }) => {
            const config = loadConfig();
            initPolicy(config, { force: true });
            const original = loadPolicy(config).hash;
            const result = await approvals.updatePolicy(policyUpdateRequest(), pending.signal);
            assert.equal(result.applied, false);
            assert.equal(prompts(), 1);
            assert.equal(loadPolicy(config).hash, original);
        },
        (card) => {
            cardText(card);
            card.handleInput("\t");
            pending.abort();
            card.handleInput("\r");
        },
    );
});

test("policy updates refuse malformed and unknown-chain requests and cannot be requested over HTTP", async () => {
    await withBridge(async ({ file, postUpdate, prompts }) => {
        const config = loadConfig();
        initPolicy(config, { force: true });
        const before = loadPolicy(config).hash;

        const bad = await postUpdate(
            policyUpdateRequest({
                changes: [{ kind: "raise_cap", field: "agentMode", valueWei: "1" }],
            }),
        );
        assert.equal(bad.status, 400);
        const unknownChain = await postUpdate(
            policyUpdateRequest({
                changes: [{ kind: "add_chain", chainId: 999999 }],
            }),
        );
        assert.equal(unknownChain.status, 200);
        assert.deepEqual(await unknownChain.json(), { applied: false, reason: "no_change" });

        const info = JSON.parse(readFileSync(file, "utf8")) as { url: string; token: string };
        const unauthenticated = await fetch(`${info.url}/policy-update`, {
            method: "POST",
            headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
            body: JSON.stringify(policyUpdateRequest()),
        });
        assert.equal(unauthenticated.status, 404);
        assert.equal(prompts(), 0);
        assert.equal(loadPolicy(config).hash, before);
    });
});
