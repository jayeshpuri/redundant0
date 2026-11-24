import { createHash } from "node:crypto";

/**
 * What the model may PROPOSE (via the MCP server). Note what is missing on purpose:
 * no decimals, no calldata, no "source" claim, no fee. The signer works those out itself.
 */
export type Action = "private_transfer" | "unshield" | "shield";

export interface DraftInput {
  action: Action;
  token: string;        // symbol, e.g. "USDC"
  amount: string;       // decimal text exactly as the user said it, e.g. "20"
  recipient: string;    // raw 0x / 0zk address or ENS name
  chainId: number;
  /** Display-only provenance from the MCP contact book. Never affects policy or the hash. */
  recipientLabel?: string;
  resolutionSource?: string;
}

/** After the signer resolved everything from its own data. */
export interface ResolvedDraft {
  id: string;
  action: Action;
  chainId: number;
  tokenSymbol: string;
  tokenAddress: string;
  decimals: number;
  amountBase: string;           // bigint as string
  recipientAddress: string;
  recipientLabel: string;       // ENS name, or "unverified address"
  recipientDisplaySource?: string; // "contact book, MCP", "ENS"; display only
  recipientSource: "unverified"; // the wallet owns no address book
  maxFeeBase: string;           // the most the user agrees to pay in the sent token
  maxFeeWei: string;            // the most the user agrees to pay for native gas
  gasLimit: string;
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  createdAt: number;
  expiresAt: number;
}

/** The fields the user approves. The signer refuses to broadcast anything that does not match this hash. */
export function approvalHash(d: ResolvedDraft): string {
  const fields = {
    action: d.action,
    chainId: d.chainId,
    tokenAddress: d.tokenAddress.toLowerCase(),
    amountBase: d.amountBase,
    recipientAddress: d.recipientAddress.toLowerCase(),
    maxFeeBase: d.maxFeeBase,
    maxFeeWei: d.maxFeeWei,
  };
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function isAddress(s: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(s) || /^0zk1[02-9ac-hj-np-z]{100,}$/.test(s);
}
