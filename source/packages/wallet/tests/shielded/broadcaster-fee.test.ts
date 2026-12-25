import assert from "node:assert/strict";
import { test } from "node:test";

import { NetworkName, EVMGasType } from "@railgun-community/shared-models";
import { calculateBroadcasterFeeERC20Amount } from "@railgun-community/wallet";

import { buildGasDetails, draftGasFields, marketFeesFrom } from "../../src/shielded/wallet/railgun.ts";
import { errorWithCause } from "../../src/shielded/signer.ts";

const NET = NetworkName.EthereumSepolia;
const WETH = "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14";
const feeToken = { tokenAddress: WETH, feePerUnitGas: 910_000_000_000_000_000n };

// Mirrors estimate() then proveAndPopulate(): the draft carries only
// gasLimit / maxFeePerGas / maxPriorityFeePerGas between the two.
function estimateThenProve(
    viaBroadcaster: boolean,
    fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; gasPrice: bigint },
) {
    const gas = 1_849_701n;
    const estDetails = buildGasDetails(
        NET,
        viaBroadcaster,
        0n,
        fees.maxFeePerGas,
        fees.maxPriorityFeePerGas,
        fees.gasPrice,
    );
    const estimated = calculateBroadcasterFeeERC20Amount(feeToken, { ...estDetails, gasEstimate: gas }).amount;
    const draft = draftGasFields(estDetails, fees.maxPriorityFeePerGas);
    const maxFeeBase = (estimated * 12n) / 10n; // signer: approved cap = estimate + 20%
    const proveDetails = buildGasDetails(
        NET,
        viaBroadcaster,
        gas,
        draft.maxFeePerGas,
        draft.maxPriorityFeePerGas,
        draft.maxFeePerGas,
    );
    const built = calculateBroadcasterFeeERC20Amount(feeToken, proveDetails).amount;
    return { estDetails, proveDetails, draft, estimated, built, maxFeeBase };
}

test("a broadcaster fee is built at the gas price it was estimated and approved at", () => {
    // The live failure: eth_gasPrice 18 wei, maxFeePerGas 36 wei (2x base + tip).
    const r = estimateThenProve(true, { maxFeePerGas: 36n, maxPriorityFeePerGas: 2n, gasPrice: 18n });
    assert.equal(r.estDetails.evmGasType, EVMGasType.Type1);
    assert.equal(r.draft.maxFeePerGas, 18n, "the draft stores the type 1 gas price, not maxFeePerGas");
    assert.equal(r.built, r.estimated);
    assert.ok(r.built <= r.maxFeeBase, "fee must not trip built_tx_mismatch:fee_above_cap");
});

test("re-pricing a broadcaster fee at maxFeePerGas would exceed the approved cap", () => {
    const gas = 1_849_701n;
    const est = buildGasDetails(NET, true, gas, 36n, 2n, 18n);
    const cap = (calculateBroadcasterFeeERC20Amount(feeToken, est).amount * 12n) / 10n;
    const stale = buildGasDetails(NET, true, gas, 36n, 2n, 36n);
    assert.ok(calculateBroadcasterFeeERC20Amount(feeToken, stale).amount > cap);
});

test("self-signed sends keep EIP-1559 maxFeePerGas in the draft", () => {
    const r = estimateThenProve(false, { maxFeePerGas: 36n, maxPriorityFeePerGas: 2n, gasPrice: 18n });
    assert.equal(r.estDetails.evmGasType, EVMGasType.Type2);
    assert.equal(r.draft.maxFeePerGas, 36n);
    assert.equal(r.draft.maxPriorityFeePerGas, 2n);
    assert.equal(r.built, r.estimated);
});

// Live Sepolia, 2026-11-29: base fee 17 wei, Alchemy's eth_gasPrice 19 wei and
// eth_maxPriorityFeePerGas 2 wei, while blocks paid a ~1 gwei median tip.
const LIVE_HISTORY = {
    baseFeePerGas: ["0x11", "0x11", "0x11", "0x11", "0x11", "0x11"],
    reward: [["0x3b9ac9ef"], ["0x7bfa480"], ["0x3b9ac9ef"], ["0x5f5e100"], ["0x5f5e100"]],
};
const LIVE_FEE_DATA = { gasPrice: 19n, maxFeePerGas: 36n, maxPriorityFeePerGas: 2n };

test("gas is priced from what recent blocks paid, not a near-zero eth_gasPrice", () => {
    const fees = marketFeesFrom(LIVE_HISTORY, LIVE_FEE_DATA);
    const tip = 0x7bfa480n; // median of the five block rewards
    assert.equal(fees.maxPriorityFeePerGas, tip);
    assert.equal(fees.maxFeePerGas, 17n * 2n + tip);
    assert.equal(fees.gasPrice, (17n * 5n) / 4n + tip);
    assert.ok(fees.gasPrice > 100_000_000n, "a broadcaster minGasPrice of ~18 wei is what got rejected");
});

test("the broadcaster fee stays affordable at market gas price and inside the approved cap", () => {
    const fees = marketFeesFrom(LIVE_HISTORY, LIVE_FEE_DATA);
    const r = estimateThenProve(true, fees);
    assert.equal(r.draft.maxFeePerGas, fees.gasPrice);
    assert.equal(r.built, r.estimated);
    assert.ok(r.built < 10n ** 16n, `fee ${r.built} should be well under 0.01 ETH`);
});

test("market fees never go below the node's own suggestion", () => {
    const busy = { gasPrice: 50_000_000_000n, maxFeePerGas: 90_000_000_000n, maxPriorityFeePerGas: 3_000_000_000n };
    const fees = marketFeesFrom({ baseFeePerGas: ["0x2540be400"], reward: [["0x3b9aca00"]] }, busy);
    assert.equal(fees.maxPriorityFeePerGas, 3_000_000_000n);
    assert.equal(fees.gasPrice, 50_000_000_000n);
});

test("without eth_feeHistory the node's fee data is used unchanged", () => {
    assert.deepEqual(marketFeesFrom(undefined, LIVE_FEE_DATA), {
        maxFeePerGas: 36n,
        maxPriorityFeePerGas: 2n,
        gasPrice: 19n,
    });
    assert.deepEqual(marketFeesFrom({ baseFeePerGas: [] }, LIVE_FEE_DATA), {
        maxFeePerGas: 36n,
        maxPriorityFeePerGas: 2n,
        gasPrice: 19n,
    });
});

test("a broadcaster rejection keeps the broadcaster's own reason", () => {
    const err = new Error("Received response error from broadcaster.", {
        cause: new Error("Gas price rejected. Too low."),
    });
    assert.equal(errorWithCause(err), "Received response error from broadcaster. (Gas price rejected. Too low.)");
    assert.equal(errorWithCause(new Error("plain")), "plain");
    assert.equal(errorWithCause(new Error("same", { cause: "same" })), "same");
});
