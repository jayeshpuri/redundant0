/**
 * RPC error helpers shared by the public wallet and the shielded signer.
 *
 * ethers and the Railgun SDK hide the node's own error. Railgun's sanitizeError
 * renames any "missing revert data" error to "RPC connection error.", even when
 * the node returned a precise reason (rate limit, auth, archive read). ethers
 * keeps the node's JSON-RPC error under `info.error` (call exceptions such as
 * eth_estimateGas) or `error` (other requests). These helpers return only that
 * node message, never the wrapped transaction payload.
 */

const MAX_DETAIL = 300;

/** The JSON-RPC node's own error message under ethers/Railgun wrappers, if any. */
export function rpcNodeError(error: unknown): string | undefined {
    let current: unknown = error;
    for (let depth = 0; depth < 4 && current !== null && typeof current === "object"; depth++) {
        const wrapped = current as { info?: { error?: unknown }; error?: unknown; cause?: unknown };
        for (const candidate of [wrapped.info?.error, wrapped.error]) {
            const message = nodeMessage(candidate);
            if (message) return message;
        }
        current = wrapped.cause;
    }
    return undefined;
}

function nodeMessage(value: unknown): string | undefined {
    if (value === null || typeof value !== "object") return undefined;
    const { code, message } = value as { code?: unknown; message?: unknown };
    if (typeof code !== "number" || typeof message !== "string" || !message.trim()) return undefined;
    const flat = message.replace(/\s+/g, " ").trim();
    return flat.length > MAX_DETAIL ? `${flat.slice(0, MAX_DETAIL)}…` : flat;
}
