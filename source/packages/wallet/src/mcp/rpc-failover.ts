/**
 * A JsonRpcProvider that fails over across several RPC URLs for one chain.
 *
 * Every wallet read and write goes through ethers' single `_send`, so
 * overriding it gives all callers (balances, simulation, `provider.send(...)`,
 * broadcasting) the same behaviour without changing their code:
 *
 * - each request has a hard timeout and no 429 retry loop: a throttled or
 *   stalled endpoint fails fast and the next URL is tried instead of hanging
 *   the caller (that hang is what turned the Pi footer into "Wallet
 *   unavailable");
 * - a URL is used only after it answered `eth_chainId` with the expected
 *   chain, so a fallback can never move the wallet to another network;
 * - the provider has a static network, so ethers never starts its endless
 *   "failed to detect network; retry in 1s" loop on a dead endpoint;
 * - after a failover it keeps the working URL, and tries the first one again
 *   after PRIMARY_RETRY_MS.
 *
 * JSON-RPC errors (a revert, a nonce error) arrive in a 200 response and are
 * returned as-is: only transport failures (timeout, network error, HTTP 429,
 * 5xx, unreadable body) move on to the next URL.
 */
import { FetchRequest, JsonRpcProvider, Network, type JsonRpcPayload, type JsonRpcResult } from "ethers";

import { describeHost } from "./egress.ts";

function envMs(name: string, fallback: number): number {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Per request. Tor adds latency, so this is generous; a stalled endpoint still gives up. */
export const RPC_REQUEST_TIMEOUT_MS = envMs("WALLET_RPC_TIMEOUT_MS", 15_000);
/** How long to stay on a fallback before trying the first URL again. */
export const PRIMARY_RETRY_MS = 5 * 60_000;

export class RpcChainMismatchError extends Error {
    readonly url: string;
    readonly got: bigint;
    readonly expected: number;

    constructor(url: string, got: bigint, expected: number) {
        super(`RPC chain ID ${got} does not match configured chainId ${expected} (${describeHost(url)})`);
        this.url = url;
        this.got = got;
        this.expected = expected;
    }
}

export class RpcUnavailableError extends Error {
    readonly failures: string[];

    constructor(failures: string[]) {
        super(`no RPC answered: ${failures.join("; ")}`);
        this.failures = failures;
    }
}

/** A short, key-free reason: the URL (which carries the API key) never reaches logs or the model. */
function failureReason(error: unknown, url: string): string {
    if (error instanceof RpcChainMismatchError) return `serves chain ${error.got}, not ${error.expected}`;
    const e = error as { code?: string; shortMessage?: string; message?: string; info?: { responseStatus?: string } };
    if (e?.code === "TIMEOUT") return "timed out";
    // ethers turns a 429 it may not retry (maxAttempts: 1) into a 599 with this text.
    if (/exceeded maximum retry limit/.test(`${e?.shortMessage ?? ""} ${e?.message ?? ""}`))
        return "HTTP 429 (rate limited)";
    const status = /\b(\d{3})\b/.exec(e?.info?.responseStatus ?? e?.shortMessage ?? "")?.[1];
    if (status) return `HTTP ${status}`;
    const message = (e?.shortMessage ?? e?.message ?? String(error)).split(url).join(describeHost(url));
    return message
        .replace(/\/v\d\/[A-Za-z0-9_-]{8,}/g, "/v…")
        .replace(/\s+/g, " ")
        .slice(0, 100);
}

type RpcResponse = JsonRpcResult | { id: number | string; error: { code: number; message: string } };

export interface FailoverOptions {
    timeoutMs?: number;
    /** Called when requests move to another URL (for logs); hosts only, never keys. */
    onSwitch?: (from: string, to: string, reason: string) => void;
    now?: () => number;
}

export class FailoverRpcProvider extends JsonRpcProvider {
    readonly urls: readonly string[];
    readonly expectedChainId: number;
    readonly #timeoutMs: number;
    readonly #onSwitch?: FailoverOptions["onSwitch"];
    readonly #now: () => number;
    readonly #verified = new Set<number>();
    #active = 0;
    #activeSince = 0;

    constructor(urls: readonly string[], chainId: number, options: FailoverOptions = {}) {
        const list = [...new Set(urls.map((url) => url.trim()).filter(Boolean))];
        if (!list.length) throw new Error("FailoverRpcProvider needs at least one RPC URL");
        super(list[0], chainId, { staticNetwork: Network.from(chainId) });
        this.urls = list;
        this.expectedChainId = chainId;
        this.#timeoutMs = options.timeoutMs ?? RPC_REQUEST_TIMEOUT_MS;
        this.#onSwitch = options.onSwitch;
        this.#now = options.now ?? Date.now;
    }

    /** The URL requests currently go to. */
    get activeUrl(): string {
        return this.urls[this.#active]!;
    }

    /** Make sure at least one URL serves the expected chain; returns the one in use. */
    async verify(): Promise<string> {
        await this._send({ method: "eth_chainId", params: [], id: 0, jsonrpc: "2.0" });
        return this.activeUrl;
    }

    override async _send(payload: JsonRpcPayload | Array<JsonRpcPayload>): Promise<Array<JsonRpcResult>> {
        let start = this.#active;
        if (start !== 0 && this.#now() - this.#activeSince >= PRIMARY_RETRY_MS) start = 0;
        const failures: string[] = [];
        let mismatch: RpcChainMismatchError | undefined;
        for (let step = 0; step < this.urls.length; step++) {
            const index = (start + step) % this.urls.length;
            const url = this.urls[index]!;
            try {
                if (!this.#verified.has(index)) await this.#verifyChain(index);
                const result = await this.#post(url, payload);
                if (index !== this.#active) {
                    this.#onSwitch?.(
                        describeHost(this.activeUrl),
                        describeHost(url),
                        failures.join("; ") || "recovered",
                    );
                    this.#active = index;
                    this.#activeSince = this.#now();
                }
                // ethers types _send as results only; error entries are handled by its caller.
                return result as Array<JsonRpcResult>;
            } catch (error) {
                if (error instanceof RpcChainMismatchError) mismatch ??= error;
                failures.push(`${describeHost(url)}: ${failureReason(error, url)}`);
            }
        }
        // A wrong chain is a configuration error, not an outage: say so plainly.
        if (mismatch && failures.length === 1) throw mismatch;
        throw new RpcUnavailableError(failures);
    }

    async #verifyChain(index: number): Promise<void> {
        const url = this.urls[index]!;
        const [response] = await this.#post(url, { method: "eth_chainId", params: [], id: 0, jsonrpc: "2.0" });
        if (!response || "error" in response) {
            throw new Error(
                `eth_chainId failed: ${response && "error" in response ? response.error.message : "no answer"}`,
            );
        }
        const chain = BigInt(response.result as string);
        if (chain !== BigInt(this.expectedChainId)) throw new RpcChainMismatchError(url, chain, this.expectedChainId);
        this.#verified.add(index);
    }

    async #post(url: string, payload: JsonRpcPayload | Array<JsonRpcPayload>): Promise<Array<RpcResponse>> {
        const request = new FetchRequest(url);
        request.timeout = this.#timeoutMs;
        // No 429 backoff loop: a throttled endpoint is skipped, not waited on.
        request.setThrottleParams({ maxAttempts: 1 });
        request.body = JSON.stringify(payload);
        request.setHeader("content-type", "application/json");
        const response = await request.send();
        response.assertOk();
        const body = response.bodyJson as RpcResponse | RpcResponse[];
        return Array.isArray(body) ? body : [body];
    }
}
