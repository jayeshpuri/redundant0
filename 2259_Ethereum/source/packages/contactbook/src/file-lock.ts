import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";

/**
 * Serialize lock acquisition, recovery and release under a directory mutex.
 * The mutex is never stolen: a crash inside its short synchronous section
 * fails closed and requires manual removal after all writers have stopped.
 */
export function tryContactLock(path: string, staleMs = 30_000): (() => boolean) | undefined {
    const mutex = `${path}.recovery`;
    const guarded = <T>(fn: () => T): T | undefined => {
        try {
            mkdirSync(mutex, { mode: 0o700 });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
            throw error;
        }
        try {
            return fn();
        } finally {
            rmdirSync(mutex);
        }
    };
    const read = (): string | undefined => {
        try {
            return readFileSync(path, "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
            throw error;
        }
    };
    const owner = `${process.pid} ${Date.now()} ${randomUUID()}\n`;
    return guarded(() => {
        const prior = read();
        if (prior !== undefined) {
            const match = /^(\d+) (\d+)(?: [a-f0-9-]+)?\n?$/.exec(prior);
            if (!match) return undefined;
            const pid = Number(match[1]);
            const timestamp = Number(match[2]);
            if (
                !Number.isSafeInteger(pid) ||
                pid < 1 ||
                !Number.isSafeInteger(timestamp) ||
                timestamp <= 0 ||
                Date.now() - timestamp <= staleMs
            )
                return undefined;
            try {
                process.kill(pid, 0);
                return undefined; // Never steal from a live holder, however old.
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ESRCH") return undefined;
            }
            unlinkSync(path);
        }
        const fd = openSync(path, "wx", 0o600);
        try {
            writeFileSync(fd, owner);
        } finally {
            closeSync(fd);
        }
        return () =>
            guarded(() => {
                if (read() !== owner) return true; // A former owner cannot release its successor.
                unlinkSync(path);
                return true;
            }) ?? false;
    });
}
