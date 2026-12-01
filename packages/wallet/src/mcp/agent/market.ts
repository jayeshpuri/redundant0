/**
 * Buy-any-token market plumbing, all on-chain through the wallet's own RPC
 * (no price, token or aggregator API):
 *
 *  - resolveToken(): symbol -> address ONLY from trusted local sources (signed
 *    policy tokens, the built-in catalog, a hash-pinned token list file). Any
 *    other token must be given by contract address; its name/symbol are read
 *    on-chain, sanitized and marked unverified, and a symbol that copies a
 *    listed token is flagged as impersonation.
 *  - bestRoute(): Uniswap V3 QuoterV2 over every fee tier, direct or via WETH.
 *  - twapCheck(): spot tick vs the pool's own TWAP (pool.observe), per hop.
 *  - runProbe(): TradeProbe runtime placed at the user's address with an
 *    eth_call state override: buy, measure, sell back, measure. Nothing is
 *    broadcast and the node discards the state.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
    AbiCoder,
    Contract,
    Interface,
    ZeroAddress,
    getAddress,
    isAddress,
    solidityPacked,
    toUtf8String,
    type JsonRpcProvider,
} from "ethers";

import { tokensForChain } from "../catalogs.ts";
import type { Policy } from "../policy.schema.ts";
import { runtime } from "../state.ts";
import { agentPolicy } from "./policy-agent.ts";
import { TRADE_PROBE_RUNTIME } from "./trade-probe.ts";

export const FEE_TIERS = [100, 500, 3000, 10_000] as const;

export const DEFAULT_TOKEN_BUY = {
    unlistedMaxUsd: "0",
    maxTaxPct: 5,
    maxPriceImpactPct: 10,
    twapSeconds: 1800,
    maxTwapDeviationPct: 5,
};

export function tokenBuyLimits(policy: Policy | undefined) {
    return { ...DEFAULT_TOKEN_BUY, ...(agentPolicy(policy).tokenBuy ?? {}) };
}

const ERC20_META = new Interface([
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
]);
export const ROUTER_V3 = new Interface([
    "function factory() view returns (address)",
    "function WETH9() view returns (address)",
    "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
    "function multicall(bytes[] data) payable returns (bytes[] results)",
    "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
]);
export const ROUTER_02 = new Interface([
    "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
    // MulticallExtended: the only way SwapRouter02 enforces a deadline.
    "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);
const QUOTER = new Interface([
    "function factory() view returns (address)",
    "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);
const FACTORY = ["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)"];
const POOL = [
    "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
    "function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)",
    "function liquidity() view returns (uint128)",
    "function observations(uint256 index) view returns (uint32 blockTimestamp, int56 tickCumulative, uint160 secondsPerLiquidityCumulativeX128, bool initialized)",
];
/** Shortest TWAP window the wallet will rely on at all. */
export const MIN_TWAP_SECONDS = 60;
const PROBE = new Interface([
    "function probe((address router, bool router02, address quoter, bytes buyPath, bytes sellPath, address tokenIn, address tokenOut, uint256 amountIn, bool nativeIn) t) returns ((bool buyOk, bytes buyError, uint256 quotedBuy, uint256 received, bool sellOk, bytes sellError, uint256 quotedSell, uint256 soldBack) r)",
]);

// ---------- tokens ----------

export interface ResolvedToken {
    address: string; // WETH for native
    symbol: string;
    name?: string;
    decimals: number;
    native: boolean;
    /** In the signed policy, the built-in catalog or the pinned token list. */
    listed: boolean;
    source: "native" | "policy" | "catalog" | "token list" | "on-chain (unverified)";
    /** Unlisted only: the symbol copies a listed token's symbol. */
    impersonates?: string;
}

interface ListedToken {
    address: string;
    symbol: string;
    decimals: number;
    name?: string;
    source: "policy" | "catalog" | "token list";
}

let tokenListCache:
    { file: string; mtimeMs: number; sha: string; tokens: Array<ListedToken & { chainId: number }> } | undefined;

export function tokenListFile(): string {
    return process.env.WALLET_TOKEN_LIST_FILE ?? join(runtime.config.walletDir, "tokenlist.json");
}

