import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { loadConfig } from "../../src/mcp/config.ts";
import { AccountStore, accountPaths } from "../../src/mcp/agent/accounts.ts";
import { COMMANDS, TOPICS, renderHelp } from "../../src/help.ts";

// Well-known public test phrase (Hardhat/Foundry): its first account is 0xf39F...2266.
const PHRASE = "test test test test test test test test test test test junk";
const PHRASE_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const OTHER_PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const REPLACEMENT_PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
// Test key #1 of that phrase and its address.
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const KEY_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const temp = mkdtempSync(join(tmpdir(), "pi-wallet-accounts-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function walletDir(name: string) {
    const dir = join(temp, name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "password"), "wallet-password-123\n", { mode: 0o600 });
    return dir;
}

function envFor(dir: string, extra: Record<string, string> = {}) {
    return {
        ...process.env,
        WALLET_DIR: dir,
        WALLET_PASSWORD_FILE: join(dir, "password"),
        WALLET_KEYSTORE_SCRYPT_N: "1024",
        WALLET_SHIELDED_BACKEND: "mock",
        WALLET_SIGNER_DIR: join(dir, "signer"),
        WALLET_SIGNER_CHAIN_ID: "11155111",
        WALLET_SIGNER_PASSPHRASE: "correct horse battery",
        WALLET_SIGNER_DEMO: "1",
        WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
        ...extra,
    };
}

function storeFor(dir: string) {
    const env = envFor(dir) as NodeJS.ProcessEnv;
    const config = loadConfig(env);
    return new AccountStore(config, accountPaths(config, env));
}

const cli = new URL("../../src/cli.ts", import.meta.url).pathname;
function run(dir: string, ...args: string[]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
        env: envFor(dir),
        encoding: "utf8",
        timeout: 30_000,
    });
    return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

function secretFile(dir: string, name: string, text: string, mode = 0o600) {
    const path = join(dir, name);
    writeFileSync(path, `${text}\n`, { mode });
    return path;
}

