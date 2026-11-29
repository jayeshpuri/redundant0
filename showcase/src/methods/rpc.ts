import { DEFAULT_SEPOLIA_RPC_URL } from "../../../wallet/src/chains.ts";
import type { ShowcaseMethod } from "../types.ts";

interface RpcResponse {
  jsonrpc?: unknown;
  id?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown };
}

export const rpcRequest: ShowcaseMethod = async (input, context) => {
  const url = typeof input.url === "string" && input.url.trim() ? input.url : DEFAULT_SEPOLIA_RPC_URL;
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
  const payload = await response.json() as RpcResponse;
  if (payload.error) {
    throw new Error(`rpc.request ${method} failed: ${String(payload.error.code)} ${String(payload.error.message)}`);
  }
  if (!("result" in payload)) throw new Error(`rpc.request ${method} returned no result`);
  return payload;
};