/** Tokens from the local token list, only if its SHA-256 matches the signed pin. */
export function pinnedTokenList(
    policy: Policy | undefined,
    chainId: number,
): { tokens: ListedToken[]; warning?: string } {
    const pin = agentPolicy(policy).tokenList?.sha256;
    if (!pin) return { tokens: [] };
    const file = tokenListFile();
    if (!existsSync(file)) return { tokens: [], warning: `token list pinned in the policy but ${file} is missing` };
    try {
        const mtimeMs = statSync(file).mtimeMs;
        if (!tokenListCache || tokenListCache.file !== file || tokenListCache.mtimeMs !== mtimeMs) {
            const raw = readFileSync(file);
            const sha = createHash("sha256").update(raw).digest("hex");
            const parsed = JSON.parse(raw.toString("utf8")) as { tokens?: unknown[] };
            const tokens = (Array.isArray(parsed.tokens) ? parsed.tokens : []).flatMap((entry) => {
                const t = entry as Record<string, unknown>;
                if (typeof t.chainId !== "number" || typeof t.address !== "string" || !isAddress(t.address)) return [];
                if (typeof t.symbol !== "string" || typeof t.decimals !== "number" || t.decimals < 0 || t.decimals > 36)
                    return [];
                return [
                    {
                        chainId: t.chainId,
                        address: getAddress(t.address),
                        symbol: sanitizeLabel(t.symbol, 16),
                        decimals: t.decimals,
                        name: typeof t.name === "string" ? sanitizeLabel(t.name, 48) : undefined,
                        source: "token list" as const,
                    },
                ];
            });
            tokenListCache = { file, mtimeMs, sha, tokens };
        }
        if (tokenListCache.sha !== pin)
            return { tokens: [], warning: `token list ${file} does not match the signed SHA-256 pin; ignored` };
        return { tokens: tokenListCache.tokens.filter((t) => t.chainId === chainId) };
    } catch (error) {
        return {
            tokens: [],
            warning: `token list unreadable: ${error instanceof Error ? error.message : String(error)}`,
        };
    }
}

function listedTokens(policy: Policy | undefined, chainId: number): ListedToken[] {
    const out: ListedToken[] = [];
    const add = (token: ListedToken) => {
        if (!out.some((t) => t.address.toLowerCase() === token.address.toLowerCase())) out.push(token);
    };
    for (const t of policy?.tokens ?? [])
        if (t.chainId === chainId)
            add({ address: getAddress(t.address), symbol: t.symbol, decimals: t.decimals, source: "policy" });
    for (const t of tokensForChain(chainId))
        add({ address: getAddress(t.address), symbol: t.symbol, decimals: t.decimals, source: "catalog" });
    for (const t of pinnedTokenList(policy, chainId).tokens) add(t);
    return out;
}

/** Strip control/format characters and bidi overrides; attacker-chosen token names reach the model and the approval window. */
export function sanitizeLabel(value: string, max = 32): string {
    const cleaned = value
        .normalize("NFKC")
        .replace(/[\t\n\r\f\v\u2028\u2029]/g, " ")
        .replace(/\p{C}/gu, "")
        .replace(/\s+/g, " ")
        .trim();
    return (cleaned || "?").slice(0, max);
}

async function readString(
    provider: JsonRpcProvider,
    address: string,
    fn: "name" | "symbol",
): Promise<string | undefined> {
    try {
        const raw = await provider.call({ to: address, data: ERC20_META.encodeFunctionData(fn) });
        try {
            return String(ERC20_META.decodeFunctionResult(fn, raw)[0]);
        } catch {
            // bytes32-returning tokens (e.g. MKR)
            if (raw.length === 66) return toUtf8String(raw).replace(/\0+$/, "");
            return undefined;
        }
    } catch {
        return undefined;
    }
}

/**
 * Resolve what the user named. Symbols only match trusted local lists; a
 * symbol that matches several different addresses is ambiguous and refused.
 */
