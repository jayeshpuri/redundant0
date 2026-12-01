/**
 * Wire-side chain identity check for an RPC endpoint.
 *
 * Providers across the wallet are pinned with `staticNetwork`, so ethers
 * never asks the endpoint which chain it serves: `getNetwork()` just echoes
 * the configured chain ID back, even for a closed port. Anything that is
 * about to trust an RPC (sign under its chain ID, deploy, start a seller,
 * accept a simulation result) must ask `eth_chainId` explicitly first.
 *
 * Errors name the endpoint by host only: hosted RPC credentials live in the
 * userinfo, the path (`/v2/<key>`) and the query (`?apikey=`), and none of
 * them may reach a log, a thrown message, or the model.
 */
import { JsonRpcProvider } from "ethers";

import { describeHost } from "./mcp/egress.ts";

/** Remove every credential-bearing piece of `url` that might appear in `text`. */
function scrub(text: string, url: string): string {
    let out = text.split(url).join(describeHost(url));
    try {
        const parsed = new URL(url);
        for (const secret of [parsed.username, parsed.password, parsed.search, parsed.search.slice(1)]) {
            if (secret) out = out.split(secret).join("***");
        }
        if (parsed.pathname && parsed.pathname !== "/") out = out.split(parsed.pathname).join("/***");
    } catch {
        // Not a URL: nothing more to strip than the literal string above.
    }
    return out;
}

/** Ask the endpoint for its chain ID (no caching, no static network). */
export async function readRpcChainId(url: string): Promise<number> {
    // staticNetwork with a placeholder chain only skips ethers' own detection
    // (which retries forever on a dead endpoint); the explicit eth_chainId
    // below is what actually goes over the wire.
    const provider = new JsonRpcProvider(url, 1, { staticNetwork: true, cacheTimeout: -1 });
    try {
        const raw = await provider.send("eth_chainId", []);
        const id = Number(BigInt(raw as string));
        if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`invalid eth_chainId answer ${String(raw)}`);
        return id;
    } catch (error) {
        const err = error as { shortMessage?: string; message?: string };
        const reason = scrub(String(err.shortMessage ?? err.message ?? error), url);
        throw new Error(`cannot read the chain ID of RPC ${describeHost(url)}: ${reason}`);
    } finally {
        provider.destroy();
    }
}

/**
 * Fail closed unless the endpoint really serves `expected`. `who` names the
 * caller in the message ("the signer", "live deploy", ...).
 */
export async function assertRpcChainId(url: string, expected: number, who: string): Promise<void> {
    const reported = await readRpcChainId(url);
    if (reported !== expected) {
        throw new Error(
            `RPC ${describeHost(url)} reports chain ${reported}, but ${who} is configured for ${expected}. ` +
                `Fix the RPC URL or the chain configuration; ${who} refuses to run against a different chain.`,
        );
    }
}
