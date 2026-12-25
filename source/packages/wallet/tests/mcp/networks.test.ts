import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { DEFAULT_SEPOLIA_RPC_URL } from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { findNetwork, loadNetworks, NetworksError, redactRpcUrl } from "../../src/mcp/networks.ts";

const temp = mkdtempSync(join(tmpdir(), "wallet-networks-unit-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function config(name: string) {
    const dir = join(temp, name);
    mkdirSync(dir, { recursive: true });
    return {
        ...loadConfig({}),
        walletDir: dir,
        networksFile: join(dir, "networks.json"),
        chainId: 11155111,
        rpcUrl: DEFAULT_SEPOLIA_RPC_URL,
    };
}

test("missing networks file falls back to Sepolia on the default RPC", () => {
    const file = loadNetworks(config("missing"));
    assert.equal(file.activeChainId, 11155111);
    assert.deepEqual(file.networks, [
        {
            name: "Sepolia",
            chainId: 11155111,
            rpcUrl: DEFAULT_SEPOLIA_RPC_URL,
            nativeSymbol: "ETH",
        },
    ]);
    // Another known chain from the environment gets its registry name.
    const base = loadNetworks({ ...config("missing-base"), chainId: 84532, rpcUrl: "https://base-sepolia.example" });
    assert.equal(base.networks[0]!.name, "Base Sepolia");
});

test("valid networks file selects its active chain", () => {
    const cfg = config("valid");
    writeFileSync(
        cfg.networksFile,
        JSON.stringify({
            activeChainId: 84532,
            networks: [
                { name: "Sepolia", chainId: 11155111, rpcUrl: "https://sepolia.example" },
                { name: "Base Sepolia", chainId: 84532, rpcUrl: "https://base-sepolia.example" },
            ],
        }),
    );
    const file = loadNetworks(cfg);
    assert.equal(file.activeChainId, 84532);
    assert.equal(file.networks.length, 2);
    assert.equal(findNetwork(file.networks, { name: "base sepolia" })?.chainId, 84532);
    assert.equal(findNetwork(file.networks, { chainId: 11155111 })?.name, "Sepolia");
});

test("duplicate chains and an unknown active chain are rejected", () => {
    const cfg = config("bad");
    writeFileSync(
        cfg.networksFile,
        JSON.stringify({
            networks: [
                { name: "A", chainId: 1, rpcUrl: "http://127.0.0.1:1" },
                { name: "B", chainId: 1, rpcUrl: "http://127.0.0.1:2" },
            ],
        }),
    );
    assert.throws(
        () => loadNetworks(cfg),
        (error: unknown) => error instanceof NetworksError && error.code === "networks_duplicate_chain",
    );

    writeFileSync(
        cfg.networksFile,
        JSON.stringify({
            activeChainId: 999,
            networks: [{ name: "A", chainId: 84532, rpcUrl: "http://127.0.0.1:1" }],
        }),
    );
    assert.throws(
        () => loadNetworks(cfg),
        (error: unknown) => error instanceof NetworksError && error.code === "networks_active_unknown",
    );
});

test("RPC URLs are redacted before reaching the model", () => {
    assert.equal(
        redactRpcUrl("https://user:secret@example.com/v1/key?apikey=abc"),
        "https://***@example.com/v1/key?***",
    );
    assert.equal(redactRpcUrl("http://127.0.0.1:8545"), "http://127.0.0.1:8545/");
});
