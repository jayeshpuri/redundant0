import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CliError, EXIT } from "./io.ts";

export class WalletLockError extends CliError {
    constructor(message: string) {
        super(EXIT.busy, message);
        this.name = "WalletLockError";
    }
}

interface LockInfo {
    pid: number;
    command: string;
    startedAt: number;
}

/** Single-writer lock for the Railgun LevelDB + signer SQLite. */
export function acquireWalletLock(dir: string, command: string): () => void {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "wallet.lock");
    const info: LockInfo = { pid: process.pid, command, startedAt: Date.now() };

    try {
        writeFileSync(file, JSON.stringify(info), { flag: "wx", mode: 0o600 });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const existing = readLock(file);
        if (existing && existing.pid === process.pid) {
            return () => {};
        }
        if (existing && isAlive(existing.pid)) {
            throw new WalletLockError(
                `wallet is open in another process (pid ${existing.pid}, command ${existing.command}); close it or use the same shell.`,
            );
        }
        writeFileSync(file, JSON.stringify(info), { mode: 0o600 });
    }

    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        const current = readLock(file);
        if (current?.pid === process.pid) rmSync(file, { force: true });
    };
    process.once("exit", release);
    return release;
}

function readLock(file: string): LockInfo | undefined {
    if (!existsSync(file)) return undefined;
    try {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<LockInfo>;
        if (typeof parsed.pid !== "number") return undefined;
        return {
            pid: parsed.pid,
            command: typeof parsed.command === "string" ? parsed.command : "unknown",
            startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : 0,
        };
    } catch {
        return undefined;
    }
}

function isAlive(pid: number): boolean {
    if (pid === process.pid) return true;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}
