import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { loadConfig } from "../../src/mcp/config.ts";
import { vaultPath } from "../../src/vault/vault.ts";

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

test("the config has no way to name a raw key", () => {
  const config = loadConfig({
    WALLET_PRIVATE_KEY: "0x" + "22".repeat(32),
    WALLET_KEY_FILE: join(temp, "key"),
    WALLET_PASSWORD_FILE: join(temp, "password"),
  });
  const serialized = JSON.stringify(config);
  assert.ok(!("keyFile" in config), "a key file is not part of the configuration any more");
  assert.ok(!serialized.includes("22".repeat(32)), "a key in the environment must not reach the config");
  assert.ok(!serialized.includes("password"), "there is no password file in the configuration");
});

test("secrets live in the vault under the wallet directory", () => {
  const walletDir = join(temp, "wallet");
  const config = loadConfig({ WALLET_DIR: walletDir });
  assert.equal(config.walletDir, walletDir);
  assert.equal(vaultPath(config.walletDir, {}), join(walletDir, "vault.json"));

  // And an explicit override is honoured, so tests and fixtures can isolate.
  const elsewhere = join(temp, "other-vault.json");
  assert.equal(vaultPath(walletDir, { WALLET_VAULT_FILE: elsewhere } as NodeJS.ProcessEnv), elsewhere);
  writeFileSync(join(temp, "marker"), "");
});
