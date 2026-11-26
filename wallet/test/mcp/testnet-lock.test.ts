/** The testnet-only lock refuses mainnet at every entry point. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { loadConfig } from "../../src/mcp/config.ts";
import { loadNetworks } from "../../src/mcp/networks.ts";
import { assertTestnetChain, isTestnetChain, TestnetOnlyError } from "../../src/testnet.ts";

const temp = mkdtempSync(join(tmpdir(), "testnet-lock-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("only known test networks pass; mainnets and chain id 0 are refused", () => {
  for (const id of [11155111, 31337, 84532, 80002, 421614]) assert.equal(isTestnetChain(id), true, String(id));
  for (const id of [1, 8453, 42161, 10, 137, 56, 0]) {
    assert.equal(isTestnetChain(id), false, String(id));
    assert.throws(() => assertTestnetChain(id, "test"), TestnetOnlyError);
  }
  assert.throws(() => assertTestnetChain(undefined, "typed data"), /unspecified/);
});

test("networks.json: mainnet entries are dropped; mainnet-only or mainnet env is refused", () => {
  const config = loadConfig({ WALLET_DIR: temp, WALLET_NETWORKS_FILE: join(temp, "networks.json"), EVM_CHAIN_ID: "11155111" } as NodeJS.ProcessEnv);
  writeFileSync(config.networksFile, JSON.stringify({
    activeChainId: 1,
    networks: [
      { name: "Ethereum", chainId: 1, rpcUrl: "https://mainnet.example" },
      { name: "Base", chainId: 8453, rpcUrl: "https://base.example" },
      { name: "Sepolia", chainId: 11155111, rpcUrl: "https://sepolia.example" },
    ],
  }));
  const file = loadNetworks(config);
  assert.deepEqual(file.networks.map((n) => n.chainId), [11155111]);
  assert.equal(file.activeChainId, 11155111);

  writeFileSync(config.networksFile, JSON.stringify({ networks: [{ name: "Ethereum", chainId: 1, rpcUrl: "https://mainnet.example" }] }));
  assert.throws(() => loadNetworks(config), (e: unknown) => (e as { code?: string }).code === "networks_no_testnet");

  const mainnetEnv = loadConfig({ WALLET_DIR: temp, WALLET_NETWORKS_FILE: join(temp, "missing.json"), EVM_CHAIN_ID: "1" } as NodeJS.ProcessEnv);
  assert.throws(() => loadNetworks(mainnetEnv), (e: unknown) => (e as { code?: string }).code === "networks_no_testnet");
});
