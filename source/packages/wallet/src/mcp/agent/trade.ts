/**
 * Buy (or sell) any ERC-20 through a signed Uniswap V3 venue, with live
 * on-chain prices and pre-trade safety checks. No external API: every number
 * comes from eth_call on the wallet's own RPC. With WALLET_TOR=1 (set by
 * `make demo` and live setup) or the Railgun signer on, that RPC goes
 * through Tor (shielded/tor.ts installTorProcessRouting) and fails closed.
 *
 *   wallet_token_price  live price of any token: Uniswap V3 quote + pool TWAP + Chainlink USD
 *   wallet_buy_quote    resolve -> best V3 route -> TWAP check -> buy/sell-back simulation -> findings
 *   wallet_buy_execute  re-quote + re-price + re-run every check, then exact approval + swap after ONE approval window
 *
 * Decisions (see policy-agent.ts for guard/beast):
 *   always refused: the simulation cannot buy, receives nothing, or cannot sell back (honeypot)
 *   guard refuses / beast warns: unlisted token over agent.tokenBuy.unlistedMaxUsd (default 0),
 *     symbol copying a listed token, tax/price impact/TWAP deviation above the signed limits,
 *     no TWAP history or no simulation for an unlisted token
 *   warnings: unverified metadata, owner powers simulation cannot see, stale price feeds
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
    Contract,
    Interface,
    formatUnits,
    getAddress,
    hexlify,
    parseUnits,
    randomBytes,
    type JsonRpcProvider,
} from "ethers";
import { z } from "zod";

import type { Policy } from "../policy.schema.ts";
import { maybeMask, runtime } from "../state.ts";
import type { NormalWallet } from "../wallet.ts";
import { errorText, executeCalls, ready, reply, requests, type CallSpec } from "./context.ts";
import {
    ROUTER_02,
    ROUTER_V3,
    bestRoute,
    pinnedTokenList,
    priceImpactPct,
    quotePath,
    resolveToken,
    runProbe,
    tokenBuyLimits,
    twapCheck,
    venueInfo,
    type ProbeOutcome,
    type ResolvedToken,
    type Route,
    type TwapReading,
    type V3Venue,
} from "./market.ts";
import { agentPolicy, usdValue, type OutflowItem } from "./policy-agent.ts";
import { priceInfo } from "./prices.ts";

const QUOTE_TTL_MS = 60_000;
const DEADLINE_S = 20 * 60;
const ERC20 = [
    "function approve(address spender, uint256 amount) returns (bool)",
    "function allowance(address owner, address spender) view returns (uint256)",
    "function balanceOf(address owner) view returns (uint256)",
];
const ERC20_IFACE = new Interface(ERC20);

export interface Assessment {
    alwaysDeny: string[];
    policyFindings: string[];
    warnings: string[];
}

interface TradeQuote {
    quoteId: string;
    chainId: number;
    account: string;
    venue: V3Venue;
    from: ResolvedToken;
    to: ResolvedToken;
    amountIn: bigint;
    route: Route;
    minOut: bigint;
    slippagePct: number;
    impactPct?: number;
    twap: TwapReading[];
    probe: ProbeOutcome | { ok: false; unavailable: string };
    usdIn?: number;
    usdSource: string;
    /** usdIn comes from the amount received because the spent token is unpriced. */
    valuedByOutput: boolean;
    assessment: Assessment;
    expiresAt: number;
    pollingId?: string;
}

const quotes = new Map<string, TradeQuote>();

function v3Venues(chainId: number): V3Venue[] {
    return (agentPolicy(runtime.policy?.policy).venues ?? [])
        .filter((venue) => venue.kind === "uniswap_v3" && venue.chainId === chainId && venue.quoter)
        .map((venue) => ({
            name: venue.name,
            router: getAddress(venue.address),
            quoter: getAddress(venue.quoter!),
            router02: (venue.routerVersion ?? "02") === "02",
        }));
}

const pct = (value: number | undefined) => (value === undefined ? "n/a" : `${value.toFixed(2)}%`);
const short = (address: string) => maybeMask(address) ?? address;
const label = (token: ResolvedToken) =>
    token.listed ? token.symbol : `${token.symbol} (unverified ${short(token.address)})`;

