/** Shared helpers for MCP tests: a fake Pi approval bridge and an MCP client for the wallet server. */
import { writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { validApprovalRequest } from "../../../approval-bridge.ts";
import { validPasswordCard } from "../../../password-prompt.ts";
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
    /** Next answers to the masked wallet-password card (POST /password); undefined or empty = the user cancels. */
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
    const server: Server = createHttpServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
            body += chunk;
        });
        req.on("end", () => {
            const ok = req.headers.authorization === `Bearer ${token}`;
            let parsed: Record<string, unknown> = {};
            try {
                parsed = JSON.parse(body) as Record<string, unknown>;
            } catch {
                // recorded as empty
            }
            res.setHeader("content-type", "application/json");
            if (req.url === "/policy-update") {
                if (!ok) {
                    res.statusCode = 401;
                    res.end(JSON.stringify({ error: "unauthorised" }));
                    return;
                }
                if (!validPolicyUpdateRequest(parsed)) {
                    bridge.rejected.push(parsed);
                    res.statusCode = 400;
                    res.end(JSON.stringify({ error: "invalid policy update request" }));
                    return;
                }
                bridge.policyUpdates.push(parsed);
                Promise.resolve(bridge.onPolicyUpdate?.(parsed))
                    .then(() => res.end(JSON.stringify({ applied: bridge.policyDecisions.shift() ?? false })))
                    .catch((error: unknown) => {
                        res.statusCode = 500;
                        res.end(JSON.stringify({ error: `onPolicyUpdate failed: ${String(error)}` }));
                    });
                return;
            }
            if (req.url === "/password") {
                if (!ok || !validPasswordCard(parsed)) {
                    res.statusCode = ok ? 400 : 401;
                    res.end(JSON.stringify({ error: "invalid password request" }));
                    return;
                }
                bridge.passwordPrompts.push(parsed);
                const answer = bridge.passwords.shift();
                res.end(JSON.stringify(answer === undefined ? { cancelled: true } : { password: answer }));
                return;
            }
            bridge.seen.push(parsed);
            // Same validation as the real Pi bridge, so a request it would refuse
            // (e.g. an over-long 0zk recipient) fails here instead of passing silently.
            if (!validApprovalRequest(parsed)) {
                bridge.rejected.push(parsed);
                res.statusCode = 400;
                res.end(JSON.stringify({ error: "invalid approval request" }));
                return;
            }
            const hook = bridge.beforeDecision;
            bridge.beforeDecision = undefined;
            Promise.resolve(hook?.())
                .then(() => res.end(JSON.stringify({ allowed: ok && (bridge.decisions.shift() ?? false) })))
                .catch((error: unknown) => {
                    res.statusCode = 500;
                    res.end(JSON.stringify({ error: `beforeDecision failed: ${String(error)}` }));
                });
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    writeFileSync(bridge.file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), { mode: 0o600 });
    bridge.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
    return bridge;
}

export async function connect(env: Record<string, string | undefined>): Promise<Client> {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [new URL("../../../src/mcp/server.ts", import.meta.url).pathname],
        env: Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as Record<string, string>,
        stderr: "pipe",
    });
    const client = new Client({ name: "wallet-test", version: "0.1.0" });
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
