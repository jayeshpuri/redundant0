import { appendLedgerRow, readLedgerLines, withLedgerLock } from "../ledger-file.ts";
import type { serializeDelegation } from "./delegation.ts";

export const MAX_GRANT_HOURS = 24 * 366;

interface StoredDelegation {
    hash: string;
    chainId: number;
    createdAt: number;
    summary: string;
    delegation: ReturnType<typeof serializeDelegation>;
    charge?: { id: string; expiresAt: number };
}

export function loadDelegations(file: string): StoredDelegation[] {
    return readLedgerLines(file).map((line) => {
        const entry = JSON.parse(line) as StoredDelegation;
        if (
            !entry ||
            !/^0x[0-9a-f]{64}$/i.test(entry.hash) ||
            !Number.isSafeInteger(entry.chainId) ||
            !Number.isSafeInteger(entry.createdAt) ||
            !Array.isArray(entry.delegation?.caveats) ||
            (entry.charge !== undefined &&
                (!entry.charge || typeof entry.charge.id !== "string" || !Number.isSafeInteger(entry.charge.expiresAt)))
        )
            throw new Error("Malformed delegation store; refusing to spend.");
        return entry;
    });
}

export function saveDelegation(file: string, entry: StoredDelegation): void {
    withLedgerLock(file, () => appendLedgerRow(file, entry));
}

/** Legacy grants have no durable exposure metadata. Never value those as zero. */
export function hasUnknownDelegationExposure(file: string, since: number, chargeIds: ReadonlySet<string>): boolean {
    return loadDelegations(file).some((entry) =>
        entry.charge
            ? entry.charge.expiresAt >= since && !chargeIds.has(entry.charge.id)
            : entry.createdAt + MAX_GRANT_HOURS * 3600_000 >= since,
    );
}
