import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { COMMON_NETWORKS, COMMON_TOKENS, networksForChains, tokensForChain } from "../../src/mcp/catalogs.ts";

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

test("common networks are unique and have http(s) RPCs", () => {
    const ids = COMMON_NETWORKS.map((network) => network.chainId);
    assert.equal(new Set(ids).size, ids.length);
    for (const network of COMMON_NETWORKS) {
        assert.ok(network.name.length > 0);
        assert.ok(network.chainId > 0);
        assert.match(network.rpcUrl, /^https?:\/\//);
    }
    assert.ok(ids.includes(1));
    assert.ok(ids.includes(11155111));
    assert.ok(ids.includes(8453));
    assert.ok(ids.includes(42161));
    assert.ok(ids.includes(10));
    assert.ok(ids.includes(137));
    assert.ok(ids.includes(56));
});

test("common tokens use valid addresses and known chains", () => {
    const networkIds = new Set(COMMON_NETWORKS.map((network) => network.chainId));
    const perChain = new Map<number, Set<string>>();
    for (const token of COMMON_TOKENS) {
        assert.match(token.address, EVM_ADDRESS, `${token.symbol} on ${token.chainId}`);
        assert.ok(token.decimals > 0);
        assert.ok(networkIds.has(token.chainId), `${token.chainId} is not a common network`);
        const seen = perChain.get(token.chainId) ?? new Set<string>();
        assert.equal(seen.has(token.address.toLowerCase()), false, "duplicate token address");
        seen.add(token.address.toLowerCase());
        perChain.set(token.chainId, seen);
    }
});

test("WETH and USDC are present on the expected chains", () => {
    for (const chainId of [1, 11155111, 8453, 42161, 10, 137]) {
        const symbols = tokensForChain(chainId).map((token) => token.symbol);
        assert.ok(symbols.includes("WETH"), `WETH on ${chainId}`);
        assert.ok(symbols.includes("USDC"), `USDC on ${chainId}`);
    }
    assert.ok(tokensForChain(56).some((token) => token.symbol === "WBNB"));
});

test("networksForChains filters in catalog order", () => {
    const selected = networksForChains([1, 11155111]);
    assert.deepEqual(
        selected.map((network) => network.chainId),
        [11155111, 1],
    );
});

test("networks.json.example matches the common network catalog", () => {
    const example = JSON.parse(
        readFileSync(new URL("../../examples/networks.json.example", import.meta.url), "utf8"),
    ) as { networks: Array<{ chainId: number }> };
    assert.deepEqual(
        example.networks.map((network) => network.chainId),
        COMMON_NETWORKS.map((network) => network.chainId),
    );
});
