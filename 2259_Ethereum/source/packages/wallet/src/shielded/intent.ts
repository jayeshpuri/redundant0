import { createHash } from "node:crypto";

/**
 * What the model may PROPOSE (via the MCP server). Note what is missing on purpose:
 * no decimals, no calldata, no "source" claim, no fee. The signer works those out itself.
 */
export type Action = "private_transfer" | "unshield" | "shield" | "private_swap";

export interface DraftInput {
    action: Action;
    token: string; // symbol, e.g. "USDC"
    amount: string; // decimal text exactly as the user said it, e.g. "20"
    recipient: string; // raw 0x / 0zk address or ENS name
    chainId: number;
    /** Display-only provenance from the MCP contact book. Never affects policy or the hash. */
    recipientLabel?: string;
    resolutionSource?: string;
    /** private_swap only: token to receive (symbol) and max slippage in basis points (default 50, max 500). */
    tokenOut?: string;
    slippageBps?: number;
}

/** private_swap: what the user approves beyond the input token and amount. */
export interface SwapTerms {
    router: string;
    routerName: string;
    tokenOutAddress: string;
    tokenOutSymbol: string;
    tokenOutDecimals: number;
    path: string[];
    expectedOutBase: string;
    minOutBase: string;
    slippageBps: number;
}

/** After the signer resolved everything from its own data. */
export interface ResolvedDraft {
    id: string;
    action: Action;
    chainId: number;
    tokenSymbol: string;
    tokenAddress: string;
    decimals: number;
    /** Native ETH: shield wraps it, unshield pays out native ETH. Railgun holds it as the wrapped token. */
    native?: boolean;
    /** Policy/ledger bucket (ETH uses WETH's limits). */
    policySymbol?: string;
    /** private_swap only. */
    swap?: SwapTerms;
    amountBase: string; // bigint as string
    recipientAddress: string;
    recipientLabel: string; // ENS name, or a generic address label
    recipientDisplaySource?: string; // "contact book, MCP", "ENS"; display only
    maxFeeBase: string; // the most the user agrees to pay in the sent token
    maxFeeWei: string; // the most the user agrees to pay for native gas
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
        // Only present when used, so existing hashes stay unchanged.
        ...(d.native ? { native: true } : {}),
        ...(d.swap
            ? {
                  swap: {
                      router: d.swap.router.toLowerCase(),
                      tokenOut: d.swap.tokenOutAddress.toLowerCase(),
                      path: d.swap.path.map((p) => p.toLowerCase()),
                      minOutBase: d.swap.minOutBase,
                  },
              }
            : {}),
    };
    return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function isEvmAddress(s: string): boolean {
    return /^0x[0-9a-fA-F]{40}$/.test(s);
}

export function isRailgunAddress(s: string): boolean {
    return /^0zk1[02-9ac-hj-np-z]{100,}$/.test(s);
}

export function isAddress(s: string): boolean {
    return isEvmAddress(s) || isRailgunAddress(s);
}

/**
 * Which recipient kind each action needs. Checked in the signer so the real
 * backend and the mock reject the same inputs with the same message.
 */
export function recipientKindError(action: Action, address: string, label: string): string | undefined {
    const zk = isRailgunAddress(address);
    if (action === "private_transfer" && !zk) {
        return `a private transfer needs a Railgun 0zk… address, but ${label} is a public 0x address. Use unshield to send to a 0x address.`;
    }
    if (action === "unshield" && zk) {
        return `unshield sends to a public 0x address, but ${label} is a Railgun 0zk… address. Use a private transfer instead.`;
    }
    if (action === "private_swap" && !zk) {
        return `a private swap reshields to your own 0zk address, but ${label} is not a 0zk… address.`;
    }
    if (action === "shield" && !zk) {
        return `shield deposits into the Railgun pool, but ${label} is not a 0zk… address.`;
    }
    return undefined;
}
