import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { Ledger, LedgerError, type LedgerEntry } from "../../src/mcp/ledger.ts";

const temp = mkdtempSync(join(tmpdir(), "wallet-ledger-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function entry(overrides: Partial<LedgerEntry> = {}): LedgerEntry {
    return {
        ts: Date.now(),
        id: "draft-1",
        kind: "transfer_eth",
        chainId: 11155111,
        token: "ETH",
        to: "0x" + "11".repeat(20),
        value: "1000",
        fee: "21",
        txHash: "0x" + "aa".repeat(32),
        ...overrides,
    };
}

test("daily spend only counts the last 24 hours", () => {
    const file = join(temp, "daily.jsonl");
    const ledger = new Ledger(file);
    ledger.record(entry({ id: "recent", value: "100", ts: Date.now() }));
    ledger.record(entry({ id: "old", value: "999", ts: Date.now() - 25 * 3600_000 }));
    assert.equal(ledger.spentToday(), 100n);
});

test("reservations cover pending drafts and are released", () => {
    const file = join(temp, "reserve.jsonl");
    const ledger = new Ledger(file);
    ledger.reserve("a", 40n, "ETH", 11155111);
    ledger.reserve("b", 2n, "ETH", 11155111);
    assert.equal(ledger.reservedTotal(), 42n);
    assert.equal(ledger.reservedFor("ETH", 11155111), 42n);
    assert.equal(ledger.reservedFor("USDC", 11155111), 0n);
    assert.equal(ledger.reservedFor("ETH", 1), 0n);
    ledger.release("a");
    assert.equal(ledger.reservedTotal(), 2n);
    ledger.record(entry({ id: "b", value: "2" }));
    assert.equal(ledger.reservedTotal(), 0n);
});

test("session reservations are scoped by session, token, and chain", () => {
    const file = join(temp, "session-reserve.jsonl");
    const ledger = new Ledger(file);
    ledger.reserve("a", 5n, "ETH", 11155111, "s1");
    ledger.reserve("b", 7n, "ETH", 11155111, "s2");
    ledger.reserve("c", 9n, "USDC", 11155111, "s1");
    ledger.reserve("d", 11n, "ETH", 1, "s1");
    assert.equal(ledger.reservedForSession("s1", "ETH", 11155111), 5n);
    assert.equal(ledger.reservedForSession("s2", "ETH", 11155111), 7n);
    assert.equal(ledger.reservedForSession("s1", "USDC", 11155111), 9n);
    assert.equal(ledger.reservedForSession("s1", "ETH", 1), 11n);
});

test("a restart reads the persisted daily total", () => {
    const file = join(temp, "restart.jsonl");
    const first = new Ledger(file);
    first.record(entry({ id: "before-restart", value: "250" }));

    const second = new Ledger(file);
    assert.equal(second.spentToday(), 250n);
});

test("another process cannot check and claim the same budget concurrently", () => {
    const file = join(temp, "cross-process.jsonl");
    const ledger = new Ledger(file);
    const tryOtherProcess = () =>
        execFileSync(
            process.execPath,
            [
                "--input-type=module",
                "-e",
                `
        import { Ledger } from ${JSON.stringify(new URL("../../src/mcp/ledger.ts", import.meta.url).href)};
        const ledger = new Ledger(process.argv[1]);
        const entry = JSON.parse(process.argv[2]);
        try {
            console.log(ledger.locked(() => {
                if (ledger.spentToday() + BigInt(entry.value) > 100n) return "cap";
                ledger.recordLocked(entry);
                return "charged";
            }));
        } catch (error) {
            if (!String(error).includes("ledger is locked")) throw error;
            console.log("locked");
        }
    `,
                file,
                JSON.stringify(entry({ id: "other", value: "60" })),
            ],
            { encoding: "utf8" },
        ).trim();
    ledger.locked(() => {
        assert.equal(tryOtherProcess(), "locked");
        ledger.recordLocked(entry({ id: "first", value: "60" }));
    });
    assert.equal(tryOtherProcess(), "cap");
    assert.equal(ledger.spentToday(), 60n);
});

test("session spend is scoped to the session id", () => {
    const file = join(temp, "session.jsonl");
    const ledger = new Ledger(file);
    ledger.record(entry({ id: "a", value: "5", sessionId: "s1" }));
    ledger.record(entry({ id: "b", value: "7", sessionId: "s2" }));
    ledger.record(entry({ id: "c", value: "11" }));
    assert.equal(ledger.sessionSpent("s1", 0), 5n);
    assert.equal(ledger.sessionSpent("s2", 0), 7n);
});

test("a malformed ledger line fails closed", () => {
    const file = join(temp, "malformed.jsonl");
    appendFileSync(file, "not-json\n");
    const ledger = new Ledger(file);
    assert.throws(() => ledger.spentToday(), LedgerError);
});
