/**
 * The wallet question `make demo` asks before Pi opens (scripts/live/onboarding.ts):
 * create / import on the first run; continue, switch, add an account or import
 * a different wallet afterwards. Driven offline with a scripted prompter.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { AccountStore, accountPaths } from "../../src/mcp/agent/accounts.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { loadConfig as loadSignerConfig } from "../../src/shielded/config.ts";
import { approvalBridgeFile } from "../../src/bridge.ts";
import {
    MERCHANT_LABEL,
    confirmShieldedReplace,
    hdMain,
    lockHolder,
    onboard,
    type Prompter,
} from "../../scripts/live/onboarding.ts";

// Well-known public test phrases (Hardhat/Foundry, and the BIP-39 "abandon" vector).
const PHRASE = "test test test test test test test test test test test junk";
const PHRASE_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const OTHER = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const OTHER_ADDRESS = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";

process.env.WALLET_KEYSTORE_SCRYPT_N = "1024";
const temp = mkdtempSync(join(tmpdir(), "pi-wallet-onboarding-"));
after(() => rmSync(temp, { recursive: true, force: true }));

let counter = 0;
function setup() {
    const dir = join(temp, `w${counter++}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "password"), "wallet-password-123\n", { mode: 0o600 });
    const env = { WALLET_DIR: dir, WALLET_PASSWORD_FILE: join(dir, "password") } as NodeJS.ProcessEnv;
    const config = loadConfig(env);
    return { dir, signerDir: join(dir, "signer"), store: new AccountStore(config, accountPaths(config, env)) };
}

/** Answers in order; records everything said and asked. Running out of answers fails the test. */
function scripted(answers: string[]): Prompter & { out: string[]; secretsAsked: number } {
    const queue = [...answers];
    const io = {
        out: [] as string[],
        secretsAsked: 0,
        say(line: string) {
            io.out.push(line);
        },
        async ask(question: string) {
            io.out.push(question);
            if (!queue.length) throw new Error(`unexpected question: ${question}`);
            return queue.shift()!.trim();
        },
        async askSecret(question: string) {
            io.out.push(question);
            io.secretsAsked += 1;
            if (!queue.length) throw new Error(`unexpected secret question: ${question}`);
            return queue.shift()!;
        },
    };
    return io;
}

test("first run: Enter creates a new wallet and selects it", async () => {
    const { dir, signerDir, store } = setup();
    const io = scripted([""]);
    const outcome = await onboard({ store, walletDir: dir, signerDir, io });
    assert.deepEqual(outcome, { created: true, imported: false, replaced: false });
    const main = hdMain(store)!;
    assert.equal(main.label, "main");
    assert.equal(store.selected()?.address, main.address);
    assert.equal(
        JSON.parse(readFileSync(join(dir, "wallets.json"), "utf8")).selected,
        main.address,
        "the selection is saved",
    );
    assert.ok(
        io.out.some((line) => line.includes("Import an existing wallet")),
        "both choices are offered",
    );
    assert.ok(!existsSync(join(dir, "RECOVERY-PHRASE.txt")), "a generated phrase is not written down");
});

test("first run: import takes the phrase from hidden input, rejects a bad one, and confirms the address", async () => {
    const { dir, signerDir, store } = setup();
    // 2 = import; a bad phrase; then the real one (mixed case and spacing), confirmed with Enter.
    const io = scripted(["2", "not a recovery phrase", `  ${PHRASE.toUpperCase().replace(/ /g, "   ")} `, ""]);
    const outcome = await onboard({ store, walletDir: dir, signerDir, io });
    assert.deepEqual(outcome, { created: false, imported: true, replaced: false });
    assert.equal(io.secretsAsked, 2, "the phrase is only read with hidden input");
    assert.equal(store.selected()?.address, PHRASE_ADDRESS);
    assert.ok(io.out.some((line) => line.includes("not a valid recovery phrase")));
    assert.ok(
        io.out.some((line) => line.includes(`opens ${PHRASE_ADDRESS}`)),
        "the user sees which address the phrase opens",
    );
    assert.ok(!io.out.some((line) => line.includes("junk")), "the phrase is never echoed");
    assert.ok(!readFileSync(join(dir, "keystore.json"), "utf8").includes("junk"), "the keystore is encrypted");
    assert.ok(!existsSync(join(dir, "RECOVERY-PHRASE.txt")), "an imported phrase is not written down");
});

