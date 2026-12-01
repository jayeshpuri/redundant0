/**
 * Chain registry for the public wallet.
 *
 * The shielded (Railgun) signer and the live x402 seller keep the strict
 * testnet-only lock in `testnet.ts`. The public wallet, by deliberate
 * decision (see /networks), also accepts well-known mainnet chains: real
 * funds, every payment still gated by the signed policy and one human
 * approval window. A dedicated local Anvil chain (31337) is known to the
 * public wallet for disposable E2E runs, but is never a testnet or mainnet.
 * Unknown chains and chain id 0 are refused everywhere - a misconfigured RPC
 * must never silently operate under a name.
 */
import { TESTNET_CHAIN_IDS } from "./testnet.ts";

/** Ethereum Sepolia: the network this wallet runs on by default. */
export const SEPOLIA_CHAIN_ID = 11155111;

/**
 * Default Sepolia RPC. Every component (public wallet, shielded signer, x402
 * seller, setup scripts) starts here; change it at runtime with /networks
 * ("edit RPC"), or with RPC=<url> on `make demo`.
 */
export const DEFAULT_SEPOLIA_RPC_URL = "https://eth-sepolia.g.alchemy.com/v2/qNkPWtpPRHTWTmsFdCvbQ";

/** Well-known mainnet EVM chains the public wallet may use. */
export const MAINNET_CHAIN_IDS: ReadonlySet<number> = new Set([
    1, // Ethereum
    10, // Optimism
    56, // BNB Chain
    137, // Polygon
    8453, // Base
    42161, // Arbitrum One
    43114, // Avalanche
]);

/**
 * Dedicated local Anvil chain used by the E2E harness. It is known to the
 * public wallet so a disposable local chain works with no networks.json, but
 * it is deliberately not a testnet: the shielded signer, Railgun engine and
 * live scripts keep the strict testnet-only lock in testnet.ts.
 */
export const LOCAL_CHAIN_IDS: ReadonlySet<number> = new Set([31337]);

const KNOWN_CHAIN_IDS: ReadonlySet<number> = new Set([...TESTNET_CHAIN_IDS, ...MAINNET_CHAIN_IDS, ...LOCAL_CHAIN_IDS]);

export function isMainnetChain(chainId: number | bigint): boolean {
    return MAINNET_CHAIN_IDS.has(Number(chainId));
}

export function isKnownChain(chainId: number | bigint): boolean {
    const id = Number(chainId);
    return Number.isSafeInteger(id) && KNOWN_CHAIN_IDS.has(id);
}

/** Throws unless `chainId` is a known test or main network (chain id 0 is refused too). */
export function assertKnownChain(chainId: number | bigint | undefined, where: string): void {
    if (chainId === undefined || !isKnownChain(chainId)) {
        throw new Error(
            `${where}: chain ${chainId ?? "unspecified"} is not a known network. ` +
                `This wallet uses known testnets, mainnets and the local Anvil chain only ` +
                `(Sepolia, Base Sepolia, Ethereum, Base, ..., 31337) ` +
                "and never operates on an unrecognized chain.",
        );
    }
}

/** Shown in approval cards, the status footer and network pickers. */
export const MAINNET_WARNING =
    "MAINNET - REAL FUNDS. Every payment still requires your approval, but there is no faucet and no undo.";

/** Human names for every known chain, used by the /networks add flow. */
export const CHAIN_NAMES: Readonly<Record<number, string>> = {
    // Testnets (mirrors TESTNET_CHAIN_IDS in testnet.ts)
    11155111: "Ethereum Sepolia",
    17000: "Holesky",
    560048: "Hoodi",
    84532: "Base Sepolia",
    421614: "Arbitrum Sepolia",
    11155420: "Optimism Sepolia",
    80002: "Polygon Amoy",
    97: "BSC Testnet",
    // Mainnets (mirrors MAINNET_CHAIN_IDS above)
    1: "Ethereum",
    10: "Optimism",
    56: "BNB Chain",
    137: "Polygon",
    8453: "Base",
    42161: "Arbitrum One",
    43114: "Avalanche",
    // Local development chain (E2E harness only, never a real network)
    31337: "Local Anvil",
};

/**
 * Known chains in picker order: testnets (Sepolia first), then mainnets.
 * (Objects with integer keys iterate numerically ascending, so the order is
 * stated explicitly.)
 */
export const KNOWN_CHAIN_ORDER: readonly number[] = [
    11155111,
    84532,
    421614,
    11155420,
    80002,
    17000,
    560048,
    97, // testnets
    1,
    8453,
    42161,
    10,
    137,
    43114,
    56, // mainnets
    31337, // local Anvil (E2E harness only)
];
