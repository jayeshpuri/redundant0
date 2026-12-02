/**
 * Shared setup for the buy-any-token end-to-end tests: a fresh Anvil with the
 * canonical Uniswap V3 bytecode (factory, SwapRouter or SwapRouter02,
 * QuoterV2), devnet tokens (normal, honeypot, 10% buy tax), a USDC/WETH pool,
 * a mock Chainlink ETH/USD feed at $2,000, and a wallet MCP server whose signed
 * policy points its uniswap_v3 venue at the chosen router.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Contract, JsonRpcProvider, Wallet, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { loadConfig } from "../../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../../src/mcp/policy.ts";
// @ts-expect-error -- plain .mjs devnet script without type declarations
import { deployV3Market } from "./v3-market.mjs";
import {
    ANVIL_ADDR_0,
    ANVIL_KEY_0,
    connect,
    startAnvil,
    startFakeBridge,
    stopAnvil,
    type FakeBridge,
} from "./local-anvil.ts";

const CONTRACTS = new URL("../../../contracts", import.meta.url).pathname;
export const MARKET_KEY = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba"; // anvil #5
export const WHALE_KEY = "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e"; // anvil #6
export const ERC20 = [
    "function balanceOf(address) view returns (uint256)",
    "function mint(address,uint256)",
    "function approve(address,uint256) returns (bool)",
];

export interface Market {
    weth: string;
    factory: string;
    router: string;
    router02?: string;
    quoter: string;
    feed: string;
    usdcPool: string;
    tokens: Record<"MEME" | "TRAP" | "TAX", { address: string; pool: string }>;
}

export interface TradeEnv {
    anvil: Awaited<ReturnType<typeof startAnvil>>;
    bridge: FakeBridge;
    client: Client;
    provider: JsonRpcProvider;
    market: Market;
    usdc: string;
    /** The router the signed venue points at (SwapRouter for "v1", SwapRouter02 for "02"). */
    venueRouter: string;
    walletDir: string;
    balanceOf(token: string, who?: string): Promise<bigint>;
    /** Sets the mock Chainlink ETH/USD answer (whole dollars). */
    setEthUsd(usd: bigint): Promise<void>;
    close(): Promise<void>;
}

