// Pinned token list. Decimals come from HERE, never from the model or a tool result,
// so "20 USDC" can never turn into 20e18 base units.
// VERIFY these addresses for your chain before use.

export interface TokenInfo {
  symbol: string;
  address: string;
  decimals: number;
}

const SEPOLIA: TokenInfo[] = [
  { symbol: "USDC", address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", decimals: 6 },  // Circle test USDC
  { symbol: "WETH", address: "0x7b79995e5f793A07Bc00c21412e50Ecae098E7f9", decimals: 18 },
];

const HARDHAT: TokenInfo[] = [
  { symbol: "USDC", address: "0x5FbDB2315678afecb367f032d93F642f64180aa3", decimals: 6 },
  { symbol: "WETH", address: "0x8198f5d8F8CfFE8f9C413d98a0A55aEB8ab9FbB7", decimals: 18 },
];

const LISTS: Record<number, TokenInfo[]> = {
  11155111: SEPOLIA,
  31337: HARDHAT,
};

export function listTokens(chainId: number): TokenInfo[] {
  return LISTS[chainId] ?? [];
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