test("importPhrase adds another phrase-backed account without removing existing accounts", async () => {
    process.env.WALLET_KEYSTORE_SCRYPT_N = "1024";
    const dir = walletDir("phrase-unit");
    const store = storeFor(dir);
    const entry = await store.importPhrase(`  ${PHRASE.toUpperCase().replace(/ /g, "   ")}  `);
    assert.equal(entry.address, PHRASE_ADDRESS);
    assert.equal(store.selected()?.address, PHRASE_ADDRESS);
    assert.equal(await store.recoveryPhrase(), PHRASE);
    assert.equal(
        await store.privateKeyFor(PHRASE_ADDRESS),
        "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    );

    const second = await storeFor(dir).create("second");
    const added = await storeFor(dir).importPhrase(OTHER_PHRASE, { label: "metamask" });
    assert.equal(added.source, "phrase");
    assert.equal(added.keystore, join("phrases", `${added.address}.json`));
    assert.equal(storeFor(dir).selected()?.address, added.address);
    assert.deepEqual(
        storeFor(dir)
            .list()
            .map((account) => account.label),
        ["main", "second", "metamask"],
    );
    assert.equal(await storeFor(dir).recoveryPhrase(added.address), OTHER_PHRASE);
    assert.match(await storeFor(dir).privateKeyFor(added.address), /^0x[0-9a-f]{64}$/);
    assert.match(await storeFor(dir).privateKeyFor(second.address), /^0x[0-9a-f]{64}$/);
    assert.ok(
        !readFileSync(join(dir, added.keystore!), "utf8").includes(OTHER_PHRASE),
        "the additional phrase stays encrypted",
    );
    await assert.rejects(storeFor(dir).importPhrase(OTHER_PHRASE), /already one of this wallet's accounts/);

    // Explicit replacement still replaces only the primary HD family; additive
    // phrase-backed accounts remain available.
    const replaced = await storeFor(dir).importPhrase(REPLACEMENT_PHRASE, { replace: true });
    const after = storeFor(dir).list();
    assert.deepEqual(
        after.map((account) => account.address),
        [added.address, replaced.address],
    );
    assert.equal(await storeFor(dir).recoveryPhrase(added.address), OTHER_PHRASE);
    assert.ok(readdirSync(dir).some((name) => name.startsWith("keystore.json.replaced-")));
});

test("importPhrase and importKey reject malformed input", async () => {
    const store = storeFor(walletDir("malformed"));
    await assert.rejects(store.importPhrase("test test test"), /not a valid recovery phrase \(3 words/);
    await assert.rejects(store.importPhrase(PHRASE.replace("junk", "test")), /not a valid recovery phrase/); // bad checksum
    await assert.rejects(store.importKey("0x1234"), /not a private key/);
    await assert.rejects(store.importKey("0x" + "0".repeat(64)), /not a private key/);
    await assert.rejects(store.importKey(PHRASE), /not a private key/);
});

test("importKey encrypts the key, signs with it, and refuses duplicates", async () => {
    const dir = walletDir("key-unit");
    const store = storeFor(dir);
    const entry = await store.importKey(KEY.slice(2).toUpperCase(), { label: "backup" });
    assert.equal(entry.address, KEY_ADDRESS);
    assert.equal(entry.keystore, join("imported", `${KEY_ADDRESS}.json`));
    assert.equal(storeFor(dir).selected()?.address, KEY_ADDRESS);
    assert.equal(await storeFor(dir).privateKeyFor(KEY_ADDRESS), KEY);

    const onDisk = readFileSync(join(dir, "imported", `${KEY_ADDRESS}.json`), "utf8");
    assert.ok(!onDisk.toLowerCase().includes(KEY.slice(2)), "private key is not stored in plain text");
    assert.ok(!readFileSync(join(dir, "wallets.json"), "utf8").toLowerCase().includes(KEY.slice(2)));

    await assert.rejects(storeFor(dir).importKey(KEY), /already one of this wallet's accounts/);
});

test("a tampered keystore path in wallets.json cannot point outside imported/", async () => {
    const dir = walletDir("traversal");
    await storeFor(dir).importKey(KEY);
    const listPath = join(dir, "wallets.json");
    const list = JSON.parse(readFileSync(listPath, "utf8"));
    list.accounts[0].keystore = "../../etc/passwd";
    writeFileSync(listPath, JSON.stringify(list), { mode: 0o600 });
    await assert.rejects(storeFor(dir).privateKeyFor(KEY_ADDRESS), /outside/);
});

test("CLI: import puts one phrase into the public account and the shielded wallet", () => {
    const dir = walletDir("cli-both");
    const result = run(dir, "--json", "import", "--file", secretFile(dir, "phrase.txt", PHRASE));
    assert.equal(result.status, 0, result.stderr + result.stdout);
    const body = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    assert.equal(body.ok, true);
    assert.equal(body.public.address, PHRASE_ADDRESS);
    assert.match(body.shielded.railgunAddress, /^0zk1/);
    assert.match(body.note, /Restart Pi/);

    // A duplicate import keeps both sides and explains that the account exists.
    const again = run(dir, "--json", "import", "--file", join(dir, "phrase.txt"));
    assert.equal(again.status, 1);
    const second = JSON.parse(again.stdout.trim().split("\n").at(-1)!);
    assert.match(second.public.error, /already one of this wallet's accounts/);
    assert.match(second.shielded.error, /already exists/);
});

test("CLI: import-key, accounts list, and accounts select", () => {
    const dir = walletDir("cli-key");
    const imported = run(dir, "--json", "import-key", "--file", secretFile(dir, "key.txt", KEY), "--label", "backup");
    assert.equal(imported.status, 0, imported.stderr + imported.stdout);
    assert.equal(JSON.parse(imported.stdout.trim()).imported, KEY_ADDRESS);

    assert.equal(run(dir, "import", "--public", "--file", secretFile(dir, "phrase.txt", PHRASE)).status, 0);

    const listed = run(dir, "accounts");
    assert.equal(listed.status, 0);
    assert.match(listed.stdout, new RegExp(`\\* ${PHRASE_ADDRESS}  main  \\(recovery phrase #0\\)`));
    assert.match(listed.stdout, new RegExp(`  ${KEY_ADDRESS}  backup  \\(imported key\\)`));

    assert.equal(run(dir, "accounts", "select", KEY_ADDRESS).status, 0);
    assert.equal(storeFor(dir).selected()?.address, KEY_ADDRESS);
    assert.equal(run(dir, "accounts", "select", "0x" + "ab".repeat(20)).status, 2);
    assert.equal(run(dir, "accounts", "select", "nonsense").status, 2);
});

test("CLI refuses secrets on the command line, readable secret files, and bad input", () => {
    const dir = walletDir("cli-deny");
    const asArg = run(dir, "import-key", KEY);
    assert.equal(asArg.status, 2);
    assert.match(asArg.stdout, /shell history/);
    assert.equal(run(dir, "import", ...PHRASE.split(" ")).status, 2);

    const loose = run(dir, "import-key", "--file", secretFile(dir, "loose.txt", KEY, 0o644));
    assert.equal(loose.status, 2);
    assert.match(loose.stdout, /chmod 600/);

    const bad = run(dir, "import", "--public", "--file", secretFile(dir, "bad.txt", "not a phrase"));
    assert.equal(bad.status, 2);
    assert.match(bad.stdout, /not a valid recovery phrase/);
    assert.equal(run(dir, "import", "--public", "--shielded", "--file", join(dir, "bad.txt")).status, 2);
    assert.ok(!existsSync(join(dir, "keystore.json")));
});

test("help: overview, topics, commands, --help on every command, unknown input", () => {
    const dir = walletDir("cli-help");
    const overview = run(dir, "help");
    assert.equal(overview.status, 0);
    for (const topic of TOPICS) assert.match(overview.stdout, new RegExp(`\\b${topic.id}\\b`));
    assert.match(run(dir).stdout, /Wallet help/); // no command at all

    assert.match(run(dir, "help", "wallet").stdout, /import-key/);
    assert.match(run(dir, "import-key", "--help").stdout, /^Usage: pi-wallet import-key/);
    assert.match(run(dir, "accounts", "-h").stdout, /accounts \[list/);
    const unknown = run(dir, "help", "nope");
    assert.equal(unknown.status, 2);
    assert.match(unknown.stdout, /Topics: start/);

    // Every command named in the help has a detail page, and every page renders.
    for (const name of Object.keys(COMMANDS)) assert.equal(renderHelp(name).known, true, name);
    assert.equal(renderHelp("/pi").known, true);
    assert.match(renderHelp("all").text, /Ask the agent/);
    assert.match(renderHelp("settings").text, /WALLET_SIGNER_BROADCAST/);
});

test("help lists every CLI command, every Pi slash command, and every make target", () => {
    const root = new URL("../../../../", import.meta.url).pathname;
    const all = renderHelp("all").text;

    // CLI: every `case "x":` in runCommand's dispatch has a detail page and appears in a topic.
    const commands = readFileSync(join(root, "packages/wallet/src/cli/commands.ts"), "utf8");
    const dispatch = commands.slice(commands.indexOf("switch (command)"), commands.indexOf("default:"));
    const cliNames = [...dispatch.matchAll(/case "([a-z-]+)":/g)].map((match) => match[1]!);
    assert.ok(cliNames.length > 20, "dispatch parse");
    for (const name of cliNames) {
        assert.ok(COMMANDS[name], `COMMANDS is missing "${name}"`);
        if (name !== "help")
            assert.match(all, new RegExp(`(^|\\s|\\|)${name}(\\s|$)`, "m"), `no topic row for "${name}"`);
    }

    // Pi: every registerCommand("x") in the feature sources index.ts actually loads
    // is listed under the pi topic. A feature whose import is commented out there
    // registers nothing, so the guide must not advertise it.
    const pi = renderHelp("pi").text;
    const entry = readFileSync(join(root, "index.ts"), "utf8");
    const loaded = (dir: string) =>
        new RegExp(`^import \\w+ from "\\./packages/${dir.split("/")[0]}/`, "m").test(entry);
    const sources = ["policy-command.ts", "packages/wallet/networks-wallets-commands.ts"];
    const features = ["contactbook/src", "sandbox/src", "notifications/src", "decision-hook/src", "audit"].filter(
        loaded,
    );
    assert.ok(features.length >= 5, `loaded features parse: ${features.join(",")}`);
    for (const dir of features) {
        for (const file of readdirSync(join(root, "packages", dir)))
            if (file.endsWith(".ts")) sources.push(join("packages", dir, file));
    }
    const slash = new Set<string>();
    for (const file of sources) {
        for (const match of readFileSync(join(root, file), "utf8").matchAll(/registerCommand\(\s*"([a-z-]+)"/g))
            slash.add(match[1]!);
    }
    assert.ok(slash.size > 10, "slash parse");
    for (const name of slash) assert.match(pi, new RegExp(`/${name}\\b`), `the guide is missing /${name}`);

    // make: every public target in the Makefile is listed under the start topic.
    const start = renderHelp("start").text;
    const makefile = readFileSync(join(root, "Makefile"), "utf8");
    for (const [, target] of makefile.matchAll(/^([a-z][a-z-]*):/gm)) {
        if (target === "deps" || target === "test") continue; // internal / covered by `npm test`
        assert.match(start, new RegExp(`make ${target}\\b`), `help is missing make ${target}`);
    }
});

test("CLI: accounts remove requires the typed confirmation and refuses the signing account", () => {
    const dir = walletDir("remove-cli");
    const alpha = { address: "0x" + "11".repeat(20), label: "Alpha", source: "imported", createdAt: 1 };
    const beta = { address: "0x" + "22".repeat(20), label: "Beta", source: "imported", createdAt: 2 };
    writeFileSync(
        join(dir, "wallets.json"),
        `${JSON.stringify({ accounts: [alpha, beta], selected: alpha.address }, null, 2)}\n`,
        { mode: 0o600 },
    );

    const runWithInput = (input: string, ...args: string[]) => {
        const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
            env: envFor(dir) as NodeJS.ProcessEnv,
            input,
            encoding: "utf8",
            timeout: 30_000,
        });
        return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
    };
    const file = () =>
        JSON.parse(readFileSync(join(dir, "wallets.json"), "utf8")) as { accounts: unknown[]; selected: string };

    // The signing account is never removable.
    const signing = runWithInput("", "accounts", "remove", alpha.address);
    assert.notEqual(signing.status, 0);
    assert.match(signing.stderr + signing.stdout, /selected signing account/);

    // A wrong typed confirmation removes nothing.
    const declined = runWithInput("no\n", "accounts", "remove", beta.address);
    assert.notEqual(declined.status, 0);
    assert.match(declined.stderr + declined.stdout, /Confirmation did not match/);
    assert.equal(file().accounts.length, 2);

    // The right confirmation removes Beta; on-chain funds are untouched.
    const removed = runWithInput("remove\n", "accounts", "remove", beta.address);
    assert.equal(removed.status, 0, removed.stderr);
    assert.match(removed.stdout, /label: Beta/);
    assert.match(removed.stdout, /On-chain funds are unaffected/);
    const after = file();
    assert.equal(after.accounts.length, 1);
    assert.equal(after.selected, alpha.address, "the signing account stays selected");
});
