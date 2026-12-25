import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { tryContactLock } from "../src/file-lock.ts";

test("concurrent processes recover one dead owner and preserve every update", async () => {
    const dir = mkdtempSync(join(tmpdir(), "contact-lock-race-"));
    const path = join(dir, "contacts.lock");
    const counter = join(dir, "count");
    const dead = spawnSync(process.execPath, ["-e", ""]);
    writeFileSync(path, `${dead.pid} 1\n`);
    writeFileSync(counter, "0");
    const code = `
        import { tryContactLock } from ${JSON.stringify(new URL("../src/file-lock.ts", import.meta.url).href)};
        import { readFileSync, writeFileSync } from "node:fs";
        const pause = () => new Promise(r => setTimeout(r, 5));
        for (let n = 0; n < 10; n++) {
            let release;
            const deadline = Date.now() + 10000;
            while (!(release = tryContactLock(${JSON.stringify(path)}))) {
                if (Date.now() > deadline) throw new Error("acquire timeout");
                await pause();
            }
            const value = Number(readFileSync(${JSON.stringify(counter)}, "utf8"));
            await pause();
            writeFileSync(${JSON.stringify(counter)}, String(value + 1));
            while (!release()) await pause();
        }
    `;
    try {
        await Promise.all(
            Array.from(
                { length: 4 },
                () =>
                    new Promise<void>((resolve, reject) => {
                        const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code]);
                        let stderr = "";
                        child.stderr.on("data", (chunk) => (stderr += chunk));
                        child.on("error", reject);
                        child.on("exit", (status) => (status === 0 ? resolve() : reject(new Error(stderr))));
                    }),
            ),
        );
        assert.equal(readFileSync(counter, "utf8"), "40");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("former holder cannot remove successor; competing recoverers serialize", () => {
    const dir = mkdtempSync(join(tmpdir(), "contact-lock-"));
    const path = join(dir, "contacts.lock");
    try {
        const first = tryContactLock(path)!;
        assert.equal(typeof first, "function");
        assert.equal(tryContactLock(path), undefined);
        assert.equal(first(), true);
        const second = tryContactLock(path)!;
        const owner = readFileSync(path, "utf8");
        assert.equal(first(), true);
        assert.equal(readFileSync(path, "utf8"), owner);
        mkdirSync(`${path}.recovery`);
        assert.equal(second(), false);
        assert.equal(tryContactLock(path), undefined);
        rmdirSync(`${path}.recovery`);
        assert.equal(second(), true);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("age alone never steals a live owner; malformed owners fail closed", () => {
    const dir = mkdtempSync(join(tmpdir(), "contact-lock-"));
    const path = join(dir, "contacts.lock");
    try {
        for (const owner of [`${process.pid} 1\n`, "invalid", "0 1\n", "-1 1\n"]) {
            writeFileSync(path, owner);
            assert.equal(tryContactLock(path), undefined);
            assert.equal(readFileSync(path, "utf8"), owner);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