/** USD of an amount of a listed/native token (live feed or signed price); undefined for unlisted or unpriced tokens. */
async function usdOf(
    provider: JsonRpcProvider,
    policy: Policy,
    chainId: number,
    token: ResolvedToken,
    amount: bigint,
): Promise<{ usd?: number; source: string; warning?: string }> {
    if (!token.listed) return { source: "none" };
    const info = await priceInfo(provider, policy, chainId, token.symbol);
    if (info.usd === null) return { source: "none", warning: info.warning };
    return {
        usd: Number(formatUnits(amount, token.decimals)) * info.usd,
        source: `${info.source} ${token.symbol} price`,
        warning: info.warning,
    };
}

/**
 * USD value of a trade, read now: by what is spent, or (spent token unpriced,
 * e.g. selling an unlisted token) by the listed token received.
 */
async function valueTrade(
    provider: JsonRpcProvider,
    policy: Policy,
    chainId: number,
    from: ResolvedToken,
    amountIn: bigint,
    to: ResolvedToken,
    amountOut: bigint,
): Promise<{ usd?: number; source: string; warning?: string; valuedByOutput: boolean }> {
    const spent = await usdOf(provider, policy, chainId, from, amountIn);
    if (spent.usd !== undefined) return { ...spent, valuedByOutput: false };
    const received = await usdOf(provider, policy, chainId, to, amountOut);
    if (received.usd !== undefined)
        return { ...received, source: `${received.source} (valued by the amount received)`, valuedByOutput: true };
    return { ...spent, valuedByOutput: false };
}

/**
 * The unlisted-token cap (agent.tokenBuy.unlistedMaxUsd): refused in guard,
 * warnings in beast. Price-dependent, so it is re-run at execute and again at
 * send time with fresh prices.
 */
export function unlistedFindings(
    from: ResolvedToken,
    to: ResolvedToken,
    usdIn: number | undefined,
    limits: ReturnType<typeof tokenBuyLimits>,
): string[] {
    const unlisted = [from, to].filter((token) => !token.listed);
    if (!unlisted.length) return [];
    const cap = Number(limits.unlistedMaxUsd);
    const where = unlisted.map((t) => t.address).join(",");
    if (!(cap > 0)) return [`unlisted_token_not_allowed:${where} (agent.tokenBuy.unlistedMaxUsd is 0)`];
    if (usdIn === undefined) return [`unlisted_token_unpriced:${where}`];
    if (usdIn > cap) return [`unlisted_token_above_cap:${usdIn.toFixed(2)}>${cap.toFixed(2)}USD`];
    return [];
}

/** Pure decision logic, exported for unit tests. */
export function assessTrade(input: {
    from: ResolvedToken;
    to: ResolvedToken;
    usdIn?: number;
    impactPct?: number;
    twap: TwapReading[];
    probe: ProbeOutcome | { ok: false; unavailable: string };
    limits: ReturnType<typeof tokenBuyLimits>;
}): Assessment {
    const { from, to, limits, probe } = input;
    const out: Assessment = { alwaysDeny: [], policyFindings: [], warnings: [] };
    const unlisted = [from, to].filter((token) => !token.listed);
    for (const token of unlisted) {
        out.warnings.push(
            `unverified_token:${token.symbol}@${token.address} (name and symbol come from the contract; owner powers such as minting, pausing or blacklisting cannot be ruled out by simulation)`,
        );
        if (token.impersonates)
            out.policyFindings.push(`symbol_impersonates_listed_token:${token.symbol}@${token.address}`);
    }
    out.policyFindings.push(...unlistedFindings(from, to, input.usdIn, limits));

    if (input.impactPct === undefined) out.warnings.push("price_impact_unknown");
    else if (input.impactPct > limits.maxPriceImpactPct)
        out.policyFindings.push(`price_impact_above_max:${input.impactPct.toFixed(2)}%>${limits.maxPriceImpactPct}%`);

    for (const reading of input.twap) {
        if (reading.deviationPct !== undefined && reading.deviationPct > limits.maxTwapDeviationPct) {
            out.policyFindings.push(
                `twap_deviation:${reading.pool}:${reading.deviationPct.toFixed(2)}%>${limits.maxTwapDeviationPct}% (price is being moved right now)`,
            );
        } else if (reading.unavailable) {
            (unlisted.length ? out.policyFindings : out.warnings).push(
                `twap_unavailable:${reading.pool}:${reading.unavailable}`,
            );
        }
        if (reading.windowSeconds !== undefined && reading.windowSeconds < limits.twapSeconds) {
            out.warnings.push(
                `young_pool:${reading.pool}:TWAP over its whole ${reading.windowSeconds}s history (< ${limits.twapSeconds}s); new pools are easier to manipulate`,
            );
        }
    }

    if (!probe.ok) {
        (unlisted.length ? out.policyFindings : out.warnings).push(
            `safety_simulation_unavailable:${probe.unavailable}`,
        );
    } else if (!probe.buyOk) {
        out.alwaysDeny.push(`buy_simulation_failed:${probe.buyError}`);
    } else if (probe.received === 0n) {
        out.alwaysDeny.push("simulation_received_nothing");
    } else if (!probe.sellOk) {
        out.alwaysDeny.push(`cannot_sell_back:${probe.sellError} (honeypot: the token can be bought but not sold)`);
    } else if (probe.soldBack === 0n) {
        out.alwaysDeny.push("cannot_sell_back:selling returned nothing");
    }
    if (probe.ok) {
        for (const [side, value] of [
            ["buy", probe.buyTaxPct],
            ["sell", probe.sellTaxPct],
        ] as const) {
            if (value === undefined) continue;
            if (value > limits.maxTaxPct)
                out.policyFindings.push(`${side}_tax_above_max:${value.toFixed(2)}%>${limits.maxTaxPct}%`);
            else if (value > 0.5) out.warnings.push(`${side}_tax:${value.toFixed(2)}%`);
        }
    }
    return out;
}