export async function resolveToken(
    provider: JsonRpcProvider,
    policy: Policy | undefined,
    chainId: number,
    query: string,
    weth: string,
    nativeSymbol: string,
): Promise<ResolvedToken | { error: string; candidates?: Array<{ symbol: string; address: string; source: string }> }> {
    const q = query.trim();
    if (q.toUpperCase() === "ETH" || q.toUpperCase() === nativeSymbol.toUpperCase()) {
        return {
            address: getAddress(weth),
            symbol: nativeSymbol,
            decimals: 18,
            native: true,
            listed: true,
            source: "native",
        };
    }
    const listed = listedTokens(policy, chainId);
    if (/^0x[0-9a-fA-F]{40}$/.test(q)) {
        if (!isAddress(q.toLowerCase())) return { error: `${q} is not a valid address` };
        let address: string;
        try {
            address = getAddress(q);
        } catch {
            return { error: `${q} has an invalid checksum; check the address` };
        }
        const known = listed.find((t) => t.address === address);
        if (known)
            return {
                address,
                symbol: known.symbol,
                name: known.name,
                decimals: known.decimals,
                native: false,
                listed: true,
                source: known.source,
            };
        const code = await provider.getCode(address).catch(() => "0x");
        if (!code || code === "0x")
            return { error: `${address} has no contract code on chain ${chainId}; not a token` };
        let decimals: number;
        try {
            decimals = Number(
                ERC20_META.decodeFunctionResult(
                    "decimals",
                    await provider.call({ to: address, data: ERC20_META.encodeFunctionData("decimals") }),
                )[0],
            );
        } catch {
            return { error: `${address} does not answer decimals(); not an ERC-20 token` };
        }
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36)
            return { error: `${address} reports ${decimals} decimals; refusing an unusual token` };
        const symbol = sanitizeLabel((await readString(provider, address, "symbol")) ?? "?", 16);
        const name = sanitizeLabel((await readString(provider, address, "name")) ?? "?", 48);
        const clash = [...listed.map((t) => t.symbol), nativeSymbol, "ETH", "WETH"].find(
            (s) => s.toUpperCase() === symbol.toUpperCase(),
        );
        return {
            address,
            symbol,
            name,
            decimals,
            native: false,
            listed: false,
            source: "on-chain (unverified)",
            ...(clash ? { impersonates: clash } : {}),
        };
    }
    const matches = listed.filter((t) => t.symbol.toUpperCase() === q.toUpperCase());
    if (!matches.length) {
        return {
            error: `"${q}" is not in the signed policy, the built-in catalog or the pinned token list on chain ${chainId}. Ask the user for the token's contract address (never guess one from a symbol).`,
        };
    }
    if (matches.length > 1) {
        return {
            error: `"${q}" matches ${matches.length} different contracts; ask the user which address they mean`,
            candidates: matches.map((t) => ({ symbol: t.symbol, address: t.address, source: t.source })),
        };
    }
    const t = matches[0]!;
    return {
        address: t.address,
        symbol: t.symbol,
        name: t.name,
        decimals: t.decimals,
        native: false,
        listed: true,
        source: t.source,
    };
}

// ---------- routes ----------

export interface V3Venue {
    name: string;
    router: string;
    quoter: string;
    router02: boolean;
}

export interface Route {
    tokens: string[];
    fees: number[];
    pools: string[];
    path: string; // encoded buy path
    amountOut: bigint;
    gasEstimate: bigint;
}

export function encodePath(tokens: string[], fees: number[]): string {
    if (tokens.length !== fees.length + 1) throw new Error("path needs one fee per hop");
    const types: string[] = [];
    const values: Array<string | number> = [];
    tokens.forEach((token, index) => {
        types.push("address");
        values.push(getAddress(token));
        if (index < fees.length) {
            types.push("uint24");
            values.push(fees[index]!);
        }
    });
    return solidityPacked(types, values);
}

export function reversePath(tokens: string[], fees: number[]): string {
    return encodePath([...tokens].reverse(), [...fees].reverse());
}

/** QuoterV2 is non-view (it reverts internally); call it statically. */
export async function quotePath(
    provider: JsonRpcProvider,
    quoter: string,
    path: string,
    amountIn: bigint,
): Promise<{ amountOut: bigint; gasEstimate: bigint } | undefined> {
    try {
        const raw = await provider.call({
            to: quoter,
            data: QUOTER.encodeFunctionData("quoteExactInput", [path, amountIn]),
        });
        const decoded = QUOTER.decodeFunctionResult("quoteExactInput", raw);
        return { amountOut: decoded[0] as bigint, gasEstimate: decoded[3] as bigint };
    } catch {
        return undefined;
    }
}

/** The router's factory and WETH9, and a check that the signed quoter prices the same factory. */
export async function venueInfo(
    provider: JsonRpcProvider,
    venue: V3Venue,
): Promise<{ factory: string; weth: string } | { error: string }> {
    try {
        const router = new Contract(venue.router, ROUTER_V3, provider);
        const quoter = new Contract(venue.quoter, QUOTER, provider);
        const [factory, weth, quoterFactory] = await Promise.all([
            router.factory() as Promise<string>,
            router.WETH9() as Promise<string>,
            quoter.factory() as Promise<string>,
        ]);
        if (getAddress(factory) !== getAddress(quoterFactory))
            return { error: `the signed quoter prices factory ${quoterFactory}, but the router uses ${factory}` };
        return { factory: getAddress(factory), weth: getAddress(weth) };
    } catch (error) {
        return {
            error: `cannot read the signed Uniswap V3 router/quoter: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`,
        };
    }
}