test("first run: declining the address or an empty phrase falls back to creating, never to a half wallet", async () => {
    const { dir, signerDir, store } = setup();
    const io = scripted(["2", PHRASE, "n", ""]);
    const outcome = await onboard({ store, walletDir: dir, signerDir, io });
    assert.equal(outcome.created, true);
    assert.notEqual(hdMain(store)!.address, PHRASE_ADDRESS);
});

test("first run: five invalid menu answers stop without writing anything", async () => {
    const { dir, signerDir, store } = setup();
    const io = scripted(["9", "x", "0", "-1", "1.5"]);
    await assert.rejects(onboard({ store, walletDir: dir, signerDir, io }), /no valid choice/);
    assert.equal(store.list().length, 0);
    assert.ok(!existsSync(join(dir, "keystore.json")));
});

test("existing wallet: Enter continues and changes nothing", async () => {
    const { dir, signerDir, store } = setup();
    await store.importPhrase(PHRASE, { label: "main" });
    const before = readFileSync(join(dir, "wallets.json"), "utf8");
    const io = scripted([""]);
    const outcome = await onboard({ store, walletDir: dir, signerDir, io });
    assert.deepEqual(outcome, { created: false, imported: false, replaced: false });
    assert.equal(readFileSync(join(dir, "wallets.json"), "utf8"), before);
    assert.ok(
        io.out.some((line) => line.includes(PHRASE_ADDRESS)),
        "the accounts are listed",
    );
    assert.ok(!io.out.some((line) => line.includes("Switch the signing account")), "no switch with a single account");
});

test("existing wallet: switch the signing account; the x402 merchant is listed but not offered", async () => {
    const { dir, signerDir, store } = setup();
    await store.importPhrase(PHRASE, { label: "main" });
    const merchant = await store.create(MERCHANT_LABEL);
    const savings = await store.create("savings");
    // 2 = switch; the list is [main, savings] (merchant excluded), so 2 = savings.
    const io = scripted(["2", "2"]);
    await onboard({ store, walletDir: dir, signerDir, io });
    assert.equal(store.selected()?.address, savings.address);
    const menu = io.out.slice(io.out.findIndex((line) => line.startsWith("Which account")) - 2);
    assert.ok(
        io.out.some((line) => line.includes(merchant.address)),
        "the merchant shows in the account list",
    );
    assert.ok(!menu.some((line) => line.includes(`${MERCHANT_LABEL} (`)), "but cannot be picked to sign");
});

test("existing wallet: create another account, optionally signing with it", async () => {
    const { dir, signerDir, store } = setup();
    await store.importPhrase(PHRASE, { label: "main" });
    // 2 = create (no switch option with one account); label; keep main signing.
    await onboard({ store, walletDir: dir, signerDir, io: scripted(["2", "trading", ""]) });
    assert.equal(store.list().length, 2);
    assert.equal(store.selected()?.address, PHRASE_ADDRESS);
    // Now with two accounts: 3 = create; default label; sign with it.
    await onboard({ store, walletDir: dir, signerDir, io: scripted(["3", "", "y"]) });
    const newest = store.list().at(-1)!;
    assert.equal(newest.index, 2);
    assert.equal(store.selected()?.address, newest.address);
});

