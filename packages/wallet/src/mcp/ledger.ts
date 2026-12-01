import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";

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
 * Reservations are in-memory only: they cover drafts that have not broadcast
 * yet. A crash drops them, but a crash also cannot have broadcast a draft that
 * still held a reservation.
 */
export class Ledger {
    private readonly file: string;
    private readonly reservations = new Map<string, Reservation>();
    private cache: LedgerEntry[] | undefined;
    private cacheMtime = -1;

    constructor(file: string) {
        this.file = file;
    }

    entries(): LedgerEntry[] {
        if (!existsSync(this.file)) return [];
        const mtime = statSync(this.file).mtimeMs;
        if (this.cache && mtime === this.cacheMtime) return this.cache;

        const parsed: LedgerEntry[] = [];
        const lines = readFileSync(this.file, "utf8").split(/\r?\n/);
        for (const [index, line] of lines.entries()) {
            if (!line.trim()) continue;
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
        this.cache = parsed;
        this.cacheMtime = mtime;
        return parsed;
    }

    spentToday(now: number = Date.now(), token: string = "ETH", chainId?: number): bigint {
        const cutoff = now - 24 * 60 * 60 * 1000;
        return this.entries()
            .filter(
                (entry) =>
                    entry.ts >= cutoff &&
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

    reservedFor(token: string, chainId: number): bigint {
        let total = 0n;
        for (const reservation of this.reservations.values()) {
            if (reservation.chainId === chainId && reservation.token.toUpperCase() === token.toUpperCase()) {
                total += reservation.value;
            }
        }
        return total;
    }

    reservedForSession(sessionId: string, token: string, chainId: number): bigint {
        let total = 0n;
        for (const reservation of this.reservations.values()) {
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

    record(entry: LedgerEntry): void {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
        this.reservations.delete(entry.id);
        this.cache = undefined;
        this.cacheMtime = -1;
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
        (entry.sessionId === undefined || typeof entry.sessionId === "string")
    );
}