async function poolsFor(factory: Contract, a: string, b: string): Promise<Array<{ fee: number; pool: string }>> {
    const out: Array<{ fee: number; pool: string }> = [];
    for (const fee of FEE_TIERS) {
        const pool = (await factory.getPool(a, b, fee).catch(() => ZeroAddress)) as string;
        if (pool && pool !== ZeroAddress) out.push({ fee, pool: getAddress(pool) });
    }
    return out;
}

/** Best Uniswap V3 route for an exact input: every fee tier, direct or one hop through WETH. */
export async function bestRoute(
    provider: JsonRpcProvider,
    venue: V3Venue,
    factoryAddress: string,
    weth: string,
    tokenIn: string,
    tokenOut: string,
    amountIn: bigint,
): Promise<Route | undefined> {
    const factory = new Contract(factoryAddress, FACTORY, provider);
    const candidates: Array<Omit<Route, "amountOut" | "gasEstimate" | "path">> = [];
    for (const { fee, pool } of await poolsFor(factory, tokenIn, tokenOut))
        candidates.push({ tokens: [tokenIn, tokenOut], fees: [fee], pools: [pool] });
    if (getAddress(tokenIn) !== getAddress(weth) && getAddress(tokenOut) !== getAddress(weth)) {
        const first = await poolsFor(factory, tokenIn, weth);
        const second = first.length ? await poolsFor(factory, weth, tokenOut) : [];
        for (const a of first)
            for (const b of second)
                candidates.push({ tokens: [tokenIn, weth, tokenOut], fees: [a.fee, b.fee], pools: [a.pool, b.pool] });
    }
    let best: Route | undefined;
    for (const candidate of candidates) {
        const path = encodePath(candidate.tokens, candidate.fees);
        const quote = await quotePath(provider, venue.quoter, path, amountIn);
        if (quote && quote.amountOut > 0n && (!best || quote.amountOut > best.amountOut))
            best = { ...candidate, path, ...quote };
    }
    return best;
}

/** Price impact of `amountIn` vs a 1/1000 probe on the same path, percent. */
export async function priceImpactPct(
    provider: JsonRpcProvider,
    quoter: string,
    path: string,
    amountIn: bigint,
    amountOut: bigint,
): Promise<number | undefined> {
    const probeIn = amountIn / 1000n > 0n ? amountIn / 1000n : 1n;
    const probe = await quotePath(provider, quoter, path, probeIn);
    if (!probe || probe.amountOut === 0n) return undefined;
    const spot = Number(probe.amountOut) / Number(probeIn);
    const actual = Number(amountOut) / Number(amountIn);
    return Math.max(0, (1 - actual / spot) * 100);
}

// ---------- TWAP ----------

export interface TwapReading {
    pool: string;
    spotTick?: number;
    twapTick?: number;
    deviationPct?: number;
    /** Window actually used: the configured one, or the pool's whole history when younger (>= MIN_TWAP_SECONDS). */
    windowSeconds?: number;
    unavailable?: string;
}

export function tickDeviationPct(spotTick: number, twapTick: number): number {
    return Math.abs(Math.pow(1.0001, spotTick - twapTick) - 1) * 100;
}

/** Age of the pool's oldest stored observation, like OracleLibrary.getOldestObservationSecondsAgo. */
async function oldestObservationAge(
    provider: JsonRpcProvider,
    pool: Contract,
    index: number,
    cardinality: number,
): Promise<number> {
    let oldest = (await pool.observations((index + 1) % Math.max(cardinality, 1))) as [bigint, bigint, bigint, boolean];
    if (!oldest[3]) oldest = (await pool.observations(0)) as [bigint, bigint, bigint, boolean];
    const now = (await provider.getBlock("latest"))?.timestamp ?? Math.floor(Date.now() / 1000);
    return Math.max(0, now - Number(oldest[0]));
}

/**
 * Spot vs the pool's own TWAP for each hop. A pool younger than `seconds` is
 * measured over its whole history (never less than MIN_TWAP_SECONDS); pools
 * without enough history are reported, not guessed.
 */