test("existing wallet: import a different wallet needs the typed word; backups are kept, nothing deleted", async () => {
    const { dir, signerDir, store } = setup();
    await store.importPhrase(PHRASE, { label: "main" });
    await store.create(MERCHANT_LABEL);
    mkdirSync(signerDir, { mode: 0o700 });
    writeFileSync(join(signerDir, "signer.db"), "old shielded data");
    writeFileSync(join(dir, "RECOVERY-PHRASE.txt"), "old phrase\n", { mode: 0o600 });

    // 3 = import a different wallet (no switch option: the merchant is excluded); "yes" is not "replace".
    let outcome = await onboard({ store, walletDir: dir, signerDir, io: scripted(["3", "yes"]) });
    assert.equal(outcome.replaced, false);
    assert.equal(hdMain(store)!.address, PHRASE_ADDRESS, "kept without the typed word");

    // The same phrase again is a no-op.
    outcome = await onboard({ store, walletDir: dir, signerDir, io: scripted(["3", "replace", PHRASE, ""]) });
    assert.equal(outcome.replaced, false);
    assert.ok(existsSync(join(signerDir, "signer.db")));

    outcome = await onboard({
        store,
        walletDir: dir,
        signerDir,
        io: scripted(["3", "replace", OTHER, ""]),
        now: () => 42,
    });
    assert.deepEqual(outcome, { created: false, imported: true, replaced: true });
    assert.equal(store.selected()?.address, OTHER_ADDRESS);
    assert.equal(hdMain(store)!.address, OTHER_ADDRESS);
    assert.ok(
        !store.list().some((account) => account.label === MERCHANT_LABEL),
        "old-phrase accounts go with the old phrase",
    );
    assert.ok(!existsSync(signerDir), "the next step sets up a fresh shielded wallet");
    assert.equal(readFileSync(join(dir, "signer.replaced-42", "signer.db"), "utf8"), "old shielded data");
    assert.equal(readFileSync(join(dir, "RECOVERY-PHRASE.txt.replaced-42"), "utf8"), "old phrase\n");
    assert.ok(
        readdirSync(dir).some((name) => name.startsWith("keystore.json.replaced-")),
        "the old keystore is kept",
    );
});

test("import a different wallet is refused while Pi or pi-wallet holds the signer lock", async () => {
    const { dir, signerDir, store } = setup();
    await store.importPhrase(PHRASE, { label: "main" });
    mkdirSync(signerDir, { mode: 0o700 });
    // The test runner's parent is alive and is not this process.
    writeFileSync(join(signerDir, "wallet.lock"), JSON.stringify({ pid: process.ppid, command: "mcp", startedAt: 1 }));
    assert.equal(lockHolder(signerDir), process.ppid);
    // 3 = import a different wallet (one account: no switch option).
    await assert.rejects(onboard({ store, walletDir: dir, signerDir, io: scripted(["3"]) }), /Quit it/);
    assert.equal(hdMain(store)!.address, PHRASE_ADDRESS);
    assert.ok(existsSync(join(signerDir, "wallet.lock")));

    // A stale lock (dead pid) or a malformed one does not block.
    writeFileSync(join(signerDir, "wallet.lock"), JSON.stringify({ pid: 2 ** 22 + 12345 }));
    assert.equal(lockHolder(signerDir), undefined);
    writeFileSync(join(signerDir, "wallet.lock"), "{not json");
    assert.equal(lockHolder(signerDir), undefined);
});

test("shielded wallet of another phrase: moved aside only on yes, never while locked", async () => {
    const { signerDir } = setup();
    mkdirSync(signerDir, { mode: 0o700 });
    writeFileSync(join(signerDir, "signer.db"), "x");
    assert.equal(await confirmShieldedReplace(scripted([""]), signerDir, OTHER_ADDRESS, PHRASE_ADDRESS, 7), false);
    assert.ok(existsSync(signerDir));

    writeFileSync(join(signerDir, "wallet.lock"), JSON.stringify({ pid: process.ppid }));
    assert.equal(
        await confirmShieldedReplace(scripted([]), signerDir, OTHER_ADDRESS, PHRASE_ADDRESS, 7),
        false,
        "no question while locked",
    );
    rmSync(join(signerDir, "wallet.lock"));

    assert.equal(await confirmShieldedReplace(scripted(["y"]), signerDir, OTHER_ADDRESS, PHRASE_ADDRESS, 7), true);
    assert.ok(!existsSync(signerDir));
    assert.ok(existsSync(`${signerDir}.replaced-7`));
});

test("one wallet directory: the signer and approval bridge default to inside WALLET_DIR", () => {
    assert.equal(loadSignerConfig({ WALLET_DIR: "/w" }).dir, "/w/signer");
    assert.equal(loadSignerConfig({ WALLET_DIR: "/w", WALLET_SIGNER_DIR: "/s" }).dir, "/s");
    assert.match(loadSignerConfig({}).dir, /\/\.pi\/wallet\/signer$/);
    assert.equal(approvalBridgeFile({ WALLET_DIR: "/w" }), "/w/approval.json");
    assert.equal(approvalBridgeFile({ WALLET_DIR: "/w", WALLET_APPROVAL_BRIDGE: "/b.json" }), "/b.json");
    assert.match(approvalBridgeFile({}), /\/\.pi\/wallet\/approval\.json$/);
});
