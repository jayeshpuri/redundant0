// Pinned token list. Decimals come from HERE, never from the model or a tool result,
// so "20 USDC" can never turn into 20e18 base units.

export interface TokenInfo {
  symbol: string;
  address: string;
  decimals: number;
  /**
   * Native base token (ETH). Inside Railgun it is held as the wrapped token
   * (`address` is the wrapped base token), so ETH and WETH share one shielded
   * balance and one policy bucket. Shield wraps via RelayAdapt; unshield
   * unwraps and pays native ETH to the recipient.
   */
  native?: boolean;
  /** Policy/ledger bucket. Defaults to `symbol`. */
  policySymbol?: string;
}

// Ethereum Sepolia. Checked against @railgun-community/shared-models 7.6.1:
// WETH is Railgun's configured wrapped base token for Sepolia (WETH9 at
// 0xfFf9...6B14), so the CLI `wrap` and shielded ETH land in the same pool.
// USDC is Circle's Sepolia test USDC.
const SEPOLIA_WETH = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
const SEPOLIA: TokenInfo[] = [
  { symbol: "USDC", address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", decimals: 6 },
  { symbol: "WETH", address: SEPOLIA_WETH, decimals: 18 },
  { symbol: "ETH", address: SEPOLIA_WETH, decimals: 18, native: true, policySymbol: "WETH" },
];

// Chain 31337 has no Railgun deployment; the real backend refuses it. This
// list exists only for the mock backend used by tests and the no-chain demo.
// USDC matches the MockUSDC that `make demo` deploys as its first contract.
const HARDHAT: TokenInfo[] = [
  { symbol: "USDC", address: "0x5FbDB2315678afecb367f032d93F642f64180aa3", decimals: 6 },
];

const LISTS: Record<number, TokenInfo[]> = {
  11155111: SEPOLIA,
  31337: HARDHAT,
};

/**
 * Swap routers for private swaps (Uniswap V2 Router02 interface), pinned per
 * chain like the tokens. Sepolia: Uniswap's official V2 deployment.
 */
const SWAP_ROUTERS: Record<number, { name: string; address: string }> = {
  11155111: { name: "Uniswap V2", address: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3" },
};

export function swapRouterFor(chainId: number): { name: string; address: string } | undefined {
  return SWAP_ROUTERS[chainId];
}

/** Replace a chain's pinned tokens (devnet only: addresses come from the local deployment). */
export function registerChainTokens(chainId: number, tokens: TokenInfo[]): void {
  LISTS[chainId] = tokens;
}

/** Pin a swap router for a chain (devnet only). */
export function registerSwapRouter(chainId: number, router: { name: string; address: string }): void {
  SWAP_ROUTERS[chainId] = router;
}

/** Policy bucket for a token: ETH counts against the WETH limits. */
export function policySymbolFor(token: Pick<TokenInfo, "symbol" | "policySymbol">): string {
  return token.policySymbol ?? token.symbol;
}

export function listTokens(chainId: number): TokenInfo[] {
  return LISTS[chainId] ?? [];
}

/** Distinct shielded pools (ETH and WETH share one). */
export function listShieldedPools(chainId: number): TokenInfo[] {
  return listTokens(chainId).filter((token) => !token.native);
}

export function findToken(chainId: number, symbol: string): TokenInfo | undefined {
  const s = symbol.trim().toUpperCase();
  return (LISTS[chainId] ?? []).find((t) => t.symbol === s);
}

/** "20.5" + 6 decimals -> 20500000n. Rejects anything that is not a plain positive decimal. */
export function parseAmount(text: string, decimals: number): bigint {
  const t = text.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`amount "${text}" is not a plain positive number`);
  const [whole, frac = ""] = t.split(".");
  if (frac.length > decimals) throw new Error(`amount "${text}" has more than ${decimals} decimals`);
  const base = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  if (base <= 0n) throw new Error("amount must be greater than zero");
  return base;
}

export function formatAmount(base: bigint, decimals: number): string {
  const s = base.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