export async function twapCheck(provider: JsonRpcProvider, pools: string[], seconds: number): Promise<TwapReading[]> {
    const out: TwapReading[] = [];
    for (const address of pools) {
        const pool = new Contract(address, POOL, provider);
        try {
            const slot0 = (await pool.slot0()) as [bigint, bigint, bigint, bigint];
            const spotTick = Number(slot0[1]);
            const window = Math.min(
                seconds,
                await oldestObservationAge(provider, pool, Number(slot0[2]), Number(slot0[3])).catch(() => 0),
            );
            if (window < MIN_TWAP_SECONDS) {
                out.push({
                    pool: address,
                    spotTick,
                    unavailable: `pool has less than ${MIN_TWAP_SECONDS}s of price history`,
                });
                continue;
            }
            try {
                const [cumulatives] = (await pool.observe([window, 0])) as [bigint[]];
                const delta = cumulatives[1]! - cumulatives[0]!;
                let twapTick = Number(delta / BigInt(window));
                if (delta < 0n && delta % BigInt(window) !== 0n) twapTick -= 1; // round toward negative infinity, like OracleLibrary
                out.push({
                    pool: address,
                    spotTick,
                    twapTick,
                    deviationPct: tickDeviationPct(spotTick, twapTick),
                    windowSeconds: window,
                });
            } catch {
                out.push({ pool: address, spotTick, unavailable: `pool has less than ${window}s of price history` });
            }
        } catch (error) {
            out.push({
                pool: address,
                unavailable: `cannot read pool: ${error instanceof Error ? error.message.slice(0, 80) : String(error)}`,
            });
        }
    }
    return out;
}

// ---------- pre-trade simulation ----------

export interface ProbeOutcome {
    ok: true;
    buyOk: boolean;
    buyError?: string;
    quotedBuy: bigint;
    received: bigint;
    sellOk: boolean;
    sellError?: string;
    quotedSell: bigint;
    soldBack: bigint;
    /** Percent lost to a token tax on the buy (received vs the pool's quote). */
    buyTaxPct?: number;
    /** Percent lost to a token tax on the sell (sold back vs the pool's quote). */
    sellTaxPct?: number;
}

export function revertText(data: string): string {
    if (!data || data === "0x") return "reverted without a reason";
    try {
        if (data.startsWith("0x08c379a0"))
            return sanitizeLabel(String(AbiCoder.defaultAbiCoder().decode(["string"], `0x${data.slice(10)}`)[0]), 120);
        if (data.startsWith("0x4e487b71")) return `panic ${BigInt(`0x${data.slice(10)}`).toString()}`;
        const text = toUtf8String(data);
        if (/^[\x20-\x7e]+$/.test(text)) return sanitizeLabel(text, 120);
    } catch {
        // fall through
    }
    return `reverted with ${data.slice(0, 10)}`;
}

function taxPct(quoted: bigint, actual: bigint): number | undefined {
    if (quoted === 0n) return undefined;
    return Math.max(0, (1 - Number(actual) / Number(quoted)) * 100);
}

/**
 * Buy then sell back inside one eth_call, as the user (TradeProbe code placed
 * at the user's address). Returns `unavailable` when the RPC does not support
 * state overrides; the caller treats that as a finding, never as a pass.
 */
export async function runProbe(
    provider: JsonRpcProvider,
    user: string,
    venue: V3Venue,
    route: Route,
    amountIn: bigint,
    nativeIn: boolean,
): Promise<ProbeOutcome | { ok: false; unavailable: string }> {
    const data = PROBE.encodeFunctionData("probe", [
        {
            router: venue.router,
            router02: venue.router02,
            quoter: venue.quoter,
            buyPath: route.path,
            sellPath: reversePath(route.tokens, route.fees),
            tokenIn: route.tokens[0],
            tokenOut: route.tokens[route.tokens.length - 1],
            amountIn,
            nativeIn,
        },
    ]);
    let raw: string;
    try {
        raw = (await provider.send("eth_call", [
            { from: user, to: user, data, gas: "0x1c9c380" },
            "latest",
            { [getAddress(user)]: { code: TRADE_PROBE_RUNTIME } },
        ])) as string;
    } catch (error) {
        return {
            ok: false,
            unavailable: `this RPC cannot run the pre-trade simulation (eth_call state override): ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`,
        };
    }
    try {
        const r = PROBE.decodeFunctionResult("probe", raw)[0] as unknown as {
            buyOk: boolean;
            buyError: string;
            quotedBuy: bigint;
            received: bigint;
            sellOk: boolean;
            sellError: string;
            quotedSell: bigint;
            soldBack: bigint;
        };
        return {
            ok: true,
            buyOk: r.buyOk,
            buyError: r.buyOk ? undefined : revertText(r.buyError),
            quotedBuy: r.quotedBuy,
            received: r.received,
            sellOk: r.sellOk,
            sellError: r.sellOk || r.received === 0n ? undefined : revertText(r.sellError),
            quotedSell: r.quotedSell,
            soldBack: r.soldBack,
            buyTaxPct: r.buyOk ? taxPct(r.quotedBuy, r.received) : undefined,
            sellTaxPct: r.sellOk ? taxPct(r.quotedSell, r.soldBack) : undefined,
        };
    } catch (error) {
        return {
            ok: false,
            unavailable: `unexpected simulation result: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`,
        };
    }
}
