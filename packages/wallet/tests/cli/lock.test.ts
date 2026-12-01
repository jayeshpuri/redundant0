import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { acquireWalletLock, WalletLockError } from "../../src/cli/lock.ts";

test("the wallet lock is re-entrant for the same process", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-lock-"));
    try {
        const releaseA = acquireWalletLock(dir, "a");
        const releaseB = acquireWalletLock(dir, "b");
        releaseB();
        releaseA();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a live foreign pid is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-lock-"));
    try {
        writeFileSync(
            join(dir, "wallet.lock"),
            JSON.stringify({ pid: process.ppid, command: "other", startedAt: Date.now() }),
            { mode: 0o600 },
        );
        assert.throws(() => acquireWalletLock(dir, "mine"), WalletLockError);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