function forgeCreate(rpcUrl: string, contract: string, ...args: string[]): string {
    const output = execFileSync(
        "forge",
        [
            "create",
            contract,
            "--root",
            CONTRACTS,
            "--broadcast",
            "--rpc-url",
            rpcUrl,
            "--private-key",
            ANVIL_KEY_0,
            ...(args.length ? ["--constructor-args", ...args] : []),
        ],
        { cwd: CONTRACTS, encoding: "utf8", timeout: 300_000 },
    );
    const match = /Deployed to:\s*(0x[0-9a-fA-F]{40})/.exec(output.replace(/\x1b\[[0-9;]*m/g, ""));
    if (!match) throw new Error(`forge create ${contract} failed:\n${output}`);
    return match[1]!;
}

export async function startTradeEnv(options: { routerVersion: "v1" | "02" }): Promise<TradeEnv> {
    const temp = mkdtempSync(join(tmpdir(), "agent-trade-"));
    const anvil = await startAnvil(31337, ["--hardfork", "prague"]);
    const provider = new JsonRpcProvider(anvil.url, 31337, { cacheTimeout: -1, pollingInterval: 100 });
    let bridge: FakeBridge | undefined;
    let client: Client | undefined;
    const close = async () => {
        await client?.close().catch(() => undefined);
        await bridge?.close();
        provider.destroy();
        await stopAnvil(anvil.child);
        rmSync(temp, { recursive: true, force: true });
    };
    try {
        const weth = forgeCreate(anvil.url, "src/WETH9.sol:WETH9");
        const usdc = forgeCreate(anvil.url, "src/MockUSDC.sol:MockUSDC", "1000000");
        const maker = new Wallet(MARKET_KEY, provider);
        const usdcAsDeployer = new Contract(usdc, ERC20, new Wallet(ANVIL_KEY_0, provider));
        await (await usdcAsDeployer.mint(maker.address, 250_000n * 10n ** 6n)).wait();
        await (await usdcAsDeployer.mint(ANVIL_ADDR_0, 1_000n * 10n ** 6n)).wait();
        const market = (await deployV3Market({
            rpcUrl: anvil.url,
            deployerKey: MARKET_KEY,
            weth,
            usdc,
            feed: true,
            router02: options.routerVersion === "02",
            warpSeconds: 1900,
        })) as Market;
        const venueRouter = options.routerVersion === "02" ? market.router02! : market.router;

        bridge = await startFakeBridge(temp);
        const walletDir = join(temp, "wallet");
        mkdirSync(walletDir, { recursive: true, mode: 0o700 });
        const env = {
            ...process.env,
            WALLET_DIR: walletDir,
            WALLET_KEY_FILE: join(walletDir, "key"),
            WALLET_NETWORKS_FILE: join(walletDir, "networks.json"),
            WALLET_POLICY_FILE: join(walletDir, "policy.json"),
            WALLET_POLICY_KEY_FILE: join(walletDir, "policy.key"),
            WALLET_LEDGER_FILE: join(walletDir, "ledger.jsonl"),
            WALLET_AUDIT_FILE: join(walletDir, "audit.jsonl"),
            WALLET_OUTFLOW_FILE: join(walletDir, "outflow.jsonl"),
            CONTACTBOOK_FILE: join(temp, "contacts.json"),
            WALLET_APPROVAL_BRIDGE: bridge.file,
            WALLET_APPROVAL_TIMEOUT_MS: "20000",
            WALLET_SIGNER_ENABLED: "0",
            EVM_RPC_URL: anvil.url,
            EVM_CHAIN_ID: "31337",
        };
        const config = loadConfig(env as NodeJS.ProcessEnv);
        writeFileSync(config.keyFile, `${ANVIL_KEY_0}\n`, { mode: 0o600 });
        writeFileSync(
            config.networksFile,
            JSON.stringify({
                networks: [{ name: "Local Anvil", chainId: 31337, rpcUrl: anvil.url, nativeSymbol: "ETH" }],
            }),
        );
        writeFileSync(env.CONTACTBOOK_FILE, "[]");
        const base = initPolicy(config, { force: true }).policy;
        savePolicy(config, {
            ...base,
            perTxCapWei: parseEther("1").toString(),
            tokens: [
                {
                    chainId: 31337,
                    address: usdc,
                    symbol: "USDC",
                    decimals: 6,
                    maxPerTx: "1000000000",
                    maxDaily: "10000000000",
                },
                {
                    chainId: 31337,
                    address: weth,
                    symbol: "WETH",
                    decimals: 18,
                    maxPerTx: parseEther("1").toString(),
                    maxDaily: parseEther("5").toString(),
                },
            ],
            agent: {
                mode: "guard",
                allowlists: { addresses: [], tokenRecipients: [] },
                outflow: { windowHours: 24, limitUsd: "1000" },
                // Signed fallback prices deliberately differ from the feed ($2,000) so the source is visible.
                prices: { ETH: "1500", WETH: "1500", USDC: "1" },
                venues: [
                    {
                        chainId: 31337,
                        kind: "uniswap_v3",
                        name: "Uniswap V3 (local)",
                        address: venueRouter,
                        quoter: market.quoter,
                        routerVersion: options.routerVersion,
                    },
                ],
                priceFeeds: [{ chainId: 31337, symbol: "ETH", address: market.feed, maxAgeSeconds: 3600 }],
                tokenBuy: {
                    unlistedMaxUsd: "50",
                    maxTaxPct: 5,
                    maxPriceImpactPct: 10,
                    twapSeconds: 1800,
                    maxTwapDeviationPct: 5,
                },
            },
        });
        client = await connect(env);
        const feedAdmin = new Contract(market.feed, ["function setAnswer(int256)"], new Wallet(MARKET_KEY, provider));
        return {
            anvil,
            bridge,
            client,
            provider,
            market,
            usdc,
            venueRouter,
            walletDir,
            balanceOf: async (token, who = ANVIL_ADDR_0) =>
                (await new Contract(token, ERC20, provider).balanceOf(who)) as bigint,
            setEthUsd: async (usd) => {
                await (await feedAdmin.setAnswer(usd * 10n ** 8n)).wait();
            },
            close,
        };
    } catch (error) {
        await close();
        throw error;
    }
}
