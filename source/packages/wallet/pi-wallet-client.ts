import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import type { TSchema } from "typebox";

import { onWalletPassword, walletPasswordCapabilities, type PasswordCard } from "./src/password-channel.ts";
import { approvalCapabilities, onWalletApprovals, type ApprovalHandlers } from "./src/mcp/private-channel.ts";
import { requestStatusSource } from "./src/status-source-channel.ts";
import type { WalletStatusSource } from "./src/bridge.ts";

const SERVER = "pi-wallet";
const NAMESPACE = "mcp__pi_wallet";
const ENTRY = fileURLToPath(new URL("./src/mcp/server.ts", import.meta.url));
const TOOL_TIMEOUT_MS = 180_000;
const OUTPUT = {
    type: "object",
    properties: {
        content: {
            type: "array",
            items: { type: "object", properties: { type: { const: "text" }, text: { type: "string" } } },
        },
        isError: { type: "boolean" },
    },
    required: ["content"],
} as unknown as TSchema;

export function startPiWallet(
    pi: ExtensionAPI,
    ask: (card: PasswordCard, signal: AbortSignal) => Promise<string | undefined>,
    approvals?: ApprovalHandlers,
    /** Receives the child's read-only status endpoint for the footer, on any platform. */
    onStatusSource?: (source: WalletStatusSource) => void,
): { ready: Promise<void>; close: () => Promise<void> } {
    // No shell or configurable executable/script. Only this child can use the registered password handler.
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [ENTRY],
        env: Object.fromEntries(
            Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
        stderr: "pipe",
    });
    const client = new Client(
        { name: "safesign-pi-wallet", version: "1" },
        {
            capabilities: {
                experimental: {
                    ...walletPasswordCapabilities.experimental,
                    ...(approvals ? approvalCapabilities : {}),
                },
            },
        },
    );
    onWalletPassword(client, ask);
    if (approvals) onWalletApprovals(client, approvals);
    // Never send wallet stderr or raw protocol failures to the model.
    transport.stderr?.on("data", () => {});
    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        await client.close();
    };
    const ready = (async () => {
        await client.connect(transport);
        const { tools } = await client.listTools();
        if (closed) return;
        for (const tool of tools) {
            if (!/^[a-z][a-z0-9_]*$/.test(tool.name)) continue;
            pi.registerTool({
                name: `${NAMESPACE}__${tool.name}`,
                label: `${SERVER}/${tool.name}`,
                description: tool.description ?? `Wallet tool ${tool.name}`,
                parameters: tool.inputSchema as unknown as TSchema,
                outputSchema: OUTPUT,
                annotations: tool.annotations,
                namespace: { name: NAMESPACE, aliases: [SERVER] },
                exposure: "deferred",
                async execute(_id, params, signal) {
                    let result;
                    try {
                        result = CallToolResultSchema.parse(
                            await client.callTool(
                                { name: tool.name, arguments: params as Record<string, unknown> },
                                CallToolResultSchema,
                                { signal, timeout: TOOL_TIMEOUT_MS },
                            ),
                        );
                    } catch {
                        throw new Error("Wallet tool call failed or timed out.");
                    }
                    const content = result.content.flatMap((item) =>
                        item.type === "text" ? [{ type: "text" as const, text: item.text }] : [],
                    );
                    return {
                        content,
                        structuredContent: { content, ...(result.isError ? { isError: true } : {}) },
                        details: { server: SERVER, tool: tool.name },
                        ...(result.isError ? { isError: true } : {}),
                    };
                },
            });
        }
        // Ask the child for its read-only status endpoint over this private
        // pipe: the connection itself proves the registrant is our own wallet
        // child, so no /proc attestation is needed and every platform gets
        // the balance footer.
        if (onStatusSource) {
            void requestStatusSource(client)
                .then((reply) => {
                    if (!closed && reply && "port" in reply) onStatusSource(reply);
                })
                .catch(() => {
                    // The footer is optional; the tools registered above still work.
                });
        }
    })();
    return { ready, close };
}
