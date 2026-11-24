/**
 * Testnet-only lock.
 *
 * This wallet is built for testing. The same key and address are valid on
 * every EVM chain, and several contract addresses are identical on mainnet
 * (MetaMask Delegation Framework, Permit2, EntryPoint), so "only test" must
 * be enforced in code: every network, policy, signing domain, EIP-7702
 * authorization and Railgun engine is checked against this list. There is no
 * override; removing the lock is a deliberate code change.
 */
export const TESTNET_CHAIN_IDS: ReadonlySet<number> = new Set([
  11155111, // Ethereum Sepolia
  31337, // Anvil
  1337, // local dev
  17000, // Holesky
  560048, // Hoodi
  84532, // Base Sepolia
  421614, // Arbitrum Sepolia
  11155420, // Optimism Sepolia
  80002, // Polygon Amoy
  97, // BSC Testnet
]);

export class TestnetOnlyError extends Error {
  readonly code = "testnet_only";

  constructor(message: string) {
    super(message);
    this.name = "TestnetOnlyError";
  }
}

export function isTestnetChain(chainId: number | bigint): boolean {
  const id = Number(chainId);
  return Number.isSafeInteger(id) && TESTNET_CHAIN_IDS.has(id);
}

/** Throws unless `chainId` is a known test network (chain id 0 is refused too). */
export function assertTestnetChain(chainId: number | bigint | undefined, where: string): void {
  if (chainId === undefined || !isTestnetChain(chainId)) {
    throw new TestnetOnlyError(
      `${where}: chain ${chainId ?? "unspecified"} is not a test network. This wallet is locked to testnets ` +
        "(Sepolia, Base Sepolia, Anvil, ...) and never signs or sends on mainnet.",
    );
  }
}
