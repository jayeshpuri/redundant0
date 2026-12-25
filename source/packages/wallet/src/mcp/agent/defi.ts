/**
 * Swaps and yield (MetaMask `mm swap quote|execute|status`, `mm earn ...`).
 *
 * How a local swap works: the signed policy lists a Uniswap-V2-compatible
 * router (`agent.venues`, kind uniswap_v2). On `make demo` (Sepolia) that is
 * Uniswap's official V2 Router02; any router with the Router02 interface works.
 *   quote:   router.getAmountsOut(amountIn, path) on-chain -> amountOut,
 *            minOut = amountOut * (1 - slippage), price impact vs a tiny probe.
 *   execute: re-quote (refuse if below minOut), then exact-amount approve +
 *            swapExact* through the shared pipeline: decode, threat check,
 *            guard/beast policy (outflow counts the input), simulation, ONE
 *            approval window, send, receipts. No external API anywhere.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Contract, Interface, ZeroAddress, formatUnits, getAddress, parseUnits, randomBytes, hexlify } from "ethers";
import { z } from "zod";

import { maybeMask, refreshPolicy, runtime } from "../state.ts";
import { errorText, executeCalls, findToken, ready, reply, requests, type CallSpec } from "./context.ts";
import { agentPolicy } from "./policy-agent.ts";

const ROUTER = new Interface([
    "function WETH() view returns (address)",
    "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
    "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
    "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
    "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
]);
const ERC20 = new Interface([
    "function approve(address spender, uint256 amount) returns (bool)",
    "function allowance(address owner, address spender) view returns (uint256)",
    "function balanceOf(address owner) view returns (uint256)",
]);
const VAULT = new Interface([
    "function asset() view returns (address)",
    "function name() view returns (string)",
    "function decimals() view returns (uint8)",
    "function totalAssets() view returns (uint256)",
    "function balanceOf(address) view returns (uint256)",
    "function convertToAssets(uint256 shares) view returns (uint256)",
    "function maxWithdraw(address owner) view returns (uint256)",
    "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
    "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
    "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
]);

const QUOTE_TTL_MS = 60_000;
const DEADLINE_S = 20 * 60;

interface SwapSide {
    symbol: string;
    address: string; // token address; WETH for native ETH
    decimals: number;
    native: boolean;
}

interface Quote {
    quoteId: string;
    chainId: number;
    account: string;
    router: string;
    routerName: string;
    path: string[];
    from: SwapSide;
    to: SwapSide;
    amountIn: bigint;
    amountOut: bigint;
    minOut: bigint;
    slippagePct: number;
    priceImpactPct: number;
    expiresAt: number;
    pollingId?: string;
}

const quotes = new Map<string, Quote>();

function venues(kind: "uniswap_v2" | "erc4626", chainId: number) {
    return (agentPolicy(runtime.policy?.policy).venues ?? []).filter(
        (venue) => venue.kind === kind && venue.chainId === chainId,
    );
}

async function side(symbol: string, chainId: number, weth: string): Promise<SwapSide | { error: string }> {
    const native = runtime.wallet!.activeNetwork.nativeSymbol;
    if (symbol.toUpperCase() === native.toUpperCase() || symbol.toUpperCase() === "ETH") {
        return { symbol: native, address: getAddress(weth), decimals: 18, native: true };
    }
    const token = findToken(chainId, symbol);
    if (!token) return { error: `unknown token "${symbol}" on chain ${chainId}; use wallet_token_catalog` };
    return { symbol: token.symbol, address: token.address, decimals: token.decimals, native: false };
}

async function amountsOut(router: Contract, amountIn: bigint, path: string[]): Promise<bigint[]> {
    return (await router.getAmountsOut(amountIn, path)) as bigint[];
}

function serializeQuote(quote: Quote) {
    return {
        quoteId: quote.quoteId,
        chainId: quote.chainId,
        router: `${quote.routerName} ${maybeMask(quote.router)}`,
        path: quote.path.map((p) => maybeMask(p)),
        from: quote.from.symbol,
        to: quote.to.symbol,
        amountIn: formatUnits(quote.amountIn, quote.from.decimals),
        expectedOut: formatUnits(quote.amountOut, quote.to.decimals),
        minOut: formatUnits(quote.minOut, quote.to.decimals),
        rate: `1 ${quote.from.symbol} = ${(Number(formatUnits(quote.amountOut, quote.to.decimals)) / Number(formatUnits(quote.amountIn, quote.from.decimals))).toPrecision(6)} ${quote.to.symbol}`,
        slippagePct: quote.slippagePct,
        priceImpactPct: Number(quote.priceImpactPct.toFixed(3)),
        feePct: 0.3 * (quote.path.length - 1),
        expiresInSeconds: Math.max(0, Math.round((quote.expiresAt - Date.now()) / 1000)),
        pollingId: quote.pollingId,
        source: "on-chain router (no external API)",
    };
}

export function registerDefiTools(server: McpServer): void {
    server.registerTool(
        "wallet_swap_quote",
        {
            description:
                "Quote a token swap on the router signed into the policy (MetaMask `mm swap quote`). Reads the pool on-chain: expected output, minimum output after slippage, price impact, 0.3% pool fee. Returns a quoteId valid for 60 seconds. Read-only; nothing is sent.",
            inputSchema: {
                from: z.string().min(1).max(42).describe("Token to sell: symbol (e.g. 'USDC', 'ETH') or address."),
                to: z.string().min(1).max(42).describe("Token to buy."),
                amount: z
                    .string()
                    .regex(/^\d+(?:\.\d+)?$/)
                    .describe("Amount of `from` to sell, decimal string."),
                slippagePct: z
                    .number()
                    .min(0)
                    .max(50)
                    .default(0.5)
                    .describe("Max slippage in percent (0-50), default 0.5."),
            },
        },
        async ({ from, to, amount, slippagePct }) => {
            const state = ready();
            if ("error" in state) return reply({ error: state.error }, true);
            const { wallet } = state;
            const chainId = wallet.chainId;
            const venue = venues("uniswap_v2", chainId)[0];
            if (!venue)
                return reply(
                    { error: `no swap router for chain ${chainId} in the signed policy (agent.venues)` },
                    true,
                );
            const provider = wallet.readProvider();
            const router = new Contract(venue.address, ROUTER, provider);
            try {
                const weth = (await router.WETH()) as string;
                const fromSide = await side(from, chainId, weth);
                const toSide = await side(to, chainId, weth);
                if ("error" in fromSide) return reply(fromSide, true);
                if ("error" in toSide) return reply(toSide, true);
                if (fromSide.address === toSide.address)
                    return reply(
                        { error: "from and to are the same asset (ETH and WETH wrap 1:1; use the WETH contract)" },
                        true,
                    );
                let amountIn: bigint;
                try {
                    amountIn = parseUnits(amount, fromSide.decimals);
                } catch {
                    return reply({ error: `amount has more than ${fromSide.decimals} decimals` }, true);
                }
                if (amountIn <= 0n) return reply({ error: "amount must be greater than zero" }, true);
                let path = [fromSide.address, toSide.address];
                let amounts: bigint[];
                try {
                    amounts = await amountsOut(router, amountIn, path);
                } catch {
                    path = [fromSide.address, getAddress(weth), toSide.address];
                    amounts = await amountsOut(router, amountIn, path);
                }
                const amountOut = amounts[amounts.length - 1]!;
                const probeIn = amountIn / 1000n > 0n ? amountIn / 1000n : 1n;
                const probe = await amountsOut(router, probeIn, path).catch(() => undefined);
                const spot = probe ? Number(probe[probe.length - 1]) / Number(probeIn) : undefined;
                const actual = Number(amountOut) / Number(amountIn);
                const priceImpactPct = spot ? Math.max(0, (1 - actual / spot) * 100) : 0;
                const minOut = (amountOut * BigInt(Math.round((100 - slippagePct) * 100))) / 10_000n;
                const quote: Quote = {
                    quoteId: hexlify(randomBytes(8)).slice(2),
                    chainId,
                    account: wallet.address,
                    router: getAddress(venue.address),
                    routerName: venue.name,
                    path,
                    from: fromSide,
                    to: toSide,
                    amountIn,
                    amountOut,
                    minOut,
                    slippagePct,
                    priceImpactPct,
                    expiresAt: Date.now() + QUOTE_TTL_MS,
                };
                quotes.set(quote.quoteId, quote);
                const warnings = priceImpactPct > 3 ? [`high price impact ${priceImpactPct.toFixed(2)}%`] : [];
                return reply({ ...serializeQuote(quote), warnings });
            } catch (error) {
                return reply({ error: `router quote failed: ${errorText(error)}` }, true);
            }
        },
    );

    server.registerTool(
        "wallet_swap_execute",
        {
            description:
                "Execute a quoted swap (MetaMask `mm swap execute`). Re-quotes first and refuses if the output fell below the quote's minimum. Sends an exact-amount approval (when needed) plus the swap after ONE approval window. Never re-execute a failed swap without asking the user.",
            inputSchema: {
                quoteId: z.string().regex(/^[0-9a-f]{16}$/),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ quoteId, intent }) => {
            const state = ready();
            if ("error" in state) return reply({ error: state.error }, true);
            const { wallet } = state;
            const quote = quotes.get(quoteId);
            if (!quote) return reply({ error: "unknown quoteId; get a new quote" }, true);
            if (quote.pollingId)
                return reply({ error: "this quote was already executed", pollingId: quote.pollingId }, true);
            if (Date.now() > quote.expiresAt) return reply({ error: "quote expired; get a new quote" }, true);
            if (quote.account !== wallet.address || quote.chainId !== wallet.chainId) {
                return reply({ error: "account or network changed since the quote; get a new quote" }, true);
            }
            // The router must still be the one the human signed.
            if (!venues("uniswap_v2", wallet.chainId).some((venue) => getAddress(venue.address) === quote.router)) {
                return reply({ error: "router is no longer in the signed policy" }, true);
            }
            const provider = wallet.readProvider();
            const router = new Contract(quote.router, ROUTER, provider);
            const fresh = (await amountsOut(router, quote.amountIn, quote.path))[quote.path.length - 1]!;
            if (fresh < quote.minOut) {
                return reply(
                    {
                        error: `price moved: output now ${formatUnits(fresh, quote.to.decimals)} < minimum ${formatUnits(quote.minOut, quote.to.decimals)} ${quote.to.symbol}`,
                    },
                    true,
                );
            }
            const deadline = BigInt(Math.floor(Date.now() / 1000) + DEADLINE_S);
            const me = wallet.address;
            const calls: CallSpec[] = [];
            if (quote.from.native) {
                calls.push({
                    to: quote.router,
                    value: quote.amountIn,
                    label: "swap",
                    data: ROUTER.encodeFunctionData("swapExactETHForTokens", [quote.minOut, quote.path, me, deadline]),
                });
            } else {
                const allowance = (await new Contract(quote.from.address, ERC20, provider).allowance(
                    me,
                    quote.router,
                )) as bigint;
                if (allowance < quote.amountIn) {
                    calls.push({
                        to: quote.from.address,
                        value: 0n,
                        label: "exact approval",
                        data: ERC20.encodeFunctionData("approve", [quote.router, quote.amountIn]),
                    });
                }
                const fn = quote.to.native ? "swapExactTokensForETH" : "swapExactTokensForTokens";
                calls.push({
                    to: quote.router,
                    value: 0n,
                    label: "swap",
                    dependsOnPrevious: calls.length > 0,
                    gasLimit: 400_000n,
                    data: ROUTER.encodeFunctionData(fn, [quote.amountIn, quote.minOut, quote.path, me, deadline]),
                });
            }
            const outBefore = await balanceOf(provider, quote.to, me);
            quote.pollingId = "pending";
            const result = await executeCalls({
                kind: "swap",
                title: `Swap ${formatUnits(quote.amountIn, quote.from.decimals)} ${quote.from.symbol} -> ${quote.to.symbol}`,
                intent,
                summary: `Swap ${formatUnits(quote.amountIn, quote.from.decimals)} ${quote.from.symbol} for at least ${formatUnits(quote.minOut, quote.to.decimals)} ${quote.to.symbol} on ${quote.routerName}`,
                calls,
                outflows: [
                    {
                        symbol: quote.from.symbol,
                        amount: quote.amountIn,
                        decimals: quote.from.decimals,
                        asset: quote.from.native ? "native" : quote.from.address,
                    },
                ],
                counterparties: [quote.router],
                extraLines: [
                    `Expected ${formatUnits(fresh, quote.to.decimals)} ${quote.to.symbol}, minimum ${formatUnits(quote.minOut, quote.to.decimals)} (slippage ${quote.slippagePct}%)`,
                    `Price impact ${quote.priceImpactPct.toFixed(2)}%, pool fee 0.3% per hop`,
                ],
                result: { quoteId },
            });
            quote.pollingId = result.request.pollingId;
            if (!result.ok) return reply(result.request, true);
            // Gas is paid in ETH, so for ETH output the delta is net of gas; report the router's amount too.
            const outAfter = await balanceOf(provider, quote.to, me);
            const received = outAfter - outBefore;
            const updated = requests.update(result.request.pollingId, {
                result: {
                    quoteId,
                    received: formatUnits(received > 0n ? received : 0n, quote.to.decimals),
                    symbol: quote.to.symbol,
                    netOfGas: quote.to.native,
                },
            });
            return reply(updated);
        },
    );

    server.registerTool(
        "wallet_swap_status",
        {
            description:
                "Status of a swap by quoteId or pollingId (MetaMask `mm swap status`): quote details, request state, tx hashes and the amount received. Read-only.",
            inputSchema: { id: z.string().regex(/^[0-9a-f]{16}$|^[0-9a-f]{24}$/) },
        },
        async ({ id }) => {
            const quote = quotes.get(id) ?? [...quotes.values()].find((q) => q.pollingId === id);
            const request = requests.get(quote?.pollingId ?? id);
            if (!quote && !request) return reply({ error: "unknown quote or request" }, true);
            return reply({ quote: quote ? serializeQuote(quote) : undefined, request });
        },
    );

    // ---------- earn (ERC-4626) ----------
    server.registerTool(
        "wallet_earn_markets",
        {
            description:
                "Yield vaults signed into the policy (MetaMask `mm earn markets`): asset, total deposits and share price, read on-chain. Read-only.",
            inputSchema: {},
        },
        async () => {
            const wallet = runtime.wallet;
            if (!wallet?.connected) return reply({ error: runtime.startupError ?? wallet?.error }, true);
            refreshPolicy();
            const out = [];
            for (const venue of venues("erc4626", wallet.chainId)) {
                try {
                    const info = await vaultInfo(venue.address);
                    out.push({
                        name: venue.name,
                        address: maybeMask(venue.address),
                        asset: info.asset.symbol,
                        totalAssets: formatUnits(info.totalAssets, info.asset.decimals),
                        sharePrice: info.sharePrice,
                    });
                } catch (error) {
                    out.push({ name: venue.name, address: maybeMask(venue.address), error: errorText(error) });
                }
            }
            return reply({ chainId: wallet.chainId, markets: out });
        },
    );

    server.registerTool(
        "wallet_earn_positions",
        {
            description:
                "Your vault positions (MetaMask `mm earn positions`): shares and their current asset value. Read-only.",
            inputSchema: {},
        },
        async () => {
            const wallet = runtime.wallet;
            if (!wallet?.connected) return reply({ error: runtime.startupError ?? wallet?.error }, true);
            refreshPolicy();
            const provider = wallet.readProvider();
            const out = [];
            for (const venue of venues("erc4626", wallet.chainId)) {
                try {
                    const info = await vaultInfo(venue.address);
                    const vault = new Contract(venue.address, VAULT, provider);
                    const shares = (await vault.balanceOf(wallet.address)) as bigint;
                    const assets = (await vault.maxWithdraw(wallet.address)) as bigint;
                    out.push({
                        name: venue.name,
                        shares: formatUnits(shares, info.decimals),
                        value: formatUnits(assets, info.asset.decimals),
                        asset: info.asset.symbol,
                    });
                } catch (error) {
                    out.push({ name: venue.name, error: errorText(error) });
                }
            }
            return reply({ positions: out });
        },
    );

    server.registerTool(
        "wallet_earn_supply",
        {
            description:
                "Deposit into a signed-policy vault (MetaMask `mm earn supply`): exact approval + deposit after ONE approval window. Counts toward the outflow limit.",
            inputSchema: {
                vault: z.string().min(1).max(42).describe("Vault name or address from wallet_earn_markets."),
                amount: z.string().regex(/^\d+(?:\.\d+)?$/),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ vault, amount, intent }) => {
            const resolved = resolveVault(vault);
            if ("error" in resolved) return reply(resolved, true);
            const wallet = runtime.wallet!;
            const info = await vaultInfo(resolved.address);
            let assets: bigint;
            try {
                assets = parseUnits(amount, info.asset.decimals);
            } catch {
                return reply({ error: `amount has more than ${info.asset.decimals} decimals` }, true);
            }
            if (assets <= 0n) return reply({ error: "amount must be greater than zero" }, true);
            const allowance = (await new Contract(info.asset.address, ERC20, wallet.readProvider()).allowance(
                wallet.address,
                resolved.address,
            )) as bigint;
            const calls: CallSpec[] = [];
            if (allowance < assets)
                calls.push({
                    to: info.asset.address,
                    value: 0n,
                    label: "exact approval",
                    data: ERC20.encodeFunctionData("approve", [resolved.address, assets]),
                });
            calls.push({
                to: resolved.address,
                value: 0n,
                label: "deposit",
                dependsOnPrevious: calls.length > 0,
                gasLimit: 250_000n,
                data: VAULT.encodeFunctionData("deposit", [assets, wallet.address]),
            });
            const result = await executeCalls({
                kind: "earn",
                title: `Deposit ${amount} ${info.asset.symbol} into ${resolved.name}`,
                intent,
                summary: `Supply ${amount} ${info.asset.symbol} to vault ${resolved.name}`,
                calls,
                outflows: [
                    {
                        symbol: info.asset.symbol,
                        amount: assets,
                        decimals: info.asset.decimals,
                        asset: info.asset.address,
                    },
                ],
                counterparties: [resolved.address],
                extraLines: [`Share price ${info.sharePrice} ${info.asset.symbol}`],
            });
            return reply(result.request, !result.ok);
        },
    );

    server.registerTool(
        "wallet_earn_withdraw",
        {
            description:
                "Withdraw from a signed-policy vault back to your account (MetaMask `mm earn withdraw`). amount 'all' redeems every share. Opens an approval window.",
            inputSchema: {
                vault: z.string().min(1).max(42),
                amount: z.string().regex(/^(?:all|\d+(?:\.\d+)?)$/),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ vault, amount, intent }) => {
            const resolved = resolveVault(vault);
            if ("error" in resolved) return reply(resolved, true);
            const wallet = runtime.wallet!;
            const info = await vaultInfo(resolved.address);
            const contract = new Contract(resolved.address, VAULT, wallet.readProvider());
            let data: string;
            let label: string;
            if (amount === "all") {
                const shares = (await contract.balanceOf(wallet.address)) as bigint;
                if (shares === 0n) return reply({ error: "no shares in this vault" }, true);
                data = VAULT.encodeFunctionData("redeem", [shares, wallet.address, wallet.address]);
                label = `redeem all (${formatUnits(shares, info.decimals)} shares)`;
            } else {
                const assets = parseUnits(amount, info.asset.decimals);
                data = VAULT.encodeFunctionData("withdraw", [assets, wallet.address, wallet.address]);
                label = `withdraw ${amount} ${info.asset.symbol}`;
            }
            const result = await executeCalls({
                kind: "earn",
                title: `Withdraw from ${resolved.name}`,
                intent,
                summary: `${label} from vault ${resolved.name} to your account`,
                calls: [{ to: resolved.address, value: 0n, data, label }],
                outflows: [],
                counterparties: [resolved.address],
            });
            return reply(result.request, !result.ok);
        },
    );
}

async function balanceOf(
    provider: ReturnType<NonNullable<typeof runtime.wallet>["readProvider"]>,
    sideInfo: SwapSide,
    owner: string,
): Promise<bigint> {
    if (sideInfo.native) return provider.getBalance(owner);
    return (await new Contract(sideInfo.address, ERC20, provider).balanceOf(owner)) as bigint;
}

function resolveVault(nameOrAddress: string): { name: string; address: string } | { error: string } {
    const state = ready();
    if ("error" in state) return { error: state.error };
    const list = venues("erc4626", state.wallet.chainId);
    const venue = list.find(
        (v) =>
            v.name.toLowerCase() === nameOrAddress.toLowerCase() ||
            v.address.toLowerCase() === nameOrAddress.toLowerCase(),
    );
    if (!venue) return { error: `vault "${nameOrAddress}" is not in the signed policy; see wallet_earn_markets` };
    return { name: venue.name, address: getAddress(venue.address) };
}

async function vaultInfo(address: string) {
    const wallet = runtime.wallet!;
    const provider = wallet.readProvider();
    const vault = new Contract(address, VAULT, provider);
    const assetAddress = getAddress((await vault.asset()) as string);
    const known = findToken(wallet.chainId, assetAddress);
    const assetDecimals =
        known?.decimals ??
        Number(await new Contract(assetAddress, ["function decimals() view returns (uint8)"], provider).decimals());
    const decimals = Number(await vault.decimals());
    const totalAssets = (await vault.totalAssets()) as bigint;
    const oneShare = 10n ** BigInt(decimals);
    const sharePrice = formatUnits((await vault.convertToAssets(oneShare)) as bigint, assetDecimals);
    return {
        asset: {
            address: assetAddress,
            symbol: known?.symbol ?? (assetAddress === ZeroAddress ? "?" : maybeMask(assetAddress)!),
            decimals: assetDecimals,
        },
        decimals,
        totalAssets,
        sharePrice,
    };
}
