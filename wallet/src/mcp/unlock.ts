/**
 * Asking the human for the password that unlocks one signature.
 *
 * The approval card authorises the displayed action; the password proves local
 * control of the encrypted key. They are two separate checks, in that order,
 * and this module is the second one. It runs in the wallet server process,
 * which owns the vault, and it hands the password straight to
 * `VaultService`, which wipes it with the rest of the key material.
 *
 * The prompt quotes the one-time id minted for this payload, so the channel
 * that draws it can refuse any request that does not correspond to an
 * approval the user just saw.
 */
import { formatEther } from "ethers";

import type { ApprovedRequest } from "../vault/digest.ts";
import { askSecretPrompt } from "../vault/prompt.ts";

export interface UnlockContext {
  /** Account that will sign, shown so the user can recognise the action. */
  account: string;
  chainId: number;
  networkName: string;
  /** "0.05 ETH to Alice", "approve 20 USDC for Uniswap", ... */
  what: string;
  /** Worst-case fee in native units, already formatted. */
  feeEth?: string;
  /** Extra non-secret facts worth repeating next to the prompt. */
  extra?: string[];
}

/**
 * One password, for one approved payload. Never returned to a caller that
 * only needed a signature: pass it directly into a `VaultService` method.
 */
export async function passwordForSignature(
  approved: ApprovedRequest,
  context: UnlockContext,
  timeoutMs: number,
): Promise<string> {
  return askSecretPrompt({
    purpose: "unlock",
    requestId: approved.id,
    title: "Wallet password to sign this action",
    lines: [
      context.what,
      `Signer: ${context.account}`,
      `Network: ${context.networkName} (eip155:${context.chainId})`,
      ...(context.feeEth ? [`Gas, at most: ${context.feeEth}`] : []),
      ...(context.extra ?? []),
      `Approval code: ${approved.digest}`,
    ],
    timeoutMs,
  });
}

export function feeLine(feeWei: bigint, symbol: string): string {
  return `${formatEther(feeWei)} ${symbol}`;
}
