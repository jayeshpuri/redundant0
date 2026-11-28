import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { SignerConfig } from "../../src/shielded/config.ts";
import { Keystore } from "../../src/shielded/keystore.ts";
import { PolicyEngine } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { MockBackend } from "../../src/shielded/wallet/mock.ts";
import { createTestVault, testShieldedSecret } from "../../src/vault/testing.ts";

const PASS = "correct horse battery";
const temp = mkdtempSync(join(tmpdir(), "pi-wallet-cli-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const cfg: SignerConfig = {
  dir: temp,
  chainId: 11155111,
  idleLockMs: 0,
  approvalTimeoutMs: 60_000,
  rpcUrls: ["http://127.0.0.1:1"],
  poiNodes: [],
  poiMode: "off",
  broadcastMode: "public_wallet",
  wakuFeeSigners: [],
  confirmations: 1,
  receiptTimeoutMs: 1_000,
  torMode: "docker",
  torSocks: "127.0.0.1:1",
  torBreakglass: false,
  release: false,
  railgunDebug: false,
};

const walletDir = join(temp, "wallet");
const env = {
  ...process.env,
  // Never the real ~/.pi/wallet: the CLI unlocks the signer through this vault.
  WALLET_DIR: walletDir,
  WALLET_VAULT_SCRYPT_N: "1024",
  WALLET_SHIELDED_BACKEND: "mock",
  WALLET_SIGNER_DIR: temp,
  WALLET_SIGNER_CHAIN_ID: "11155111",
  WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
};

/**
 * The passphrase is only ever read from a terminal now, masked. To exercise
 * that real path, run the CLI under a pseudo-terminal (util-linux `script`)
 * and type into it. Linux only; elsewhere these cases are skipped.
 */
const hasPty = (() => {
  if (process.platform !== "linux") return false;
  try {
    execFileSync("script", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function runWithTty(typed: string, ...args: string[]) {
  const command = [process.execPath, "--import", "tsx", cli, ...args].map(shellQuote).join(" ");
  const result = spawnSync("script", ["-qec", command, "/dev/null"], {
    env,
    input: typed,
    encoding: "utf8",
    timeout: 30_000,
  });
  const stdout = (result.stdout ?? "").replace(/\r/g, "");
  const lines = stdout.trim().split("\n");
  // The input is written before the CLI switches the terminal to raw mode, so
  // the pty's own line discipline may echo it ahead of the prompt. Everything
  // from the wallet's prompt onwards is the wallet's own output: that is the
  // part that must never contain the secret.
  const prompt = stdout.indexOf("Wallet password:");
  const afterPrompt = prompt === -1 ? stdout : stdout.slice(prompt);
  return { status: result.status ?? 1, stdout, afterPrompt, last: lines.at(-1) ?? "" };
}

const cli = new URL("../../src/cli.ts", import.meta.url).pathname;

/**
 * A vault (wallet password PASS) plus a shielded signer encrypted under the
 * vault's shielded secret: exactly what `pi-wallet init` builds.
 */
async function seed(): Promise<void> {
  const store = new Store(temp);
  if (store.getMeta("walletId")) return;
  const vaultEnv = env as NodeJS.ProcessEnv;
  await createTestVault({ walletDir, password: PASS, env: vaultEnv });
  const secret = await testShieldedSecret({ walletDir, password: PASS, env: vaultEnv });
  const keys = new Keystore(store, 0);
  const signer = new Signer(cfg, store, keys, new PolicyEngine(store, keys), new MockBackend());
  await signer.createWallet(secret);
  signer.lock();
}

function run(...args: string[]) {
  return runWithEnv(env, ...args);
}

function runWithEnv(cliEnv: NodeJS.ProcessEnv, ...args: string[]) {
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    env: cliEnv,
    encoding: "utf8",
    timeout: 20_000,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

test("the CLI refuses an unattended passphrase and fails closed without a terminal", async () => {
  await seed();
  // A passphrase in the environment or a file is refused outright.
  for (const extra of [{ WALLET_SIGNER_PASSPHRASE: PASS }, { WALLET_SIGNER_PASSPHRASE_FILE: join(temp, "nope") }]) {
    const refused = runWithEnv({ ...env, ...extra }, "whoami", "--json");
    assert.equal(refused.status, 2, refused.stdout + refused.stderr);
    assert.match(refused.stdout, /no longer read/);
    assert.doesNotMatch(refused.stdout + refused.stderr, new RegExp(PASS));
  }
  // No terminal: nothing to type into, so nothing is unlocked.
  const noTty = run("whoami", "--json");
  assert.notEqual(noTty.status, 0, "a locked signer must not open without a passphrase");
  assert.match(noTty.stdout + noTty.stderr, /interactive terminal/);
});

test("status works locked; whoami and balance ask for the wallet password on the terminal", { skip: !hasPty }, async () => {
  await seed();

  const status = run("status", "--json");
  assert.equal(status.status, 0, status.stderr);
  const parsed = JSON.parse(status.stdout) as { hasWallet: boolean };
  assert.equal(parsed.hasWallet, true);

  const who = runWithTty(`${PASS}\r`, "whoami", "--json");
  assert.equal(who.status, 0, who.stdout);
  assert.match(who.stdout, /Wallet password: \*+/, "the prompt masks what is typed");
  assert.doesNotMatch(who.afterPrompt, new RegExp(PASS), "the passphrase is never echoed");
  const info = JSON.parse(who.last) as { publicAddress: string; railgunAddress: string };
  assert.match(info.publicAddress, /^0x[0-9a-f]{40}$/i);
  assert.match(info.railgunAddress, /^0zk1/);

  const balance = runWithTty(`${PASS}\r`, "balance", "--json");
  assert.equal(balance.status, 0, balance.stdout);
  const balances = JSON.parse(balance.last) as { balances: Array<{ symbol: string }> };
  assert.ok(balances.balances.some((b) => b.symbol === "USDC"));

  const onlyUsdc = runWithTty(`${PASS}\r`, "balance", "--token", "USDC", "--json");
  assert.equal(onlyUsdc.status, 0, onlyUsdc.stdout);
  const filtered = JSON.parse(onlyUsdc.last) as { balances: Array<{ symbol: string }> };
  assert.deepEqual(filtered.balances.map((b) => b.symbol), ["USDC"]);

  const wrong = runWithTty("zzqqx wrong 913\r", "whoami", "--json");
  assert.equal(wrong.status, 3, "a wrong passphrase is a locked exit");
  assert.doesNotMatch(wrong.afterPrompt, /zzqqx wrong 913/);
});

test("CLI lock, tor failure, and unknown commands use stable exit codes", async () => {
  await seed();

  const tor = run("tor", "status", "--json");
  assert.equal(tor.status, 5, tor.stderr);

  writeFileSync(
    join(temp, "wallet.lock"),
    JSON.stringify({ pid: process.pid, command: "test", startedAt: Date.now() }),
    { mode: 0o600 },
  );
  const locked = run("balance", "--json");
  assert.equal(locked.status, 8, locked.stderr);
  rmSync(join(temp, "wallet.lock"), { force: true });

  const unknown = run("nope", "--json");
  assert.equal(unknown.status, 2, unknown.stderr);
});

test("top-level --help/-h and shell --help print help without opening the wallet", () => {
  const overview = run("help");
  assert.equal(overview.status, 0, overview.stderr);
  for (const flag of ["--help", "-h"]) {
    const result = run(flag);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, overview.stdout);
  }
  const bare = run();
  assert.equal(bare.status, 0, bare.stderr);
  assert.equal(bare.stdout, overview.stdout);

  // Tor is unreachable in this env, so opening the shell would fail with exit 1.
  const shell = run("shell", "--help");
  assert.equal(shell.status, 0, shell.stderr);
  assert.match(shell.stdout, /pi-wallet shell/);
  assert.doesNotMatch(shell.stdout + shell.stderr, /Tor is not ready/);
});


test("the MCP server holds the wallet lock against the CLI", async () => {
  const server = spawn(
    process.execPath,
    [new URL("../../src/mcp/server.ts", import.meta.url).pathname],
    {
      env: { ...env, WALLET_SIGNER_ENABLED: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  try {
    const lock = join(temp, "wallet.lock");
    for (let i = 0; i < 50 && !existsSync(lock); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(existsSync(lock), true, "server did not take the lock");
    const blocked = run("balance", "--json");
    assert.equal(blocked.status, 8, blocked.stderr);
  } finally {
    server.kill("SIGTERM");
    await new Promise<void>((resolve) => server.once("exit", () => resolve()));
    rmSync(join(temp, "wallet.lock"), { force: true });
  }
});


test("CLI refuses init --json and export mnemonic --json", async () => {
  await seed();
  const init = run("init", "--json");
  assert.equal(init.status, 2, init.stderr);
  const exported = run("export", "mnemonic", "--json");
  assert.equal(exported.status, 2, exported.stderr);
});

test("CLI returns exit 4 for a policy denial without an approval prompt", { skip: !hasPty }, async () => {
  await seed();
  // The passphrase unlocks the signer; the policy then refuses before any
  // approval is asked for.
  const denied = runWithTty(`${PASS}\r`,
    "send",
    "--to",
    "0zk1" + "c".repeat(120),
    "--token",
    "USDC",
    "--amount",
    "1000",
    "--json",
  );
  assert.equal(denied.status, 4, denied.stdout);
  assert.match(denied.stdout, /per_tx_cap/);
});

test("mcp --dir locks the directory it will open", async () => {
  const alt = mkdtempSync(join(tmpdir(), "pi-wallet-dir-"));
  const child = spawn(process.execPath, ["--import", "tsx", cli, "--dir", alt, "mcp"], {
    env: { ...env, WALLET_SIGNER_ENABLED: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const lock = join(alt, "wallet.lock");
    for (let i = 0; i < 50 && !existsSync(lock); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(existsSync(lock), true, "mcp --dir did not lock the target directory");
  } finally {
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    rmSync(alt, { recursive: true, force: true });
  }
});


test("CLI returns pending JSON and can decline that draft with exit 6", { skip: !hasPty }, async () => {
  await seed();
  const pending = runWithTty(`${PASS}\r`,
    "send",
    "--to",
    "0zk1" + "d".repeat(120),
    "--token",
    "USDC",
    "--amount",
    "5",
    "--json",
  );
  assert.equal(pending.status, 0, pending.stdout);
  const reply = JSON.parse(pending.last) as { id?: string; status?: string; note?: string };
  assert.equal(reply.status, "pending_approval");
  assert.match(reply.note ?? "", /drafts approve/);
  assert.ok(reply.id);

  const declined = runWithTty(`${PASS}\r`, "drafts", "decline", reply.id!, "--json");
  assert.equal(declined.status, 6, declined.stdout);
});
