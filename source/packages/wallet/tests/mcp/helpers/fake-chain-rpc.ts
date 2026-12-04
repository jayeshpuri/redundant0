/**
 * A loopback JSON-RPC stub that claims to be `chainId` and records every
 * method it is asked. Tests use it to point a component at "an RPC on the
 * wrong chain" without any live service. Every request path and query is
 * accepted, so a URL can carry synthetic credential markers.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeChainRpc {
    url: string;
    methods: string[];
    close: () => Promise<void>;
}

export async function startFakeChainRpc(chainId: number): Promise<FakeChainRpc> {
    const methods: string[] = [];
    const answer = (request: { id?: unknown; method?: string }) => {
        methods.push(String(request.method));
        switch (request.method) {
            case "eth_chainId":
            case "net_version":
                return {
                    jsonrpc: "2.0",
                    id: request.id,
                    result: request.method === "eth_chainId" ? `0x${chainId.toString(16)}` : String(chainId),
                };
            case "eth_blockNumber":
                return { jsonrpc: "2.0", id: request.id, result: "0x1" };
            case "eth_call":
                return { jsonrpc: "2.0", id: request.id, result: "0x" };
            case "eth_getBalance":
                return { jsonrpc: "2.0", id: request.id, result: "0xde0b6b3a7640000" };
            default:
                return { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "method not found" } };
        }
    };
    const server: Server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
            let parsed: unknown;
            try {
                parsed = JSON.parse(body);
            } catch {
                res.writeHead(400).end();
                return;
            }
            const reply = Array.isArray(parsed)
                ? parsed.map(answer)
                : answer(parsed as { id?: unknown; method?: string });
            res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${port}`,
        methods,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}
