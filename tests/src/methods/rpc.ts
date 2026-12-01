import type { ShowcaseMethod } from "../types.ts";
import type { AnvilResource } from "./anvil.ts";

interface RpcResponse {
    jsonrpc?: unknown;
    id?: unknown;
    result?: unknown;
    error?: { code?: unknown; message?: unknown };
}

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export const rpcRequest: ShowcaseMethod = async (input, context) => {
    let url: string;
    if (typeof input.url === "string" && input.url.trim()) {
        url = input.url.trim();
    } else {
        const chains = [...context.resources.values()].filter(
            (resource): resource is AnvilResource => (resource as { kind?: string }).kind === "anvil",
        );
        if (chains.length !== 1) {
            throw new Error(
                "rpc.request requires with.url or exactly one started Anvil chain; tests never fall back to a real network",
            );
        }
        url = chains[0].url;
    }
    const parsed = new URL(url);
    if (!LOCAL_HOSTS.has(parsed.hostname)) {
        throw new Error(`rpc.request refuses non-local URL ${parsed.origin}; tests never use a real network`);
    }

    const method = input.method;
    const params = input.params ?? [];
    if (typeof method !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(method)) {
        throw new Error("rpc.request requires a valid JSON-RPC method");
    }
    if (!Array.isArray(params) && (typeof params !== "object" || params === null)) {
        throw new Error("rpc.request params must be an array or object");
    }

    const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: context.signal,
    });
    if (!response.ok) throw new Error(`rpc.request ${method} returned HTTP ${response.status}`);
    const payload = (await response.json()) as RpcResponse;
    if (payload.error) {
        throw new Error(`rpc.request ${method} failed: ${String(payload.error.code)} ${String(payload.error.message)}`);
    }
    if (!("result" in payload)) throw new Error(`rpc.request ${method} returned no result`);
    return payload;
};