export async function refreshTradeOutflowAtSendTime(
    provider: JsonRpcProvider,
    quoter: string,
    path: string,
    amountIn: bigint,
    minOut: bigint,
    output: Pick<ResolvedToken, "symbol" | "decimals">,
    outflow: OutflowItem,
): Promise<bigint> {
    const fresh = await quotePath(provider, quoter, path, amountIn);
    if (!fresh || fresh.amountOut < minOut) {
        throw new Error(
            `price moved: output now ${
                fresh ? formatUnits(fresh.amountOut, output.decimals) : "unavailable"
            } < minimum ${formatUnits(minOut, output.decimals)} ${output.symbol}`,
        );
    }
    if (outflow.valueAs) outflow.valueAs.amount = fresh.amountOut;
    return fresh.amountOut;
}

interface TradeArgs {
    token: string;
    spend: string;
    with: string;
    slippagePct: number;
}

/** Everything a quote needs; execute re-runs it so no check is ever stale. */
async function buildTrade(
    wallet: NormalWallet,
    policy: Policy,
    venue: V3Venue,
    args: TradeArgs,
): Promise<Omit<TradeQuote, "quoteId" | "expiresAt"> | { error: string; [key: string]: unknown }> {
    const provider = wallet.readProvider();
    const chainId = wallet.chainId;
    const info = await venueInfo(provider, venue);
    if ("error" in info) return info;
    const native = wallet.activeNetwork.nativeSymbol;
    const from = await resolveToken(provider, policy, chainId, args.with, info.weth, native);
    if ("error" in from) return { ...from, error: `spend token: ${from.error}` };
    const to = await resolveToken(provider, policy, chainId, args.token, info.weth, native);
    if ("error" in to) return { ...to, error: `token to buy: ${to.error}` };
    if (from.address === to.address)
        return { error: "the token to buy and the token to spend are the same asset (ETH and WETH wrap 1:1)" };
    let amountIn: bigint;
    try {
        amountIn = parseUnits(args.spend, from.decimals);
    } catch {
        return { error: `spend has more than ${from.decimals} decimals for ${from.symbol}` };
    }
    if (amountIn <= 0n) return { error: "spend must be greater than zero" };

    const route = await bestRoute(provider, venue, info.factory, info.weth, from.address, to.address, amountIn);
    if (!route)
        return {
            error: `no Uniswap V3 pool with liquidity for ${label(from)} -> ${label(to)} on ${venue.name} (direct or via WETH)`,
        };
    const limits = tokenBuyLimits(policy);
    const impactPct = await priceImpactPct(provider, venue.quoter, route.path, amountIn, route.amountOut);
    const minOut = (route.amountOut * BigInt(Math.round((100 - args.slippagePct) * 100))) / 10_000n;
    const twap = await twapCheck(provider, route.pools, limits.twapSeconds);
    const probe = await runProbe(provider, wallet.address, venue, route, amountIn, from.native);

    const value = await valueTrade(provider, policy, chainId, from, amountIn, to, route.amountOut);
    const assessment = assessTrade({ from, to, usdIn: value.usd, impactPct, twap, probe, limits });
    if (value.warning) assessment.warnings.push(value.warning);
    const list = pinnedTokenList(policy, chainId);
    if (list.warning) assessment.warnings.push(list.warning);
    return {
        chainId,
        account: wallet.address,
        venue,
        from,
        to,
        amountIn,
        route,
        minOut,
        slippagePct: args.slippagePct,
        impactPct,
        twap,
        probe,
        usdIn: value.usd,
        usdSource: value.source,
        valuedByOutput: value.valuedByOutput,
        assessment,
    };
}

