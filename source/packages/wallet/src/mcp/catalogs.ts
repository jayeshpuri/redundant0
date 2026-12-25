import type { NetworkConfig } from "./networks.ts";
import { DEFAULT_SEPOLIA_RPC_URL } from "../chains.ts";

export interface CatalogToken {
    chainId: number;
    address: string;
    symbol: string;
    decimals: number;
}

/**
 * Common networks. Public RPC URLs are convenient defaults, not a promise of
 * uptime; replace them with your own provider for anything beyond a demo.
 */
export const COMMON_NETWORKS: NetworkConfig[] = [
    {
        name: "Sepolia",
        chainId: 11155111,
        rpcUrl: DEFAULT_SEPOLIA_RPC_URL,
        nativeSymbol: "ETH",
        explorer: "https://sepolia.etherscan.io",
    },
    {
        name: "Ethereum",
        chainId: 1,
        rpcUrl: "https://ethereum-rpc.publicnode.com",
        nativeSymbol: "ETH",
        explorer: "https://etherscan.io",
    },
    {
        name: "Base",
        chainId: 8453,
        rpcUrl: "https://base-rpc.publicnode.com",
        nativeSymbol: "ETH",
        explorer: "https://basescan.org",
    },
    {
        name: "Arbitrum One",
        chainId: 42161,
        rpcUrl: "https://arbitrum-one-rpc.publicnode.com",
        nativeSymbol: "ETH",
        explorer: "https://arbiscan.io",
    },
    {
        name: "Optimism",
        chainId: 10,
        rpcUrl: "https://optimism-rpc.publicnode.com",
        nativeSymbol: "ETH",
        explorer: "https://optimistic.etherscan.io",
    },
    {
        name: "Polygon",
        chainId: 137,
        rpcUrl: "https://polygon-bor-rpc.publicnode.com",
        nativeSymbol: "POL",
        explorer: "https://polygonscan.com",
    },
    {
        name: "BNB Smart Chain",
        chainId: 56,
        rpcUrl: "https://bsc-rpc.publicnode.com",
        nativeSymbol: "BNB",
        explorer: "https://bscscan.com",
    },
];

/**
 * Common tokens. Addresses are the canonical bridged/native contracts for
 * each chain; verify them against the chain's explorer before raising caps.
 *
 * Arbitrum One and Polygon use the USDT0 contract; the catalog keeps the
 * friendly label "USDT" so users can ask for USDT on either chain.
 */
export const COMMON_TOKENS: CatalogToken[] = [
    // Ethereum mainnet
    { chainId: 1, address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH", decimals: 18 },
    { chainId: 1, address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", decimals: 6 },
    { chainId: 1, address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT", decimals: 6 },
    { chainId: 1, address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", symbol: "DAI", decimals: 18 },
    { chainId: 1, address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", symbol: "WBTC", decimals: 8 },
    { chainId: 1, address: "0x514910771AF9Ca656af840dff83E8264EcF986CA", symbol: "LINK", decimals: 18 },

    // Sepolia
    { chainId: 11155111, address: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14", symbol: "WETH", decimals: 18 },
    { chainId: 11155111, address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", symbol: "USDC", decimals: 6 },
    { chainId: 11155111, address: "0x779877A7B0D9E8603169DdbD7836e478b4624789", symbol: "LINK", decimals: 18 },

    // Base
    { chainId: 8453, address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
    { chainId: 8453, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", decimals: 6 },
    { chainId: 8453, address: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb", symbol: "DAI", decimals: 18 },

    // Arbitrum One
    { chainId: 42161, address: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", symbol: "WETH", decimals: 18 },
    { chainId: 42161, address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", symbol: "USDC", decimals: 6 },
    { chainId: 42161, address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", symbol: "USDT", decimals: 6 },

    // Optimism
    { chainId: 10, address: "0x4200000000000000000000000000000000000006", symbol: "WETH", decimals: 18 },
    { chainId: 10, address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", symbol: "USDC", decimals: 6 },
    { chainId: 10, address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", symbol: "USDT", decimals: 6 },

    // Polygon
    { chainId: 137, address: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", symbol: "WETH", decimals: 18 },
    { chainId: 137, address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", symbol: "USDC", decimals: 6 },
    { chainId: 137, address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", symbol: "USDT", decimals: 6 },

    // BNB Smart Chain
    { chainId: 56, address: "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c", symbol: "WBNB", decimals: 18 },
    { chainId: 56, address: "0x55d398326f99059fF775485246999027B3197955", symbol: "USDT", decimals: 18 },
    { chainId: 56, address: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", symbol: "USDC", decimals: 18 },
];

// The testnet list lives in ../testnet.ts (shared with the shielded signer);
// the public wallet's known-chain registry (testnets + mainnets) in ../chains.ts.
export { isTestnetChain, assertTestnetChain, TestnetOnlyError } from "../testnet.ts";
export { isKnownChain, assertKnownChain, isMainnetChain, MAINNET_CHAIN_IDS, MAINNET_WARNING } from "../chains.ts";

export function tokensForChain(chainId: number): CatalogToken[] {
    return COMMON_TOKENS.filter((token) => token.chainId === chainId);
}

export function networksForChains(chainIds: number[]): NetworkConfig[] {
    const wanted = new Set(chainIds);
    return COMMON_NETWORKS.filter((network) => wanted.has(network.chainId));
}
