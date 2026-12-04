import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";

export function readLedgerLines(file: string): string[] {
    let text: string;
    try {
        text = readFileSync(file, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
    }
    // A torn append must not be mistaken for an entry, even if its JSON survived.
    if (text && !text.endsWith("\n")) throw new Error("Incomplete ledger row; refusing to spend.");
    return text.split("\n").slice(0, -1);
}

/** A short, synchronous check-and-append section shared by wallet processes. */
export function withLedgerLock<T>(file: string, run: () => T): T {
    const lock = `${file}.lock`;
    mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
    try {
        mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new Error("Spend ledger is locked; retry after the other wallet operation completes.");
        }
        throw error;
    }
    // Never take over a stale lock automatically: an interrupted write must
    // be inspected before another process can authorize spend.
    try {
        return run();
    } finally {
        rmdirSync(lock);
    }
}

/** Call under the ledger's lock; persist both the row and any new directory entry. */
export function appendLedgerRow(file: string, entry: object): void {
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600, flush: true });
    const directory = openSync(dirname(file), "r");
    try {
        fsyncSync(directory);
    } finally {
        closeSync(directory);
    }
}