function describeRoute(quote: Pick<TradeQuote, "route" | "from" | "to">): string {
    const names = quote.route.tokens.map((address, index) => {
        if (index === 0) return label(quote.from);
        if (index === quote.route.tokens.length - 1) return label(quote.to);
        return "WETH";
    });
    return names
        .map((name, index) =>
            index < quote.route.fees.length ? `${name} -(${quote.route.fees[index]! / 10_000}%)-> ` : name,
        )
        .join("");
}

function verdict(assessment: Assessment, mode: "guard" | "beast"): string {
    if (assessment.alwaysDeny.length) return `will be refused in every mode: ${assessment.alwaysDeny.join("; ")}`;
    if (assessment.policyFindings.length) {
        return mode === "guard"
            ? `will be refused in guard mode: ${assessment.policyFindings.join("; ")}`
            : `allowed in beast mode with warnings: ${assessment.policyFindings.join("; ")}`;
    }
    return "passes the safety checks; executing opens the approval window";
}

function serialize(quote: TradeQuote, mode: "guard" | "beast") {
    const probe = quote.probe;
    const outDecimals = quote.to.decimals;
    return {
        quoteId: quote.quoteId,
        chainId: quote.chainId,
        venue: `${quote.venue.name} ${short(quote.venue.router)}`,
        buy: {
            symbol: quote.to.symbol,
            address: short(quote.to.address),
            name: quote.to.name,
            listed: quote.to.listed,
            source: quote.to.source,
        },
        spend: {
            amount: formatUnits(quote.amountIn, quote.from.decimals),
            symbol: quote.from.symbol,
            listed: quote.from.listed,
            usd: quote.usdIn === undefined ? null : Number(quote.usdIn.toFixed(2)),
            usdSource: quote.usdSource,
        },
        route: describeRoute(quote),
        expectedOut: formatUnits(quote.route.amountOut, outDecimals),
        minOut: formatUnits(quote.minOut, outDecimals),
        unitPriceUsd:
            quote.usdIn !== undefined && quote.route.amountOut > 0n
                ? Number((quote.usdIn / Number(formatUnits(quote.route.amountOut, outDecimals))).toPrecision(6))
                : null,
        slippagePct: quote.slippagePct,
        priceImpactPct: quote.impactPct === undefined ? null : Number(quote.impactPct.toFixed(3)),
        twap: quote.twap.map((reading) => ({
            pool: short(reading.pool),
            windowSeconds: reading.windowSeconds,
            deviationPct: reading.deviationPct === undefined ? null : Number(reading.deviationPct.toFixed(3)),
            unavailable: reading.unavailable,
        })),
        safetySimulation: probe.ok
            ? {
                  buy: probe.buyOk ? "ok" : `failed: ${probe.buyError}`,
                  received: formatUnits(probe.received, outDecimals),
                  buyTaxPct: probe.buyTaxPct === undefined ? null : Number(probe.buyTaxPct.toFixed(3)),
                  sellBack:
                      probe.received === 0n ? "not attempted" : probe.sellOk ? "ok" : `failed: ${probe.sellError}`,
                  sellTaxPct: probe.sellTaxPct === undefined ? null : Number(probe.sellTaxPct.toFixed(3)),
                  roundTripLossPct:
                      probe.sellOk && quote.amountIn > 0n
                          ? Number(((1 - Number(probe.soldBack) / Number(quote.amountIn)) * 100).toFixed(3))
                          : null,
              }
            : { unavailable: probe.unavailable },
        verdict: verdict(quote.assessment, mode),
        refusedAlways: quote.assessment.alwaysDeny,
        policyFindings: quote.assessment.policyFindings,
        warnings: quote.assessment.warnings,
        expiresInSeconds: Math.max(0, Math.round((quote.expiresAt - Date.now()) / 1000)),
        pollingId: quote.pollingId,
        source: "on-chain only: Uniswap V3 QuoterV2, pool TWAP, Chainlink feed, local simulation (no external API)",
    };
}

