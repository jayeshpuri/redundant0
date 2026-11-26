/**
 * RPC error helpers shared by the public wallet and the shielded signer.
 *
 * ethers and the Railgun SDK hide the node's own error. Railgun's sanitizeError
 * renames any "missing revert data" error to "RPC connection error.", even when
 * the real cause is an Anvil fork whose upstream refused an archive read. ethers
 * keeps the node's JSON-RPC error under `info.error` (call exceptions such as
 * eth_estimateGas) or `error` (other requests). These helpers return only that
 * node message, never the wrapped transaction payload.
 */

import { randomBytes } from "node:crypto";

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

/**
 * True when an Anvil fork could not read untouched state from its upstream RPC.
 * Public RPCs such as publicnode only serve recent blocks without a token, so a
 * fork goes stale once its fork block falls out of that window (within about an
 * hour of starting).
 */
export function isStaleForkError(text: string): boolean {
  return /archive requests require|failed to get account for/i.test(text);
}

export const STALE_FORK_HINT =
  "The local Sepolia fork cannot read chain state from its upstream RPC (usually because the fork is older than the " +
  "public RPC serves). Restart the demo (`make demo-stop`, then `make demo`; demo state on the old fork is lost) or set " +
  "SEPOLIA_UPSTREAM_RPC to an archive RPC.";

/**
 * A "stale fork: …" description when the RPC cannot read untouched upstream
 * state, else undefined. It reads a fresh random address, which no fork has
 * cached; on a normal RPC that is just a zero balance. Other errors (a flaky
 * connection) are not reported as staleness.
 */
export async function forkStaleness(provider: { getBalance(address: string): Promise<unknown> }): Promise<string | undefined> {
  try {
    await provider.getBalance(`0x${randomBytes(20).toString("hex")}`);
    return undefined;
  } catch (error) {
    const text = rpcNodeError(error) ?? (error instanceof Error ? error.message : String(error));
    return isStaleForkError(text) ? `stale fork: ${text} ${STALE_FORK_HINT}` : undefined;
  }
}

function nodeMessage(value: unknown): string | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { code, message } = value as { code?: unknown; message?: unknown };
  if (typeof code !== "number" || typeof message !== "string" || !message.trim()) return undefined;
  const flat = message.replace(/\s+/g, " ").trim();
  return flat.length > MAX_DETAIL ? `${flat.slice(0, MAX_DETAIL)}…` : flat;
}
