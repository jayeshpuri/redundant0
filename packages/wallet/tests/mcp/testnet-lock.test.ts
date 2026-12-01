/**
 * Two chain gates, deliberately different:
 * - the shielded signer, Railgun engine and the live x402 seller keep the
 *   strict testnet-only lock in ../src/testnet.ts;
 * - the public wallet accepts well-known mainnet chains too
 *   (../src/chains.ts), approval-gated, and refuses every unknown chain.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { assertKnownChain, isKnownChain, isMainnetChain } from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { loadNetworks } from "../../src/mcp/networks.ts";
import { assertTestnetChain, isTestnetChain, TestnetOnlyError } from "../../src/testnet.ts";

const temp = mkdtempSync(join(tmpdir(), "chain-lock-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("shielded lock: only known test networks pass; mainnets and chain id 0 are refused", () => {
    for (const id of [11155111, 84532, 80002, 421614]) assert.equal(isTestnetChain(id), true, String(id));
    for (const id of [1, 8453, 42161, 10, 137, 56, 0, 31337]) {
        assert.equal(isTestnetChain(id), false, String(id));
        assert.throws(() => assertTestnetChain(id, "test"), TestnetOnlyError);
    }
    assert.throws(() => assertTestnetChain(undefined, "typed data"), /unspecified/);
});

test("public wallet: known chains and the local Anvil chain pass; unknown chains do not", () => {
    for (const id of [11155111, 84532, 1, 8453, 42161, 10, 137, 31337]) {
        assert.equal(isKnownChain(id), true, String(id));
        assert.doesNotThrow(() => assertKnownChain(id, "test"));
    }
    // 31337 is a local dev chain only: it is never a testnet (no shielded signer).
    assert.equal(isTestnetChain(31337), false);
    assert.throws(() => assertTestnetChain(31337, "test"), TestnetOnlyError);
    for (const id of [0, 777777, 313372, 1337]) {
        assert.equal(isKnownChain(id), false, String(id));
        assert.throws(() => assertKnownChain(id, "test"), /not a known network/);
    }
    assert.throws(() => assertKnownChain(undefined, "typed data"), /unspecified/);
    assert.equal(isMainnetChain(1), true);
    assert.equal(isMainnetChain(11155111), false);
});

test("networks.json: configured entries are trusted as-is; the env default still needs a known chain", () => {
    const config = loadConfig({
        WALLET_DIR: temp,
        WALLET_NETWORKS_FILE: join(temp, "networks.json"),
        EVM_CHAIN_ID: "11155111",
    } as NodeJS.ProcessEnv);
    writeFileSync(
        config.networksFile,
        JSON.stringify({
            activeChainId: 1,
            networks: [
                { name: "Ethereum", chainId: 1, rpcUrl: "https://mainnet.example" },
                { name: "Base", chainId: 8453, rpcUrl: "https://base.example" },
                { name: "Sepolia", chainId: 11155111, rpcUrl: "https://sepolia.example" },
                { name: "Weirdchain", chainId: 777777, rpcUrl: "https://weird.example" },
            ],
        }),
    );
    const file = loadNetworks(config);
    // The file is deliberate user configuration (custom networks are addable
    // from /networks); every entry loads, and the RPC is verified at switch.
    assert.deepEqual(
        file.networks.map((n) => n.chainId),
        [1, 8453, 11155111, 777777],
    );
    assert.equal(file.activeChainId, 1, "mainnet is a valid active chain");

    writeFileSync(
        config.networksFile,
        JSON.stringify({ networks: [{ name: "Ethereum", chainId: 1, rpcUrl: "https://mainnet.example" }] }),
    );
    assert.doesNotThrow(() => loadNetworks(config), "a mainnet-only networks file is fine");

    const unknownEnv = loadConfig({
        WALLET_DIR: temp,
        WALLET_NETWORKS_FILE: join(temp, "missing.json"),
        EVM_CHAIN_ID: "777777",
    } as NodeJS.ProcessEnv);
    assert.throws(
        () => loadNetworks(unknownEnv),
        (e: unknown) => (e as { code?: string }).code === "networks_no_known_chain",
    );
});
