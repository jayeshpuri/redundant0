import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { loadConfig, readPrivateKey } from "../../src/mcp/config.ts";

const temp = mkdtempSync(join(tmpdir(), "wallet-mcp-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("config defaults and environment overrides", () => {
    const defaults = loadConfig({});
    assert.equal(defaults.chainId, 11155111);
    assert.equal(defaults.maxEthPerTx, "1");
    assert.equal(defaults.approvalMode, "auto");
    assert.equal(defaults.draftTtlMs, defaults.approvalTimeoutMs + 60_000);

    const custom = loadConfig({
        EVM_RPC_URL: "http://127.0.0.1:9999",
        EVM_CHAIN_ID: "84532",
        WALLET_MAX_ETH_PER_TX: "0.25",
        WALLET_APPROVAL_MODE: "tty",
        WALLET_APPROVAL_TIMEOUT_MS: "5000",
    });
    assert.equal(custom.rpcUrl, "http://127.0.0.1:9999");
    assert.equal(custom.chainId, 84532);
    assert.equal(custom.maxEthPerTx, "0.25");
    assert.equal(custom.approvalMode, "tty");
    assert.equal(custom.draftTtlMs, 65_000);
});

test("private key comes from a 0600 file before the environment", () => {
    const keyFile = join(temp, "key");
    const config = { ...loadConfig({}), keyFile };

    assert.equal(readPrivateKey(config, {}), undefined);
    assert.equal(readPrivateKey(config, { WALLET_PRIVATE_KEY: "0x" + "22".repeat(32) }), "0x" + "22".repeat(32));

    writeFileSync(keyFile, "0x" + "11".repeat(32) + "\n", { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    assert.equal(readPrivateKey(config, {}), "0x" + "11".repeat(32));
    assert.equal(readPrivateKey(config, { WALLET_PRIVATE_KEY: "0x" + "22".repeat(32) }), "0x" + "11".repeat(32));
});

test("a group/world-readable key file fails closed", () => {
    const keyFile = join(temp, "insecure-key");
    writeFileSync(keyFile, "0x" + "11".repeat(32), { mode: 0o644 });
    chmodSync(keyFile, 0o644);
    const config = { ...loadConfig({}), keyFile };
    assert.throws(() => readPrivateKey(config, {}), /chmod 600/);
});
