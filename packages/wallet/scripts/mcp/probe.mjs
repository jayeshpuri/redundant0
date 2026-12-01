import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const server = join(here, "..", "..", "src", "mcp", "server.ts");
const chainId = Number(process.env.EVM_CHAIN_ID ?? "11155111");

let stderr = "";
const transport = new StdioClientTransport({
    command: process.execPath,
    args: [server],
    // The probe checks only the public wallet. Keep the shielded signer off so
    // it never competes for wallet.lock with a Pi session that is already open.
    env: { ...process.env, WALLET_SIGNER_ENABLED: "0" },
    stderr: "pipe",
});
transport.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
});

const client = new Client({ name: "wallet-probe", version: "0.1.0" });
try {
    await client.connect(transport);
    const tools = await client.listTools();
    const statusResponse = await client.callTool({
        name: "wallet_status",
        arguments: {},
    });
    const catalogResponse = await client.callTool({
        name: "wallet_token_catalog",
        arguments: { chainId },
    });
    const status = JSON.parse(statusResponse.content?.[0]?.text ?? "{}");
    const catalog = JSON.parse(catalogResponse.content?.[0]?.text ?? "{}");
    const usdc = (catalog.tokens ?? []).find((token) => token.symbol === "USDC");
    console.log(
        JSON.stringify(
            {
                tools: tools.tools.map((tool) => tool.name),
                status,
                usdc,
            },
            null,
            2,
        ),
    );
    if (!status.connected || !usdc?.inPolicy || !usdc?.enabled) {
        console.error("probe: wallet is not connected or USDC is not enabled");
        process.exitCode = 1;
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (stderr.trim()) console.error(stderr.trim());
    process.exitCode = 1;
} finally {
    await client.close().catch(() => undefined);
}
