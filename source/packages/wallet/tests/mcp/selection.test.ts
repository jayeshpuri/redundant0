import assert from "node:assert/strict";
import { test } from "node:test";

import { tokenFor } from "../../src/mcp/selection.ts";
import { runtime } from "../../src/mcp/state.ts";
import { amountUnit } from "../../src/mcp/wallet.ts";

const USDC = "0x5FbDB2315678afecb367f032d93F642f64180aa3";

function usePolicy(): void {
    runtime.policy = {
        policy: {
            chains: [84532],
            tokens: [
                {
                    chainId: 84532,
                    address: USDC,
                    symbol: "USDC",
                    decimals: 6,
                    maxPerTx: "100000000",
                    maxDaily: "1000000000",
                },
            ],
        },
        hash: "test",
        mac: "test",
        path: "test",
    } as typeof runtime.policy;
}

test("the amount unit selects the token when token is omitted", () => {
    usePolicy();
    const selected = tokenFor(amountUnit("20 USDC"), undefined, 84532, "ETH");
    assert.equal(selected?.symbol, "USDC");
    assert.equal(selected?.kind, "transfer_erc20");
    assert.equal(selected?.token?.address, USDC);
});

test("a bare amount still defaults to the native token", () => {
    usePolicy();
    const selected = tokenFor(amountUnit("0.05"), undefined, 84532, "ETH");
    assert.equal(selected?.symbol, "ETH");
    assert.equal(selected?.kind, "transfer_eth");
});

test("an explicit token is used when the amount has no unit", () => {
    usePolicy();
    const selected = tokenFor("USDC", undefined, 84532, "ETH");
    assert.equal(selected?.kind, "transfer_erc20");
    assert.equal(selected?.symbol, "USDC");
});
