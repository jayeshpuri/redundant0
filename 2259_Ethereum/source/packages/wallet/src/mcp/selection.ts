import { isAddress } from "ethers";

import type { RecipientResolution } from "./contacts.ts";
import { evaluatePolicy, type PolicyToken } from "./policy.schema.ts";
import { runtime } from "./state.ts";
import type { PreparedPayment } from "./wallet.ts";

export function tokenFor(
    input: string | undefined,
    kind: "transfer_eth" | "transfer_erc20" | undefined,
    chainId: number,
    nativeSymbol: string,
):
    | {
          token: PolicyToken | undefined;
          symbol: string;
          decimals: number;
          kind: "transfer_eth" | "transfer_erc20";
      }
    | undefined {
    const policy = runtime.policy;
    if (!policy) return undefined;

    const raw = (input ?? "ETH").trim();
    const rawLower = raw.toLowerCase();
    const isNative = raw === "" || rawLower === "eth" || rawLower === nativeSymbol.toLowerCase();
    if (isNative) {
        if (kind === "transfer_erc20") return undefined;
        return {
            token: undefined,
            symbol: nativeSymbol,
            decimals: 18,
            kind: "transfer_eth",
        };
    }

    const token = isAddress(raw)
        ? policy.policy.tokens.find((entry) => entry.chainId === chainId && entry.address.toLowerCase() === rawLower)
        : policy.policy.tokens.find((entry) => entry.chainId === chainId && entry.symbol.toLowerCase() === rawLower);
    if (!token) return undefined;
    if (kind === "transfer_eth") return undefined;
    return { token, symbol: token.symbol, decimals: token.decimals, kind: "transfer_erc20" };
}

export function evaluationContext(
    prepared: PreparedPayment,
    resolution: RecipientResolution,
    sessionId: string | undefined,
    ownReservation?: string,
): Parameters<typeof evaluatePolicy>[2] {
    const policy = runtime.policy!.policy;
    const session = sessionId ? policy.sessions.find((entry) => entry.id === sessionId) : undefined;
    const reserved = runtime.ledger.reservedFor(prepared.tokenSymbol, prepared.chainId, ownReservation);
    const sessionReserved = session
        ? runtime.ledger.reservedForSession(session.id, prepared.tokenSymbol, prepared.chainId, ownReservation)
        : 0n;
    return {
        chainId: prepared.chainId,
        preparedToken:
            prepared.kind === "transfer_erc20"
                ? { address: prepared.transactionTo, decimals: prepared.tokenDecimals }
                : undefined,
        feeWei: prepared.feeWei,
        spentTodayWei: runtime.ledger.spentToday(Date.now(), prepared.tokenSymbol, prepared.chainId),
        reservedWei: reserved,
        sessionSpentWei: session
            ? runtime.ledger.sessionSpent(session.id, session.startsAt, prepared.tokenSymbol, prepared.chainId)
            : 0n,
        sessionReservedWei: sessionReserved,
        now: Date.now(),
    };
}
