import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { Automation, PaymentAuthorization } from "../src/types.ts";

const dir = mkdtempSync(join(tmpdir(), "safesign-automations-"));
process.env.AUTOMATIONS_DIR = dir;
const file = join(dir, "automations.json");
const keyFile = join(dir, "automations.key");

const {
    acquireLease,
    automationsFile,
    automationKeyFile,
    leaseFile,
    mutateStore,
    readStore,
    readStoreDetailed,
    releaseLease,
    saveStore,
    signAuthorization,
    upsert,
    verifyAuthorization,
} = await import("../src/store.ts");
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
    const backups = backupsOf("corrupt");
    assert.equal(backups.length, 1, "the corrupt file was backed up first");
    assert.equal(readFileSync(backups[0]!, "utf8"), "{not json");
    clearBackups();
});

function backupsOf(kind: "corrupt" | "rejected"): string[] {
    return readdirSync(dir)
        .filter((name) => name.startsWith(`automations.json.${kind}-`))
        .map((name) => join(dir, name));
}

function clearBackups(): void {
    for (const path of [...backupsOf("corrupt"), ...backupsOf("rejected")]) rmSync(path);
}

function resetStore(): void {
    rmSync(file, { force: true });
    rmSync(`${file}.lock`, { force: true });
    clearBackups();
}

test("corrupt JSON is backed up once, byte for byte, and reported", () => {
    resetStore();
    const bytes = '{"version":1,"records":[ truncated';
    writeFileSync(file, bytes);
    const first = readStoreDetailed();
    assert.deepEqual(first.store, { version: 1, records: [] });
    assert.match(first.problem ?? "", /not valid JSON/);
    assert.ok(first.backup);
    assert.equal(statSync(first.backup).mode & 0o777, 0o600);
    assert.equal(readFileSync(first.backup, "utf8"), bytes);

    const second = readStoreDetailed();
    assert.equal(second.backup, first.backup, "re-reading reports the same backup");
    assert.equal(backupsOf("corrupt").length, 1, "no second backup for the same content");
    resetStore();
});

test("an unknown store version is backed up and treated as empty", () => {
    resetStore();
    writeFileSync(file, JSON.stringify({ version: 2, records: [record("aut_" + "56".repeat(8))] }));
    const result = readStoreDetailed();
    assert.deepEqual(result.store, { version: 1, records: [] });
    assert.match(result.problem ?? "", /unsupported version 2/);
    assert.deepEqual(backupsOf("corrupt"), [result.backup]);
    resetStore();
});

test("invalid records are set aside before the valid ones are kept", async () => {
    resetStore();
    const good = record("aut_" + "78".repeat(8), "keep me");
    const bad = { ...record("aut_" + "9a".repeat(8)), trigger: { type: "nope" } };
    writeFileSync(file, JSON.stringify({ version: 1, records: [good, bad] }));
    const result = readStoreDetailed();
    assert.equal(result.store.records.length, 1);
    assert.equal(result.store.records[0]!.name, "keep me");
    assert.match(result.problem ?? "", /^1 invalid automation record\(s\) were set aside in /);
    assert.deepEqual(backupsOf("rejected"), [result.backup]);
    assert.deepEqual(JSON.parse(readFileSync(result.backup!, "utf8")), [bad]);
    assert.equal(statSync(result.backup!).mode & 0o777, 0o600);

    // The next write drops the bad record from the live file, but the backup keeps it.
    await mutateStore(() => undefined);
    assert.equal(readStoreDetailed().problem, undefined);
    assert.equal(backupsOf("rejected").length, 1);
    resetStore();
});

test("a missing file is an empty store with no problem and no backup", () => {
    resetStore();
    assert.deepEqual(readStoreDetailed(), { store: { version: 1, records: [] } });
    assert.equal(backupsOf("corrupt").length + backupsOf("rejected").length, 0);
});

test("mutateStore skips the write when the callback returns false", async () => {
    resetStore();
    const result = await mutateStore(() => false);
    assert.deepEqual(result, { version: 1, records: [] });
    assert.ok(!existsSync(file), "no file was created");

    await mutateStore((store) => upsert(store, record("aut_" + "bc".repeat(8))));
    const before = readFileSync(file, "utf8");
    const mtime = statSync(file).mtimeMs;
    await mutateStore((store) => {
        store.records.length = 0;
        return false;
    });
    assert.equal(readFileSync(file, "utf8"), before);
    assert.equal(statSync(file).mtimeMs, mtime);
    resetStore();
});

test("mutateStore refuses to overwrite a file it cannot read or back up", async () => {
    resetStore();
    mkdirSync(file);
    await assert.rejects(
        mutateStore(() => undefined),
        /refusing to overwrite/,
    );
    rmSync(file, { recursive: true });
});

test("a stale lock is stolen", async () => {
    resetStore();
    writeFileSync(`${file}.lock`, JSON.stringify({ pid: 999_999_999, at: Date.now() }));
    await mutateStore((store) => upsert(store, record("aut_" + "d1".repeat(8))));
    assert.equal(readStore().records.length, 1);
    assert.ok(!existsSync(`${file}.lock`), "lock released");

    writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid, at: Date.now() - 11_000 }));
    await mutateStore((store) => upsert(store, record("aut_" + "d2".repeat(8))));
    assert.equal(readStore().records.length, 2);
    assert.ok(!existsSync(`${file}.lock`), "lock released");
    resetStore();
});

