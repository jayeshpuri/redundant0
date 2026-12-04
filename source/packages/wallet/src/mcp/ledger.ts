import { appendLedgerRow, readLedgerLines, withLedgerLock } from "./ledger-file.ts";

export type LedgerKind = "transfer_eth" | "transfer_erc20";

export interface LedgerEntry {
    ts: number;
    id: string;
    kind: LedgerKind;
    chainId: number;
    token: string;
    to: string;
    value: string;
    fee: string;
    txHash: string;
    sessionId?: string;
    /** Latest possible settlement, for a released authorization. */
    expiresAt?: number;
}

interface Reservation {
    value: bigint;
    token: string;
    chainId: number;
    sessionId?: string;
}

export class LedgerError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "LedgerError";
    }
}

/**
 * Append-only JSONL ledger. The 24h daily sum and session caps read from this
 * file, so restarting the MCP server cannot reset the limit.
 *
 * In-memory reservations cover approval UI only. Before any release the
 * sender must check and record a durable charge under the file lock.
 */
export class Ledger {
    private readonly file: string;
    private readonly reservations = new Map<string, Reservation>();

    constructor(file: string) {
        this.file = file;
    }

    entries(): LedgerEntry[] {
        const parsed: LedgerEntry[] = [];
        const lines = readLedgerLines(this.file);
        for (const [index, line] of lines.entries()) {
            let entry: unknown;
            try {
                entry = JSON.parse(line);
            } catch {
                throw new LedgerError(`Ledger line ${index + 1} is not valid JSON; refusing to spend.`);
            }
            if (!isLedgerEntry(entry)) {
                throw new LedgerError(`Ledger line ${index + 1} is malformed; refusing to spend.`);
            }
            parsed.push(entry);
        }
        return parsed;
    }

    spentToday(now: number = Date.now(), token: string = "ETH", chainId?: number): bigint {
        const cutoff = now - 24 * 60 * 60 * 1000;
        return this.entries()
            .filter(
                (entry) =>
                    (entry.expiresAt ?? entry.ts) >= cutoff &&
                    entry.token.toUpperCase() === token.toUpperCase() &&
                    (chainId === undefined || entry.chainId === chainId),
            )
            .reduce((total, entry) => total + BigInt(entry.value), 0n);
    }

    sessionSpent(sessionId: string, since: number, token: string = "ETH", chainId?: number): bigint {
        return this.entries()
            .filter(
                (entry) =>
                    entry.sessionId === sessionId &&
                    entry.ts >= since &&
                    entry.token.toUpperCase() === token.toUpperCase() &&
                    (chainId === undefined || entry.chainId === chainId),
            )
            .reduce((total, entry) => total + BigInt(entry.value), 0n);
    }

    reservedTotal(): bigint {
        let total = 0n;
        for (const reservation of this.reservations.values()) total += reservation.value;
        return total;
    }

    reservedFor(token: string, chainId: number, exceptId?: string): bigint {
        let total = 0n;
        for (const [id, reservation] of this.reservations) {
            if (id === exceptId) continue;
            if (reservation.chainId === chainId && reservation.token.toUpperCase() === token.toUpperCase()) {
                total += reservation.value;
            }
        }
        return total;
    }

    reservedForSession(sessionId: string, token: string, chainId: number, exceptId?: string): bigint {
        let total = 0n;
        for (const [id, reservation] of this.reservations) {
            if (id === exceptId) continue;
            if (
                reservation.sessionId === sessionId &&
                reservation.chainId === chainId &&
                reservation.token.toUpperCase() === token.toUpperCase()
            ) {
                total += reservation.value;
            }
        }
        return total;
    }

    reserve(id: string, value: bigint, token: string, chainId: number, sessionId?: string): void {
        this.reservations.set(id, { value, token, chainId, sessionId });
    }

    release(id: string): void {
        this.reservations.delete(id);
    }

    locked<T>(run: () => T): T {
        return withLedgerLock(this.file, run);
    }

    record(entry: LedgerEntry): void {
        this.locked(() => this.recordLocked(entry));
    }

    recordLocked(entry: LedgerEntry): void {
        if (!isLedgerEntry(entry)) throw new LedgerError("Invalid spend charge.");
        if (this.entries().some((row) => row.id === entry.id)) throw new LedgerError("Duplicate spend charge.");
        appendLedgerRow(this.file, entry);
        this.reservations.delete(entry.id);
    }

    recent(limit: number): LedgerEntry[] {
        const entries = this.entries();
        return entries.slice(Math.max(0, entries.length - limit));
    }
}

function isLedgerEntry(value: unknown): value is LedgerEntry {
    if (typeof value !== "object" || value === null) return false;
    const entry = value as Record<string, unknown>;
    return (
        typeof entry.ts === "number" &&
        Number.isFinite(entry.ts) &&
        typeof entry.id === "string" &&
        (entry.kind === "transfer_eth" || entry.kind === "transfer_erc20") &&
        typeof entry.chainId === "number" &&
        Number.isInteger(entry.chainId) &&
        typeof entry.token === "string" &&
        typeof entry.to === "string" &&
        typeof entry.value === "string" &&
        /^\d+$/.test(entry.value) &&
        typeof entry.fee === "string" &&
        /^\d+$/.test(entry.fee) &&
        typeof entry.txHash === "string" &&
        (entry.sessionId === undefined || typeof entry.sessionId === "string") &&
        (entry.expiresAt === undefined ||
            (typeof entry.expiresAt === "number" && Number.isSafeInteger(entry.expiresAt)))
    );
}
