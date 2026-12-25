/** Shared helpers for MCP tests: a fake Pi approval bridge and an MCP client for the wallet server. */
import { writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { validApprovalRequest } from "../../../approval-bridge.ts";
import { onWalletPassword, walletPasswordCapabilities } from "../../../src/password-channel.ts";
import { approvalCapabilities, onWalletApprovals, type ApprovalHandlers } from "../../../src/mcp/private-channel.ts";
import { validPolicyUpdateRequest } from "../../../src/mcp/policy-update.ts";

export { TEST_ADDR_0, TEST_ADDR_1, TEST_ADDR_2, TEST_ADDR_3, TEST_KEY_0, TEST_KEY_1 } from "./fake-chain.ts";

export async function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address() as AddressInfo;
            server.close(() => resolve(address.port));
        });
    });
}

export interface FakeBridge {
    file: string;
    /** Requests the wallet sent to the approval window, in order. */
    seen: Array<Record<string, unknown>>;
    /** Next decisions; when empty the bridge denies. */
    decisions: boolean[];
    /** Requests the real Pi bridge would reject as malformed (answered 400, no decision used). */
    rejected: Array<Record<string, unknown>>;
    /** Next answers over the wallet child's stdio; undefined or empty = the user cancels. */
    passwords: Array<string | undefined>;
    /** Password cards the wallet asked Pi to show, in order (never the answers). */
    passwordPrompts: Array<Record<string, unknown>>;
    /** Policy-update requests the wallet sent after a denial, in order. */
    policyUpdates: Array<Record<string, unknown>>;
    /** Next answers to the policy-update card; when empty the update is declined. */
    policyDecisions: boolean[];
    /** Simulates the Pi host signing the accepted update. */
    onPolicyUpdate?: (request: Record<string, unknown>) => void | Promise<void>;
    /** Runs (once, then cleared) while the window is "open", before the decision is returned. */
    beforeDecision?: () => Promise<void> | void;
    close(): Promise<void>;
}

const fakeBridges = new Map<string, FakeBridge>();

export function testApprovalHandlers(bridge: FakeBridge): ApprovalHandlers {
    return {
        async approve(body) {
            const parsed = body as Record<string, unknown>;
            bridge.seen.push(parsed);
            if (!validApprovalRequest(parsed)) {
                bridge.rejected.push(parsed);
                throw new Error("Invalid approval request");
            }
            const hook = bridge.beforeDecision;
            bridge.beforeDecision = undefined;
            await hook?.();
            return { allowed: bridge.decisions.shift() ?? false };
        },
        async updatePolicy(body) {
            const parsed = body as Record<string, unknown>;
            if (!validPolicyUpdateRequest(parsed)) {
                bridge.rejected.push(parsed);
                throw new Error("Invalid policy update request");
            }
            bridge.policyUpdates.push(parsed);
            await bridge.onPolicyUpdate?.(parsed);
            return { applied: bridge.policyDecisions.shift() ?? false };
        },
    };
}

export function walletTestClient(name: string, bridge?: FakeBridge, approvals?: ApprovalHandlers): Client {
    const client = new Client(
        { name, version: "0.1.0" },
        {
            capabilities: {
                experimental: {
                    ...(bridge ? walletPasswordCapabilities.experimental : {}),
                    ...(bridge || approvals ? approvalCapabilities : {}),
                },
            },
        },
    );
    if (approvals || bridge) onWalletApprovals(client, approvals ?? testApprovalHandlers(bridge!));
    if (bridge) {
        onWalletPassword(client, async (card) => {
            bridge.passwordPrompts.push(card);
            return bridge.passwords.shift();
        });
    }
    return client;
}

/** Fake Pi approval bridge: answers from `decisions` and records every request. */
export async function startFakeBridge(dir: string): Promise<FakeBridge> {
    const token = "test-bridge-token";
    const bridge: FakeBridge = {
        file: join(dir, "approval-bridge.json"),
        seen: [],
        decisions: [],
        rejected: [],
        passwords: [],
        passwordPrompts: [],
        policyUpdates: [],
        policyDecisions: [],
        close: async () => {},
    };
    const server: Server = createHttpServer((_req, res) => {
        res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    writeFileSync(bridge.file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), { mode: 0o600 });
    fakeBridges.set(bridge.file, bridge);
    bridge.close = () => {
        fakeBridges.delete(bridge.file);
        return new Promise<void>((resolve) => server.close(() => resolve()));
    };
    return bridge;
}

export async function connect(env: Record<string, string | undefined>, approvals?: ApprovalHandlers): Promise<Client> {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../../../src/mcp/server.ts", import.meta.url))],
        env: Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as Record<string, string>,
        stderr: "pipe",
    });
    const client = walletTestClient("wallet-test", fakeBridges.get(env.WALLET_APPROVAL_BRIDGE ?? ""), approvals);
    await client.connect(transport);
    return client;
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const response = (await client.callTool({ name, arguments: args })) as {
        content?: Array<{ text?: string }>;
        isError?: boolean;
    };
    const value = JSON.parse(response.content?.[0]?.text ?? "{}") as Record<string, unknown>;
    return Object.assign(value, { __isError: Boolean(response.isError) });
}
