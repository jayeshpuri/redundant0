import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { Automation, PaymentAuthorization } from "../src/types.ts";

const dir = mkdtempSync(join(tmpdir(), "re0-automations-"));
process.env.AUTOMATIONS_DIR = dir;
const file = join(dir, "automations.json");
const keyFile = join(dir, "automations.key");

const { automationsFile, automationKeyFile, mutateStore, readStore, signAuthorization, upsert, verifyAuthorization } =
    await import("../src/store.ts");
const { parseStore } = await import("../src/types.ts");

after(() => rmSync(dir, { recursive: true, force: true }));

function auth(overrides: Partial<PaymentAuthorization> = {}): PaymentAuthorization {
    return {
        id: "payauth_" + "ab".repeat(8),
        to: "0x" + "11".repeat(20),
        amount: "25",
        token: "USDC",
        condition: "CI is green",
        signedAt: "2026-11-29T12:00:00.000Z",
        expiresAt: "2026-11-30T12:00:00.000Z",
        maxUses: 2,
        uses: 0,
        mac: "",
        ...overrides,
    };
}

function record(id: string, name = "test"): Automation {
    return {
        id,
        name,
        trigger: { type: "every", every: "1 hour" },
        action: { type: "prompt", prompt: "hello" },
        status: "active",
        createdAt: "2026-11-29T12:00:00.000Z",
        nextDueAt: "2026-11-29T13:00:00.000Z",
        runCount: 0,
        state: {},
    };
}

test("paths live in the wallet state directory and honour the override", () => {
    assert.equal(automationsFile(), file);
    assert.equal(automationKeyFile(), keyFile);
});

test("store round-trips records and uses 0600 permissions", async () => {
    assert.deepEqual(readStore(), { version: 1, records: [] });
    await mutateStore((store) => upsert(store, record("aut_" + "12".repeat(8))));
    const loaded = readStore();
    assert.equal(loaded.records.length, 1);
    assert.equal(loaded.records[0]!.name, "test");
    assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("authorization MAC binds every scoped field", () => {
    const unsigned = auth();
    const signed = { ...unsigned, mac: signAuthorization(unsigned) };
    assert.match(signed.mac, /^[0-9a-f]{64}$/);
    assert.ok(verifyAuthorization(signed));
    assert.ok(!verifyAuthorization({ ...signed, amount: "100" }), "amount tamper fails");
    assert.ok(!verifyAuthorization({ ...signed, to: "0x" + "22".repeat(20) }), "recipient tamper fails");
    assert.ok(!verifyAuthorization({ ...signed, condition: "anything" }), "condition tamper fails");
    assert.ok(!verifyAuthorization({ ...unsigned, mac: "deadbeef" }), "malformed MAC fails");
    // `uses` is a counter, not a signed field: it may change without invalidating the MAC.
    assert.ok(verifyAuthorization({ ...signed, uses: 1 }));
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);
});

test("parseStore drops malformed and duplicate records", () => {
    const good = record("aut_" + "34".repeat(8));
    const parsed = parseStore({
        version: 1,
        records: [good, good, { ...good, id: "bad" }, { ...good, trigger: { type: "nope" } }, null],
    });
    assert.equal(parsed.records.length, 1);
    assert.equal(parsed.records[0]!.id, good.id);
    assert.deepEqual(parseStore({ version: 99, records: [] }), { version: 1, records: [] });
});

test("a hand-corrupted file degrades to an empty store", () => {
    writeFileSync(file, "{not json");
    assert.deepEqual(readStore(), { version: 1, records: [] });
});
