/**
 * The wallet password at signing time (packages/wallet/src/mcp/unlock.ts): the user's
 * own password is asked for each signature, retried on a wrong entry, refused
 * on cancel, and never written to disk. Offline: a scripted prompt stands in
 * for Pi's masked card.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Wallet } from "ethers";

import { validPasswordCard } from "../../password-prompt.ts";
import { AccountStore, accountPaths, verifyWalletPassword } from "../../src/mcp/agent/accounts.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import {
    keyUnlocker,
    PASSWORD_ATTEMPTS,
    withPassword,
    WalletLockedError,
    type PasswordRequest,
} from "../../src/mcp/unlock.ts";
import { TEST_KEY_0 } from "./helpers/harness.ts";

process.env.WALLET_KEYSTORE_SCRYPT_N = "1024";
const PASSWORD = "my own wallet password";
const dirs: string[] = [];
after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function walletDir() {
    const dir = mkdtempSync(join(tmpdir(), "unlock-"));
    dirs.push(dir);
    const env = { WALLET_DIR: dir, WALLET_APPROVAL_TIMEOUT_MS: "5000" } as NodeJS.ProcessEnv;
    return { dir, config: loadConfig(env), env };
}

/** A prompt that answers from `answers` and records every card it was shown. */
function scripted(answers: Array<string | undefined>) {
    const seen: PasswordRequest[] = [];
    const prompt = async (request: PasswordRequest) => {
        seen.push(request);
        return answers.shift();
    };
    return { prompt, seen };
}

test("withPassword: right password runs once; a wrong one asks again with an error line", async () => {
    const { prompt, seen } = scripted(["nope", PASSWORD]);
    const result = await withPassword(
        prompt,
        { title: "Wallet password", lines: ["Send 1 USDC"], timeoutMs: 1000 },
        async (password) => {
            if (password !== PASSWORD) throw new Error("incorrect password");
            return "signed";
        },
    );
    assert.equal(result, "signed");
    assert.equal(seen.length, 2);
    assert.equal(seen[0]!.error, undefined);
    assert.match(String(seen[1]!.error), /Wrong password. 2 tries left/);
});

test("withPassword: cancel stops at once; three wrong passwords refuse; other errors are not retried", async () => {
    const cancel = scripted([undefined]);
    await assert.rejects(
        withPassword(cancel.prompt, { title: "t", lines: [], timeoutMs: 1000 }, async () => "never"),
        (error: unknown) => error instanceof WalletLockedError && error.code === "password_cancelled",
    );
    const wrong = scripted(["a", "b", "c", "d"]);
    await assert.rejects(
        withPassword(wrong.prompt, { title: "t", lines: [], timeoutMs: 1000 }, async () => {
            throw new Error("incorrect password");
        }),
        (error: unknown) => error instanceof WalletLockedError && error.code === "wrong_password",
    );
    assert.equal(wrong.seen.length, PASSWORD_ATTEMPTS);
    const broken = scripted(["a", "b"]);
    await assert.rejects(
        withPassword(broken.prompt, { title: "t", lines: [], timeoutMs: 1000 }, async () => {
            throw new Error("keystore file is corrupt");
        }),
        /corrupt/,
    );
    assert.equal(broken.seen.length, 1);
});

test("keyUnlocker: an HD account asks for the password each signature and decrypts the right key", async () => {
    const { dir, config } = walletDir();
    const store = new AccountStore(config, accountPaths(config, {}), { password: PASSWORD });
    const entry = await store.create("main");
    const { prompt, seen } = scripted([PASSWORD, "wrong one", PASSWORD]);
    const unlock = keyUnlocker(config, prompt);
    const first = await unlock(entry.address, ["Send 0.01 USDC to 0xabc"]);
    assert.equal(new Wallet(first).address, entry.address);
    assert.ok(seen[0]!.lines.includes("Send 0.01 USDC to 0xabc"));
    assert.ok(seen[0]!.lines.some((line) => line.includes(entry.address)));
    // Not cached: the next signature asks again.
    const second = await unlock(entry.address, ["Sign a message"]);
    assert.equal(new Wallet(second).address, entry.address);
    assert.equal(seen.length, 3);
    // Nothing on disk holds the password.
    for (const name of readdirSync(dir)) {
        assert.ok(!/password|passphrase/i.test(name), name);
    }
    assert.ok(!readFileSync(join(dir, "keystore.json"), "utf8").includes(PASSWORD));
    assert.equal(await verifyWalletPassword(config, PASSWORD), true);
    assert.equal(await verifyWalletPassword(config, "not it at all"), false);
});

test("keyUnlocker: cancel refuses; the legacy plain key file signs without a prompt; unknown accounts are refused", async () => {
    const { config } = walletDir();
    const store = new AccountStore(config, accountPaths(config, {}), { password: PASSWORD });
    const entry = await store.create("main");
    const cancel = scripted([undefined]);
    await assert.rejects(keyUnlocker(config, cancel.prompt)(entry.address, ["x"]), /cancelled. Nothing was signed/);

    const plain = walletDir();
    mkdirSync(plain.dir, { recursive: true });
    writeFileSync(plain.config.keyFile, `${TEST_KEY_0}\n`, { mode: 0o600 });
    const none = scripted([]);
    const key = await keyUnlocker(plain.config, none.prompt)(new Wallet(TEST_KEY_0).address, ["x"]);
    assert.equal(new Wallet(key).address, new Wallet(TEST_KEY_0).address);
    assert.equal(none.seen.length, 0);
    await assert.rejects(
        keyUnlocker(plain.config, none.prompt)(Wallet.createRandom().address, ["x"]),
        /not one of this wallet's accounts/,
    );
});

test("password card validation: bounded title and lines, malformed bodies refused", () => {
    assert.equal(validPasswordCard({ title: "Wallet password", lines: ["Send 1 USDC"] }), true);
    assert.equal(validPasswordCard({ title: "Wallet password", lines: [], error: "Wrong password." }), true);
    assert.equal(validPasswordCard({ title: "", lines: [] }), false);
    assert.equal(validPasswordCard({ title: "x".repeat(81), lines: [] }), false);
    assert.equal(validPasswordCard({ title: "t", lines: Array(11).fill("l") }), false);
    assert.equal(validPasswordCard({ title: "t", lines: ["l".repeat(301)] }), false);
    assert.equal(validPasswordCard({ title: "t", lines: [1] }), false);
    assert.equal(validPasswordCard({ title: "t", lines: [], error: 5 }), false);
    assert.equal(validPasswordCard(null), false);
});