export function registerTradeTools(server: McpServer): void {
    server.registerTool(
        "wallet_token_price",
        {
            description:
                "Live price of any token, read on-chain (no price API): Uniswap V3 quote against WETH (or a priced policy token) on the signed venue, the pool's TWAP, and USD via the signed Chainlink feed (falls back to the signed price table). Accepts a symbol from the trusted lists or a contract address. Read-only.",
            inputSchema: {
                token: z
                    .string()
                    .min(1)
                    .max(42)
                    .describe("Symbol (policy/catalog/pinned list) or 0x contract address."),
            },
        },
        async ({ token }) => {
            const state = ready();
            if ("error" in state) return reply({ error: state.error }, true);
            const { wallet, policy } = state;
            const provider = wallet.readProvider();
            const chainId = wallet.chainId;
            const venue = v3Venues(chainId)[0];
            const native = wallet.activeNetwork.nativeSymbol;
            const ethPrice = await priceInfo(provider, policy.policy, chainId, native);
            const warnings = ethPrice.warning ? [ethPrice.warning] : [];
            if (!venue) {
                const signedOnly = await priceInfo(provider, policy.policy, chainId, token);
                return reply({
                    token,
                    priceUsd: signedOnly.usd,
                    usdSource: signedOnly.source,
                    warnings: [
                        ...warnings,
                        "no uniswap_v3 venue in the signed policy; only feeds/signed prices are available",
                    ],
                });
            }
            const info = await venueInfo(provider, venue);
            if ("error" in info) return reply(info, true);
            const resolved = await resolveToken(provider, policy.policy, chainId, token, info.weth, native);
            if ("error" in resolved) return reply(resolved, true);
            if (resolved.native || resolved.address === info.weth) {
                return reply({
                    token: resolved.symbol,
                    priceUsd: ethPrice.usd,
                    usdSource: ethPrice.source,
                    feed: ethPrice.feed,
                    feedAgeSeconds: ethPrice.ageSeconds,
                    warnings,
                });
            }
            // Quote a small amount (1/1000 of a whole token) so the price is close to spot, then scale.
            const unit = 10n ** BigInt(resolved.decimals);
            const amount = unit / 1000n > 0n ? unit / 1000n : 1n;
            const scale = Number(unit) / Number(amount);
            const quoteTokens: Array<{ token: ResolvedToken; usd: number | null; source: string }> = [
                {
                    token: {
                        address: info.weth,
                        symbol: native,
                        decimals: 18,
                        native: true,
                        listed: true,
                        source: "native",
                    },
                    usd: ethPrice.usd,
                    source: ethPrice.source,
                },
            ];
            for (const t of policy.policy.tokens.filter(
                (t) =>
                    t.chainId === chainId &&
                    getAddress(t.address) !== info.weth &&
                    getAddress(t.address) !== resolved.address,
            )) {
                const p = await priceInfo(provider, policy.policy, chainId, t.symbol);
                if (p.usd !== null)
                    quoteTokens.push({
                        token: {
                            address: getAddress(t.address),
                            symbol: t.symbol,
                            decimals: t.decimals,
                            native: false,
                            listed: true,
                            source: "policy",
                        },
                        usd: p.usd,
                        source: p.source,
                    });
            }
            for (const quote of quoteTokens) {
                const route = await bestRoute(
                    provider,
                    venue,
                    info.factory,
                    info.weth,
                    resolved.address,
                    quote.token.address,
                    amount,
                );
                if (!route) continue;
                const perToken = Number(formatUnits(route.amountOut, quote.token.decimals)) * scale;
                const twap = await twapCheck(provider, route.pools, tokenBuyLimits(policy.policy).twapSeconds);
                const signed = resolved.listed
                    ? await priceInfo(provider, policy.policy, chainId, resolved.symbol)
                    : undefined;
                return reply({
                    token: {
                        symbol: resolved.symbol,
                        name: resolved.name,
                        address: short(resolved.address),
                        listed: resolved.listed,
                        source: resolved.source,
                        impersonates: resolved.impersonates,
                    },
                    price: { amount: Number(perToken.toPrecision(8)), in: quote.token.symbol },
                    priceUsd: quote.usd === null ? null : Number((perToken * quote.usd).toPrecision(8)),
                    usdSource: quote.usd === null ? "none" : `${quote.source} ${quote.token.symbol} price`,
                    ...(signed && signed.usd !== null
                        ? { referencePriceUsd: signed.usd, referenceSource: signed.source }
                        : {}),
                    route: describeRoute({ route, from: resolved, to: quote.token }),
                    includesPoolFee: true,
                    twap: twap.map((r) => ({
                        pool: short(r.pool),
                        windowSeconds: r.windowSeconds,
                        deviationPct: r.deviationPct === undefined ? null : Number(r.deviationPct.toFixed(3)),
                        unavailable: r.unavailable,
                    })),
                    warnings: [
                        ...warnings,
                        ...(resolved.listed ? [] : ["unverified token: name/symbol come from the contract itself"]),
                        ...(signed?.warning ? [signed.warning] : []),
                    ],
                    source: "on-chain only: Uniswap V3 QuoterV2 + pool TWAP + Chainlink (no external API)",
                });
            }
            return reply(
                {
                    error: `no Uniswap V3 pool prices ${label(resolved)} against ${native} or a priced policy token on ${venue.name}`,
                },
                true,
            );
        },
    );

    server.registerTool(
        "wallet_buy_quote",
        {
            description:
                "Quote buying ANY ERC-20 (or selling one) on the signed Uniswap V3 venue, with safety checks and no external API: best route over all fee tiers (direct or via WETH), price impact, spot-vs-TWAP manipulation check, and a local buy-then-sell-back simulation as this account (detects honeypots and buy/sell taxes). Unlisted tokens must be given by contract address; never guess an address from a name. Returns a quoteId valid for 60 seconds and a verdict. Read-only; nothing is sent.",
            inputSchema: {
                token: z
                    .string()
                    .min(1)
                    .max(42)
                    .describe("Token to buy: symbol from the trusted lists, or its 0x contract address."),
                spend: z
                    .string()
                    .regex(/^\d+(?:\.\d+)?$/)
                    .describe("Amount of `with` to spend, decimal string."),
                with: z
                    .string()
                    .min(1)
                    .max(42)
                    .default("ETH")
                    .describe("Token to pay with (default ETH): symbol or address."),
                slippagePct: z.number().min(0.01).max(50).default(1).describe("Max slippage in percent, default 1."),
            },
        },
        async (args) => {
            const state = ready();
            if ("error" in state) return reply({ error: state.error }, true);
            const { wallet, policy } = state;
            const venue = v3Venues(wallet.chainId)[0];
            if (!venue)
                return reply(
                    { error: `no uniswap_v3 venue for chain ${wallet.chainId} in the signed policy (agent.venues)` },
                    true,
                );
            try {
                const built = await buildTrade(wallet, policy.policy, venue, args);
                if ("error" in built) return reply(built, true);
                const quote: TradeQuote = {
                    ...built,
                    quoteId: hexlify(randomBytes(8)).slice(2),
                    expiresAt: Date.now() + QUOTE_TTL_MS,
                };
                quotes.set(quote.quoteId, quote);
                return reply(serialize(quote, agentPolicy(policy.policy).mode));
            } catch (error) {
                return reply({ error: `quote failed: ${errorText(error)}` }, true);
            }
        },
    );

    server.registerTool(
        "wallet_buy_execute",
        {
            description:
                "Execute a wallet_buy_quote. Re-quotes, re-prices (live feed) and re-runs every safety check first (refuses if the output fell below the minimum or a check now fails), then sends an exact-amount approval (when needed) plus the swap after ONE approval window. Never re-execute a failed buy without asking the user.",
            inputSchema: {
                quoteId: z.string().regex(/^[0-9a-f]{16}$/),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ quoteId, intent }) => {
            const state = ready();
            if ("error" in state) return reply({ error: state.error }, true);
            const { wallet, policy } = state;
            const quote = quotes.get(quoteId);
            if (!quote) return reply({ error: "unknown quoteId; get a new quote" }, true);
            if (quote.pollingId)
                return reply({ error: "this quote was already executed", pollingId: quote.pollingId }, true);
            if (Date.now() > quote.expiresAt) return reply({ error: "quote expired; get a new quote" }, true);
            if (quote.account !== wallet.address || quote.chainId !== wallet.chainId)
                return reply({ error: "account or network changed since the quote; get a new quote" }, true);
            if (
                !v3Venues(wallet.chainId).some(
                    (v) =>
                        v.router === quote.venue.router &&
                        v.quoter === quote.venue.quoter &&
                        v.router02 === quote.venue.router02,
                )
            ) {
                return reply({ error: "the router is no longer in the signed policy" }, true);
            }
            quote.pollingId = "pending";
            try {
                const provider = wallet.readProvider();
                // Fresh pool price on the quoted path and fresh USD value, then every check
                // again (a token owner can flip a switch, or a feed can move, within 60s).
                const fresh = await quotePath(provider, quote.venue.quoter, quote.route.path, quote.amountIn);
                if (!fresh || fresh.amountOut < quote.minOut) {
                    quote.pollingId = undefined;
                    return reply(
                        {
                            error: `price moved: output now ${fresh ? formatUnits(fresh.amountOut, quote.to.decimals) : "unavailable"} < minimum ${formatUnits(quote.minOut, quote.to.decimals)} ${quote.to.symbol}`,
                        },
                        true,
                    );
                }
                const route = { ...quote.route, amountOut: fresh.amountOut };
                const limits = tokenBuyLimits(policy.policy);
                const impactPct = await priceImpactPct(
                    provider,
                    quote.venue.quoter,
                    route.path,
                    quote.amountIn,
                    fresh.amountOut,
                );
                const twap = await twapCheck(provider, route.pools, limits.twapSeconds);
                const probe = await runProbe(
                    provider,
                    wallet.address,
                    quote.venue,
                    route,
                    quote.amountIn,
                    quote.from.native,
                );
                const value = await valueTrade(
                    provider,
                    policy.policy,
                    wallet.chainId,
                    quote.from,
                    quote.amountIn,
                    quote.to,
                    fresh.amountOut,
                );
                const assessment = assessTrade({
                    from: quote.from,
                    to: quote.to,
                    usdIn: value.usd,
                    impactPct,
                    twap,
                    probe,
                    limits,
                });
                if (value.warning && !assessment.warnings.includes(value.warning))
                    assessment.warnings.push(value.warning);
                // Quote-time warnings still apply, except price-feed ones: the fresh read above supersedes them.
                assessment.warnings.push(
                    ...quote.assessment.warnings.filter(
                        (w) => !w.startsWith("price_feed_unusable:") && !assessment.warnings.includes(w),
                    ),
                );

                const me = wallet.address;
                const router = quote.venue.router;
                // Chain time, not wall time: testnet clocks drift (the router compares block.timestamp).
                const chainNow = (await provider.getBlock("latest"))?.timestamp ?? Math.floor(Date.now() / 1000);
                const deadline = BigInt(chainNow + DEADLINE_S);
                const swapTo = quote.to.native ? router : me; // native out: the router unwraps WETH to us
                const exactParams = {
                    path: route.path,
                    recipient: swapTo,
                    amountIn: quote.amountIn,
                    amountOutMinimum: quote.minOut,
                };
                const unwrap = ROUTER_V3.encodeFunctionData("unwrapWETH9", [quote.minOut, me]);
                let swapData: string;
                if (quote.venue.router02) {
                    // SwapRouter02 has no deadline in ExactInputParams; it enforces one only
                    // through multicall(deadline, data), so every router02 swap goes through it.
                    // Native ETH in: the value goes to the payable multicall and the router wraps it.
                    const exact = ROUTER_02.encodeFunctionData("exactInput", [exactParams]);
                    swapData = ROUTER_02.encodeFunctionData("multicall", [
                        deadline,
                        quote.to.native ? [exact, unwrap] : [exact],
                    ]);
                } else {
                    const exact = ROUTER_V3.encodeFunctionData("exactInput", [{ ...exactParams, deadline }]);
                    swapData = quote.to.native ? ROUTER_V3.encodeFunctionData("multicall", [[exact, unwrap]]) : exact;
                }
                const calls: CallSpec[] = [];
                if (!quote.from.native) {
                    const allowance = (await new Contract(quote.from.address, ERC20, provider).allowance(
                        me,
                        router,
                    )) as bigint;
                    if (allowance < quote.amountIn)
                        calls.push({
                            to: quote.from.address,
                            value: 0n,
                            label: "exact approval",
                            data: ERC20_IFACE.encodeFunctionData("approve", [router, quote.amountIn]),
                        });
                }
                calls.push({
                    to: router,
                    value: quote.from.native ? quote.amountIn : 0n,
                    label: "swap",
                    data: swapData,
                    dependsOnPrevious: calls.length > 0,
                    gasLimit: 700_000n,
                });

                const outBefore = quote.to.native
                    ? await provider.getBalance(me)
                    : ((await new Contract(quote.to.address, ERC20, provider).balanceOf(me)) as bigint);
                const sim = probe.ok ? probe : undefined;
                const outflowItem: OutflowItem = {
                    // Unlisted symbols are attacker-chosen: never let them hit the price table.
                    symbol: quote.from.listed ? quote.from.symbol : `${quote.from.symbol.slice(0, 12)}*`,
                    amount: quote.amountIn,
                    decimals: quote.from.decimals,
                    asset: quote.from.native ? "native" : quote.from.address,
                    // Spent token unpriced (unlisted or no price): value it as the listed token
                    // received, priced from the live table at check time AND at send time.
                    ...(value.valuedByOutput
                        ? { valueAs: { symbol: quote.to.symbol, amount: fresh.amountOut, decimals: quote.to.decimals } }
                        : {}),
                };
                const result = await executeCalls({
                    kind: "swap",
                    title: `Buy ${quote.to.symbol} with ${formatUnits(quote.amountIn, quote.from.decimals)} ${quote.from.symbol}`.slice(
                        0,
                        80,
                    ),
                    intent,
                    summary: `Buy at least ${formatUnits(quote.minOut, quote.to.decimals)} ${label(quote.to)} for ${formatUnits(quote.amountIn, quote.from.decimals)} ${label(quote.from)} on ${quote.venue.name}`,
                    calls,
                    outflows: [outflowItem],
                    // The approval window can remain open while the pool moves.
                    // Re-quote immediately before send and use that output for
                    // both the minimum-output refusal and the outflow ledger.
                    sendTimeRefresh: async () => {
                        await refreshTradeOutflowAtSendTime(
                            wallet.readProvider(),
                            quote.venue.quoter,
                            quote.route.path,
                            quote.amountIn,
                            quote.minOut,
                            quote.to,
                            outflowItem,
                        );
                    },
                    // The unlisted cap again at send time, with the prices read then.
                    sendTimeFindings: (prices) =>
                        unlistedFindings(quote.from, quote.to, usdValue(outflowItem, prices), limits),
                    counterparties: [router],
                    extraAllowed: quote.from.native ? [] : [quote.from.address],
                    policyFindings: assessment.policyFindings,
                    alwaysDeny: assessment.alwaysDeny,
                    warnings: assessment.warnings.slice(0, 8),
                    extraLines: [
                        `Token: ${label(quote.to)} ${quote.to.address} — ${quote.to.listed ? `listed (${quote.to.source})` : "NOT in any trusted list; metadata read from the contract"}`,
                        `Route: ${describeRoute({ ...quote, route })}`,
                        `Expected ${formatUnits(fresh.amountOut, quote.to.decimals)} ${quote.to.symbol}, minimum ${formatUnits(quote.minOut, quote.to.decimals)} (slippage ${quote.slippagePct}%), price impact ${pct(impactPct)}`,
                        `TWAP check: ${twap.map((r) => (r.deviationPct !== undefined ? `${r.deviationPct.toFixed(2)}% from ${r.windowSeconds}s TWAP` : r.unavailable)).join("; ")}`,
                        sim
                            ? `Simulated as you: buy ${sim.buyOk ? "ok" : "FAILED"}, sell-back ${sim.sellOk ? "ok" : "FAILED"}, buy tax ${pct(sim.buyTaxPct)}, sell tax ${pct(sim.sellTaxPct)}`
                            : `Simulation unavailable: ${(probe as { unavailable: string }).unavailable}`,
                        value.usd !== undefined
                            ? `Value: $${value.usd.toFixed(2)} (${value.source})`
                            : "Value: unpriced",
                    ],
                    result: { quoteId },
                });
                quote.pollingId = result.request.pollingId;
                if (!result.ok) return reply(result.request, true);
                const outAfter = quote.to.native
                    ? await provider.getBalance(me)
                    : ((await new Contract(quote.to.address, ERC20, provider).balanceOf(me)) as bigint);
                const received = outAfter - outBefore;
                return reply(
                    requests.update(result.request.pollingId, {
                        result: {
                            quoteId,
                            received: formatUnits(received > 0n ? received : 0n, quote.to.decimals),
                            symbol: quote.to.symbol,
                            token: quote.to.address,
                            netOfGas: quote.to.native,
                        },
                    }),
                );
            } catch (error) {
                if (quote.pollingId === "pending") quote.pollingId = undefined;
                return reply({ error: `buy failed before sending: ${errorText(error)}` }, true);
            }
        },
    );
}
