/**
 * Chain registry for the public wallet.
 *
 * The shielded (Railgun) signer and the live x402 seller keep the strict
 * testnet-only lock in `testnet.ts`. The public wallet, by deliberate
 * decision (see /networks), also accepts well-known mainnet chains: real
 * funds, every payment still gated by the signed policy and one human
 * approval window. Unknown chains and chain id 0 are refused everywhere -
 * a misconfigured RPC must never silently operate under a name.
 */
import { TESTNET_CHAIN_IDS } from "./testnet.ts";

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

const KNOWN_CHAIN_IDS: ReadonlySet<number> = new Set([...TESTNET_CHAIN_IDS, ...MAINNET_CHAIN_IDS]);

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
        `This wallet uses known testnets and mainnets only (Sepolia, Base, Anvil, Ethereum, Base mainnet, ...) ` +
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
  31337: "Local Anvil",
  1337: "Local dev chain",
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
};

/**
 * Known chains in picker order: local chains, then testnets, then mainnets.
 * (Objects with integer keys iterate numerically ascending, so the order is
 * stated explicitly.)
 */
export const KNOWN_CHAIN_ORDER: readonly number[] = [
  31337, 1337, // local
  11155111, 84532, 421614, 11155420, 80002, 17000, 560048, 97, // testnets
  1, 8453, 42161, 10, 137, 43114, 56, // mainnets
];
