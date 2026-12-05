import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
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
    wakuDirect: false,
    confirmations: 1,
    receiptTimeoutMs: 1_000,
    torMode: "docker",
    torSocks: "127.0.0.1:1",
    torBreakglass: false,
    release: false,
    railgunDebug: false,
};

const env = {
    ...process.env,
    WALLET_DIR: temp,
    WALLET_SHIELDED_BACKEND: "mock",
    WALLET_SIGNER_DIR: temp,
    WALLET_SIGNER_CHAIN_ID: "11155111",
    WALLET_SIGNER_PASSPHRASE: PASS,
    WALLET_SIGNER_DEMO: "1",
    WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
};

const cli = new URL("../../src/cli.ts", import.meta.url).pathname;

async function seed(): Promise<void> {
    const store = new Store(temp);
    if (store.getMeta("walletId")) return;
    const keys = new Keystore(store, 0);
    const signer = new Signer(cfg, store, keys, new PolicyEngine(store, keys), new MockBackend());
    await signer.createWallet(PASS);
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

test("the CLI restores and unlocks a demo signer using the configured passphrase file", () => {
    const dir = mkdtempSync(join(temp, "setup-"));
    const passphraseFile = join(dir, "passphrase");
    const recoveryFile = join(dir, "recovery");
    const badFile = join(dir, "bad-passphrase");
    writeFileSync(passphraseFile, PASS + "\n", { mode: 0o600 });
    writeFileSync(recoveryFile, "test test test test test test test test test test test junk\n", { mode: 0o600 });
    writeFileSync(badFile, PASS, { mode: 0o644 });
    const demoEnv = {
        ...env,
        WALLET_SIGNER_PASSPHRASE: "stale inline passphrase",
        WALLET_SIGNER_PASSPHRASE_FILE: passphraseFile,
    };
    const restored = runWithEnv(demoEnv, "--dir", dir, "import", "--shielded", "--file", recoveryFile, "--json");
    assert.equal(restored.status, 0, restored.stdout + restored.stderr);
    assert.match(JSON.parse(restored.stdout).shielded.railgunAddress, /^0zk1/);
    const unlocked = runWithEnv(demoEnv, "--dir", dir, "whoami", "--json");
    assert.equal(unlocked.status, 0, unlocked.stdout + unlocked.stderr);
    assert.doesNotMatch(unlocked.stdout + unlocked.stderr, new RegExp(PASS));

    const production = runWithEnv({ ...demoEnv, WALLET_SIGNER_DEMO: "0" }, "--dir", dir, "whoami", "--json");
    assert.notEqual(production.status, 0, "a non-demo signer must ask for a passphrase");
    if (process.platform !== "win32") {
        const permissions = runWithEnv(
            { ...demoEnv, WALLET_SIGNER_PASSPHRASE_FILE: badFile },
            "--dir",
            dir,
            "whoami",
            "--json",
        );
        assert.equal(permissions.status, 2);
        assert.match(permissions.stdout, /private regular file/);
    }
});

test("CLI status/whoami/balance work with the mock backend", async () => {
    await seed();

    const status = run("status", "--json");
    assert.equal(status.status, 0, status.stderr);
    const parsed = JSON.parse(status.stdout) as { hasWallet: boolean };
    assert.equal(parsed.hasWallet, true);

    const who = run("whoami", "--json");
    assert.equal(who.status, 0, who.stderr);
    const info = JSON.parse(who.stdout) as { publicAddress: string; railgunAddress: string };
    assert.match(info.publicAddress, /^0x[0-9a-f]{40}$/i);
    assert.match(info.railgunAddress, /^0zk1/);

    const balance = run("balance", "--json");
    assert.equal(balance.status, 0, balance.stderr);
    const balances = JSON.parse(balance.stdout) as { balances: Array<{ symbol: string }> };
    assert.ok(balances.balances.some((b) => b.symbol === "USDC"));

    const onlyUsdc = run("balance", "--token", "USDC", "--json");
    assert.equal(onlyUsdc.status, 0, onlyUsdc.stderr);
    const filtered = JSON.parse(onlyUsdc.stdout) as { balances: Array<{ symbol: string }> };
    assert.deepEqual(
        filtered.balances.map((b) => b.symbol),
        ["USDC"],
    );
});

test("CLI lock and unknown commands use stable exit codes", async () => {
    await seed();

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

test("CLI persists Tor on/off and reports unavailable transport", () => {
    const off = run("tor", "off", "--json");
    assert.equal(off.status, 0, off.stdout + off.stderr);
    assert.equal(JSON.parse(off.stdout).enabled, false);
    const offStatus = run("tor", "status", "--json");
    assert.equal(offStatus.status, 0, offStatus.stdout + offStatus.stderr);
    assert.equal(JSON.parse(offStatus.stdout).enabled, false);

    const on = run("tor", "on", "--json");
    assert.equal(on.status, 0, on.stdout + on.stderr);
    assert.equal(JSON.parse(on.stdout).restartRequired, true);
    const onStatus = run("tor", "status", "--json");
    assert.equal(onStatus.status, 5, onStatus.stdout + onStatus.stderr);
    assert.equal(JSON.parse(onStatus.stdout).enabled, true);

    const reset = run("tor", "off", "--json");
    assert.equal(reset.status, 0, reset.stdout + reset.stderr);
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
    const server = spawn(process.execPath, [new URL("../../src/mcp/server.ts", import.meta.url).pathname], {
        env: { ...env, WALLET_SIGNER_ENABLED: "1" },
        stdio: ["pipe", "pipe", "pipe"],
    });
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

test("CLI returns exit 4 for a policy denial without prompting", async () => {
    await seed();
    const denied = run("send", "--to", "0zk1" + "c".repeat(120), "--token", "USDC", "--amount", "1000", "--json");
    assert.equal(denied.status, 4, denied.stderr);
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

test("CLI returns pending JSON and can decline that draft with exit 6", async () => {
    await seed();
    const pending = run("send", "--to", "0zk1" + "d".repeat(120), "--token", "USDC", "--amount", "5", "--json");
    assert.equal(pending.status, 0, pending.stderr);
    const reply = JSON.parse(pending.stdout) as { id?: string; status?: string; note?: string };
    assert.equal(reply.status, "pending_approval");
    assert.match(reply.note ?? "", /drafts approve/);
    assert.ok(reply.id);

    const declined = run("drafts", "decline", reply.id!, "--json");
    assert.equal(declined.status, 6, declined.stderr);
});

test("CLI policy set rejects malformed values before prompting or changing anything", async () => {
    await seed();
    const before = JSON.parse(run("policy", "--json").stdout);
    for (const args of [
        ["--max-fee-bps", "10001"],
        ["--max-fee-bps", "1.5"],
        ["--sends-per-hour", "0"],
        ["--per-tx", "2"], // token caps need --token
        ["--token", "WETH", "--per-tx", "-1"],
        [], // nothing to change
    ]) {
        const r = run("policy", "set", ...args, "--json");
        assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
        assert.doesNotMatch(
            r.stdout,
            /interactive terminal/,
            `${args.join(" ")} must fail validation, not the TTY check`,
        );
    }
    assert.deepEqual(JSON.parse(run("policy", "--json").stdout), before);
});
