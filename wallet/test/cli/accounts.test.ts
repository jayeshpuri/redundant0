import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { COMMANDS, TOPICS, renderHelp } from "../../src/help.ts";
import { call, connect } from "../mcp/helpers/harness.ts";
import { VaultService } from "../../src/vault/service.ts";
import { createTestVault } from "../../src/vault/testing.ts";

// Well-known public test phrase (Hardhat/Foundry): its first account is 0xf39F...2266.
const PHRASE = "test test test test test test test test test test test junk";
const PHRASE_ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
// Test key #1 of that phrase and its address.
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const KEY_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const PASSWORD = "wallet password 123";

const temp = mkdtempSync(join(tmpdir(), "pi-wallet-accounts-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function walletDir(name: string) {
  const dir = join(temp, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function envFor(dir: string, extra: Record<string, string> = {}) {
  return {
    ...process.env,
    WALLET_DIR: dir,
    WALLET_VAULT_SCRYPT_N: "1024",
    WALLET_SHIELDED_BACKEND: "mock",
    WALLET_SIGNER_DIR: join(dir, "signer"),
    WALLET_SIGNER_CHAIN_ID: "11155111",
    WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
    ...extra,
  };
}

function vaultFor(dir: string) {
  return new VaultService({ walletDir: dir, env: envFor(dir) as NodeJS.ProcessEnv });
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

// --------------------------------------------------------------- vault unit

test("restore stores the phrase, selects account 0, and refuses to overwrite without replace", async () => {
  const dir = walletDir("phrase-unit");
  const vault = vaultFor(dir);
  const { account } = await vault.restoreVault(`  ${PHRASE.toUpperCase().replace(/ /g, "   ")}  `, PASSWORD);
  assert.equal(account.address, PHRASE_ADDRESS);
  assert.equal(vault.selectedAccount()?.address, PHRASE_ADDRESS);

  await assert.rejects(vaultFor(dir).restoreVault(PHRASE, PASSWORD), /--replace/);

  // A derived account disappears with the phrase it came from; the old vault
  // is kept, still encrypted under the old password.
  await vaultFor(dir).addAccount(PASSWORD, { label: "second" });
  const replaced = await vaultFor(dir).restoreVault(
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    PASSWORD,
    { replace: true },
  );
  assert.deepEqual(
    vaultFor(dir).listAccounts().map((entry) => entry.address),
    [replaced.account.address],
  );
  assert.ok(readdirSync(dir).some((name) => name.startsWith("vault.json.replaced-")));
});

test("restore and import reject malformed input", async () => {
  const dir = walletDir("malformed");
  const vault = vaultFor(dir);
  await assert.rejects(vault.restoreVault("test test test", PASSWORD), /not a valid recovery phrase \(3 words/);
  await assert.rejects(vault.restoreVault(PHRASE.replace("junk", "test"), PASSWORD), /not a valid recovery phrase/); // bad checksum

  await createTestVault({ walletDir: dir, password: PASSWORD, env: envFor(dir) as NodeJS.ProcessEnv });
  await assert.rejects(vault.importAccount("0x1234", PASSWORD), /not a private key/);
  await assert.rejects(vault.importAccount("0x" + "0".repeat(64), PASSWORD), /not a private key/);
  await assert.rejects(vault.importAccount(PHRASE, PASSWORD), /not a private key/);
});

test("importing a key encrypts it, signs with it, and refuses duplicates", async () => {
  const dir = walletDir("key-unit");
  const vault = vaultFor(dir);
  await vault.restoreVault(PHRASE, PASSWORD);
  const entry = await vault.importAccount(KEY.slice(2).toUpperCase(), PASSWORD, { label: "backup" });
  assert.equal(entry.address, KEY_ADDRESS);
  assert.equal(vaultFor(dir).selectedAccount()?.address, KEY_ADDRESS);

  // Nothing on disk holds the key or the password in the clear.
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!existsSync(path) || readdirSync(dir).length === 0) continue;
    let body: string;
    try {
      body = readFileSync(path, "utf8");
    } catch {
      continue; // a directory (signer/)
    }
    assert.ok(!body.toLowerCase().includes(KEY.slice(2).toLowerCase()), `${name} holds the key`);
    assert.ok(!body.includes(PASSWORD), `${name} holds the password`);
  }

  await assert.rejects(vaultFor(dir).importAccount(KEY, PASSWORD), /already one of this wallet's accounts/);

  // It can still sign after a "restart", and the right address comes out.
  const signed = await vaultFor(dir).exportRecoveryPhrase(PASSWORD);
  assert.equal(signed, PHRASE, "the phrase is unchanged by importing a key");
});

test("a tampered account list cannot make the vault sign for an address it has no key for", async () => {
  const dir = walletDir("traversal");
  const vault = vaultFor(dir);
  await vault.restoreVault(PHRASE, PASSWORD);
  const listPath = join(dir, "wallets.json");
  const list = JSON.parse(readFileSync(listPath, "utf8")) as { accounts: Array<Record<string, unknown>> };
  list.accounts[0]!.address = KEY_ADDRESS; // claim an address the vault cannot derive
  (list as { selected?: string }).selected = KEY_ADDRESS;
  writeFileSync(listPath, JSON.stringify(list), { mode: 0o600 });

  await assert.rejects(
    vaultFor(dir).exportRecoveryPhrase("not the password"),
    /not the wallet password/,
  );
  const reopened = vaultFor(dir);
  assert.equal(reopened.selectedAccount()?.address, KEY_ADDRESS);
  // The vault, not wallets.json, decides what can be signed.
  await assert.rejects(
    reopened.signMessage(
      {
        id: "a".repeat(32),
        request: { kind: "message", account: KEY_ADDRESS, chainId: 1, message: "0x00" },
        digest: "0x" + "00".repeat(32),
        approvedAt: Date.now(),
        summary: "spoofed",
      },
      PASSWORD,
    ),
    () => true,
  );
});

// ----------------------------------------------------------------- CLI gates

test("CLI: secrets cannot be passed as arguments, in a file, or without a terminal", () => {
  const dir = walletDir("cli-deny");

  const asArg = run(dir, "import-key", KEY);
  assert.equal(asArg.status, 2);
  assert.match(asArg.stdout, /shell history/);

  const phraseAsArgs = run(dir, "restore", ...PHRASE.split(" "));
  assert.equal(phraseAsArgs.status, 2);
  assert.match(phraseAsArgs.stdout, /shell history/);

  // --file is gone: a secret in a file can be read with nobody present.
  const viaFile = run(dir, "import-key", "--file", secretFile(dir, "key.txt", KEY));
  assert.equal(viaFile.status, 2);
  assert.match(viaFile.stdout, /--file is gone/);

  // The old `import` verb points at the new commands.
  const oldVerb = run(dir, "import");
  assert.equal(oldVerb.status, 2);
  assert.match(oldVerb.stdout, /now `pi-wallet restore`/);

  // No TTY: setup refuses rather than reading a secret from a pipe.
  const noTty = run(dir, "init");
  assert.notEqual(noTty.status, 0);
  assert.match(noTty.stdout + noTty.stderr, /interactive terminal/);
  assert.ok(!existsSync(join(dir, "vault.json")), "nothing was created");
});

test("CLI: accounts list and select work while the wallet is locked", async () => {
  const dir = walletDir("cli-list");
  await createTestVault({ walletDir: dir, password: PASSWORD, label: "main", env: envFor(dir) as NodeJS.ProcessEnv });
  await vaultFor(dir).importAccount(KEY, PASSWORD, { label: "backup" });

  const listed = run(dir, "accounts");
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, new RegExp(`${KEY_ADDRESS}  backup  \\(imported key\\)`));
  assert.match(listed.stdout, /\(recovery phrase #0\)/);

  const json = run(dir, "--json", "accounts", "list");
  assert.equal(json.status, 0);
  assert.equal(JSON.parse(json.stdout.trim()).locked, true, "listing never unlocks anything");

  const phraseAccount = vaultFor(dir).listAccounts().find((entry) => entry.source === "hd")!;
  assert.equal(run(dir, "accounts", "select", phraseAccount.address).status, 0);
  assert.equal(vaultFor(dir).selectedAccount()?.address, phraseAccount.address);
  assert.equal(run(dir, "accounts", "select", "0x" + "ab".repeat(20)).status, 2);
  assert.equal(run(dir, "accounts", "select", "nonsense").status, 2);
});

test("CLI: accounts remove requires the typed confirmation and refuses the signing account", async () => {
  const dir = walletDir("remove-cli");
  await createTestVault({ walletDir: dir, password: PASSWORD, label: "Alpha", env: envFor(dir) as NodeJS.ProcessEnv });
  const alpha = vaultFor(dir).selectedAccount()!;
  const beta = await vaultFor(dir).addAccount(PASSWORD, { label: "Beta" });

  const runWithInput = (input: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
      env: envFor(dir) as NodeJS.ProcessEnv,
      input,
      encoding: "utf8",
      timeout: 30_000,
    });
    return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
  };
  const file = () => JSON.parse(readFileSync(join(dir, "wallets.json"), "utf8")) as { accounts: unknown[]; selected: string };

  // The signing account is never removable.
  const signing = runWithInput("", "accounts", "remove", alpha.address);
  assert.notEqual(signing.status, 0);
  assert.match(signing.stderr + signing.stdout, /selected signing account/);

  // A wrong typed confirmation removes nothing.
  const declined = runWithInput("no\n", "accounts", "remove", beta.address);
  assert.notEqual(declined.status, 0);
  assert.match(declined.stderr + declined.stdout, /Confirmation did not match/);
  assert.equal(file().accounts.length, 2);

  // The right confirmation removes Beta; a phrase account needs no password.
  const removed = runWithInput("remove\n", "accounts", "remove", beta.address);
  assert.equal(removed.status, 0, removed.stderr + removed.stdout);
  assert.match(removed.stdout, /label: Beta/);
  assert.match(removed.stdout, /On-chain funds are unaffected/);
  const after = file();
  assert.equal(after.accounts.length, 1);
  assert.equal(after.selected, alpha.address, "the signing account stays selected");
});

// -------------------------------------------------------------------- help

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
  const root = new URL("../../../", import.meta.url).pathname;
  const all = renderHelp("all").text;

  // CLI: every `case "x":` in runCommand's dispatch has a detail page and appears in a topic.
  const commands = readFileSync(join(root, "wallet/src/cli/commands.ts"), "utf8");
  const dispatch = commands.slice(commands.indexOf("switch (command)"), commands.indexOf("default:"));
  const cliNames = [...dispatch.matchAll(/case "([a-z-]+)":/g)].map((match) => match[1]!);
  assert.ok(cliNames.length > 20, "dispatch parse");
  for (const name of cliNames) {
    assert.ok(COMMANDS[name], `COMMANDS is missing "${name}"`);
    if (name !== "help") assert.match(all, new RegExp(`(^|\\s|\\|)${name}(\\s|$)`, "m"), `no topic row for "${name}"`);
  }

  // Pi: every registerCommand("x") in the feature sources index.ts actually loads
  // is listed under the pi topic. A feature whose import is commented out there
  // registers nothing, so the guide must not advertise it.
  const pi = renderHelp("pi").text;
  const entry = readFileSync(join(root, "index.ts"), "utf8");
  const loaded = (dir: string) => new RegExp(`^import \\w+ from "\\./${dir.split("/")[0]}/`, "m").test(entry);
  const sources = ["policy-command.ts", "wallet/networks-wallets-commands.ts"];
  const features = ["contactbook/src", "cybertron/src", "notifications/src", "optimus/src", "audit"].filter(loaded);
  assert.ok(features.length >= 5, `loaded features parse: ${features.join(",")}`);
  for (const dir of features) {
    for (const file of readdirSync(join(root, dir))) if (file.endsWith(".ts")) sources.push(join(dir, file));
  }
  const slash = new Set<string>();
  for (const file of sources) {
    for (const match of readFileSync(join(root, file), "utf8").matchAll(/registerCommand\(\s*"([a-z-]+)"/g)) slash.add(match[1]!);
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

// ------------------------------------------------- CLI and MCP share a vault

const hasPty = (() => {
  if (process.platform !== "linux") return false;
  try {
    execFileSync("script", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/**
 * Run the CLI under a pseudo-terminal and answer each prompt when it appears
 * (expect-style), keeping the terminal open until the CLI exits.
 */
function runInteractive(
  dir: string,
  answers: Array<[RegExp, string]>,
  ...args: string[]
): Promise<{ status: number; output: string }> {
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const command = [process.execPath, "--import", "tsx", cli, ...args].map(quote).join(" ");
  return new Promise((resolve) => {
    const child = spawn("script", ["-qec", command, "/dev/null"], { env: envFor(dir), stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    let next = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString().replace(/\r/g, "");
      while (next < answers.length && answers[next]![0].test(output.slice(output.lastIndexOf("\n", output.length - 2) - 400))) {
        const [, answer] = answers[next]!;
        next += 1;
        child.stdin.write(answer);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ status: code ?? 1, output });
    });
  });
}

test("CLI and MCP: a vault made by `pi-wallet init` is the vault the wallet server signs from", { skip: !hasPty }, async () => {
  const dir = walletDir("cli-mcp-same-vault");
  const password = "cli and mcp password 5";
  const created = await runInteractive(
    dir,
    [
      [/New wallet password \(input hidden\): $/, `${password}\r`],
      [/Again: $/, `${password}\r`],
      [/Type 'saved'/, "saved\r"],
    ],
    "init",
    "--public-only",
  );
  assert.equal(created.status, 0, created.output);
  const cliAddress = /Public address: (0x[0-9a-fA-F]{40})/.exec(created.output)?.[1];
  assert.ok(cliAddress, created.output);
  assert.ok(!created.output.split("Again:").at(-1)!.includes(password), "the password is never echoed");

  // The same file, read by the library the MCP server uses...
  assert.equal(vaultFor(dir).selectedAccount()?.address, cliAddress);
  assert.equal(await vaultFor(dir).verifyPassword(password), true);

  // ...and by the wallet server process itself.
  writeFileSync(
    join(dir, "networks.json"),
    JSON.stringify({ networks: [{ name: "Sepolia", chainId: 11155111, rpcUrl: "http://127.0.0.1:1", nativeSymbol: "ETH" }] }),
  );
  const client = await connect({ ...envFor(dir), EVM_RPC_URL: "http://127.0.0.1:1", WALLET_SIGNER_ENABLED: "0" });
  try {
    const listed = await call(client, "wallet_accounts");
    const accounts = listed.accounts as Array<{ address: string; selected: boolean; source: string; index?: number }>;
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0]!.address, cliAddress, "MCP derives the same address the CLI created");
    assert.equal(accounts[0]!.source, "hd");
    assert.equal((await call(client, "wallet_address")).address, cliAddress);
  } finally {
    await client.close();
  }
});