test("a fresh lock held by a live process makes mutateStore wait", async () => {
    resetStore();
    writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.pid, at: Date.now() }));
    let landed = false;
    const pending = mutateStore((store) => {
        landed = true;
        upsert(store, record("aut_" + "e1".repeat(8)));
    }).then((store) => store);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(!landed, "the mutation waited for the lock");
    assert.ok(!existsSync(file));
    rmSync(`${file}.lock`);
    const store = await pending;
    assert.ok(landed);
    assert.equal(store.records.length, 1);
    assert.equal(readStore().records.length, 1);
    resetStore();
});

test("concurrent mutations in one process do not lose updates", async () => {
    resetStore();
    await saveStore({ version: 1, records: [record("aut_" + "f0".repeat(8))] });
    await Promise.all([
        mutateStore((store) => upsert(store, record("aut_" + "f1".repeat(8)))),
        mutateStore((store) => upsert(store, record("aut_" + "f2".repeat(8)))),
    ]);
    const ids = readStore().records.map((entry) => entry.id);
    assert.deepEqual(
        ids,
        ["f0", "f1", "f2"].map((suffix) => "aut_" + suffix.repeat(8)),
    );
    assert.ok(!existsSync(`${file}.lock`), "lock released");
    resetStore();
});

test("concurrent mutations from separate processes do not lose updates", async () => {
    resetStore();
    const storeUrl = new URL("../src/store.ts", import.meta.url).href;
    const worker = (n: number): string => `
        const { mutateStore } = await import(${JSON.stringify(storeUrl)});
        for (let i = 0; i < 10; i++) {
            await mutateStore((store) => {
                store.records.push({
                    id: "aut_" + (${n} * 16 + i).toString(16).padStart(16, "0"),
                    name: "p${n}",
                    trigger: { type: "every", every: "1 hour" },
                    action: { type: "prompt", prompt: "hello" },
                    status: "active",
                    createdAt: "2026-11-29T12:00:00.000Z",
                    nextDueAt: "2026-11-29T13:00:00.000Z",
                    runCount: 0,
                    state: {},
                });
            });
        }`;
    const run = (n: number): Promise<void> =>
        new Promise((resolve, reject) => {
            execFile(
                process.execPath,
                ["--input-type=module", "-e", worker(n)],
                { env: { ...process.env, NODE_OPTIONS: "" } },
                (error, _stdout, stderr) => (error ? reject(new Error(stderr || String(error))) : resolve()),
            );
        });
    await Promise.all([0, 1, 2, 3].map(run));
    assert.equal(readStoreDetailed().problem, undefined);
    assert.equal(readStore().records.length, 40);
    assert.ok(!existsSync(`${file}.lock`), "lock released");
    resetStore();
});

test("the scheduler lease has one holder at a time", async () => {
    const lease = leaseFile();
    assert.equal(lease, join(dir, "automations.lease"));
    rmSync(lease, { force: true });

    assert.equal(await acquireLease("A"), true);
    assert.equal(statSync(lease).mode & 0o777, 0o600);
    assert.equal(await acquireLease("B"), false, "B is refused while A holds a valid lease");
    await releaseLease("B");
    assert.ok(existsSync(lease), "releasing someone else's lease does nothing");
    await releaseLease("A");
    assert.ok(!existsSync(lease));
    assert.equal(await acquireLease("B"), true, "B takes the lease once A released it");
    await releaseLease("B");

    assert.equal(await acquireLease("A", 50), true);
    assert.equal(await acquireLease("B"), false);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(await acquireLease("B"), true, "B takes an expired lease");
    await releaseLease("B");

    assert.equal(await acquireLease("A", 50), true);
    const first = JSON.parse(readFileSync(lease, "utf8")) as { expiresAt: number };
    assert.equal(await acquireLease("A", 60_000), true, "A renews its own lease");
    const renewed = JSON.parse(readFileSync(lease, "utf8")) as { expiresAt: number };
    assert.ok(renewed.expiresAt > first.expiresAt + 50_000);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(await acquireLease("B"), false, "the renewal outlived the original ttl");
    await releaseLease("A");

    writeFileSync(lease, JSON.stringify({ owner: "ghost", pid: 999_999_999, expiresAt: Date.now() + 60_000 }));
    assert.equal(await acquireLease("B"), true, "a lease held by a dead process is taken over");
    writeFileSync(lease, "garbage");
    assert.equal(await acquireLease("A"), true, "an unparseable lease is free");
    await releaseLease("A");
    assert.ok(!existsSync(`${lease}.lock`));
});

test("a damaged key fails closed instead of being replaced", () => {
    const damagedDir = mkdtempSync(join(tmpdir(), "safesign-automations-key-"));
    try {
        const damaged = join(damagedDir, "automations.key");
        writeFileSync(damaged, Buffer.alloc(16, 7), { mode: 0o600 });
        assert.throws(() => signAuthorization(auth(), damaged), /automations\.key is damaged \(expected 32 bytes\)/);
        assert.equal(readFileSync(damaged).length, 16, "the damaged key was left untouched");

        const fresh = join(damagedDir, "fresh.key");
        const mac = signAuthorization(auth(), fresh);
        assert.equal(readFileSync(fresh).length, 32);
        assert.equal(statSync(fresh).mode & 0o777, 0o600);
        assert.equal(signAuthorization(auth(), fresh), mac, "the created key is reused");
        assert.deepEqual(
            readdirSync(damagedDir).sort(),
            ["automations.key", "fresh.key"],
            "no temp files are left behind",
        );
    } finally {
        rmSync(damagedDir, { recursive: true, force: true });
    }
});
