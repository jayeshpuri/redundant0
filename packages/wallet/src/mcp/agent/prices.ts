/**
 * Live USD prices from Chainlink AggregatorV3 feeds, read with eth_call on the
 * wallet's own RPC (no price API, nothing leaves the RPC connection).
 *
 * Feeds are signed into the policy (`agent.priceFeeds`), so the model cannot
 * point the wallet at its own "oracle". A feed is used only when its answer is
 * positive and younger than maxAgeSeconds by *block* time (testnet clocks
 * drift from wall time); otherwise the signed `agent.prices` entry is
 * used and the caller gets a warning. WETH falls back to the ETH feed (1:1).
 */
import { Contract, formatUnits, getAddress, type JsonRpcProvider } from "ethers";

import type { Policy } from "../policy.schema.ts";
import { agentPolicy } from "./policy-agent.ts";

const AGGREGATOR = [
    "function decimals() view returns (uint8)",
    "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
];

export interface PriceInfo {
    symbol: string;
    usd: number | null;
    source: "chainlink" | "signed policy" | "none";
    feed?: string;
    ageSeconds?: number;
    warning?: string;
}

export interface FeedReading {
    usd: number;
    ageSeconds: number;
}

/** One feed read, or why it cannot be used. */
export async function readFeed(
    provider: JsonRpcProvider,
    address: string,
    maxAgeSeconds: number,
    blockTime?: number,
): Promise<FeedReading | { error: string }> {
    try {
        const feed = new Contract(getAddress(address), AGGREGATOR, provider);
        const [decimals, round, now] = await Promise.all([
            feed.decimals() as Promise<bigint>,
            feed.latestRoundData() as Promise<[bigint, bigint, bigint, bigint, bigint]>,
            blockTime !== undefined
                ? Promise.resolve(blockTime)
                : provider.getBlock("latest").then((block) => block?.timestamp ?? Math.floor(Date.now() / 1000)),
        ]);
        const answer = round[1];
        const updatedAt = Number(round[3]);
        if (answer <= 0n) return { error: "feed answer is not positive" };
        const ageSeconds = Math.max(0, now - updatedAt);
        if (ageSeconds > maxAgeSeconds) return { error: `feed is stale (${ageSeconds}s old > ${maxAgeSeconds}s)` };
        return { usd: Number(formatUnits(answer, Number(decimals))), ageSeconds };
    } catch (error) {
        return { error: `feed read failed: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}` };
    }
}

function feedFor(policy: Policy | undefined, chainId: number, symbol: string) {
    const feeds = (agentPolicy(policy).priceFeeds ?? []).filter((feed) => feed.chainId === chainId);
    const upper = symbol.toUpperCase();
    return (
        feeds.find((feed) => feed.symbol.toUpperCase() === upper) ??
        (upper === "WETH" ? feeds.find((feed) => feed.symbol.toUpperCase() === "ETH") : undefined)
    );
}

function signedPrice(policy: Policy | undefined, symbol: string): number | undefined {
    const prices = agentPolicy(policy).prices;
    const value = prices[symbol.toUpperCase()] ?? prices[symbol];
    return value === undefined ? undefined : Number(value);
}

/** USD price of one symbol: live feed first, then the signed table. */
export async function priceInfo(
    provider: JsonRpcProvider,
    policy: Policy | undefined,
    chainId: number,
    symbol: string,
    blockTime?: number,
): Promise<PriceInfo> {
    const feed = feedFor(policy, chainId, symbol);
    const fallback = signedPrice(policy, symbol);
    if (feed) {
        const reading = await readFeed(provider, feed.address, feed.maxAgeSeconds, blockTime);
        if (!("error" in reading))
            return {
                symbol,
                usd: reading.usd,
                source: "chainlink",
                feed: getAddress(feed.address),
                ageSeconds: reading.ageSeconds,
            };
        const warning = `price_feed_unusable:${symbol}:${reading.error}${fallback !== undefined ? " (using the signed price)" : ""}`;
        return fallback !== undefined
            ? { symbol, usd: fallback, source: "signed policy", warning }
            : { symbol, usd: null, source: "none", warning };
    }
    return fallback !== undefined
        ? { symbol, usd: fallback, source: "signed policy" }
        : { symbol, usd: null, source: "none" };
}

/**
 * The signed price table with every configured feed's live value merged in,
 * for the outflow check. Symbols with an unusable feed keep their signed price.
 */
export async function livePriceTable(
    provider: JsonRpcProvider,
    policy: Policy,
    chainId: number,
): Promise<{ prices: Record<string, string>; warnings: string[] }> {
    const agent = agentPolicy(policy);
    const prices: Record<string, string> = { ...agent.prices };
    const warnings: string[] = [];
    const feeds = (agent.priceFeeds ?? []).filter((feed) => feed.chainId === chainId);
    if (!feeds.length) return { prices, warnings };
    const blockTime = await provider
        .getBlock("latest")
        .then((block) => block?.timestamp)
        .catch(() => undefined);
    const symbols = new Set(feeds.map((feed) => feed.symbol.toUpperCase()));
    if (symbols.has("ETH")) symbols.add("WETH");
    for (const symbol of symbols) {
        const info = await priceInfo(provider, policy, chainId, symbol, blockTime);
        if (info.source === "chainlink" && info.usd !== null) prices[symbol] = String(info.usd);
        if (info.warning) warnings.push(info.warning);
    }
    return { prices, warnings: [...new Set(warnings)] };
}
