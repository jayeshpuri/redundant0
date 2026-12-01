import assert from "node:assert/strict";
import { test } from "node:test";

import { applyPolicySet, policySetSummary } from "../../src/cli/policy-set.ts";
import { CliError } from "../../src/cli/io.ts";
import { DEFAULT_POLICY } from "../../src/shielded/policy.ts";

test("policy set raises WETH caps, fee cap and hourly sends", () => {
    const { policy, token } = applyPolicySet(DEFAULT_POLICY, [
        "set",
        "--token",
        "weth",
        "--per-tx",
        "5",
        "--daily",
        "25",
        "--max-fee-bps",
        "1000",
        "--sends-per-hour",
        "50",
    ]);
    assert.equal(token, "WETH");
    assert.equal(policy.perTxMax.WETH, "5");
    assert.equal(policy.dailyMax.WETH, "25");
    assert.equal(policy.maxFeeBps, 1000);
    assert.equal(policy.maxSendsPerHour, 50);
    assert.equal(policy.perTxMax.USDC, DEFAULT_POLICY.perTxMax.USDC, "other tokens are untouched");
    assert.deepEqual(policySetSummary(policy, token), {
        token: "WETH",
        perTx: "5",
        daily: "25",
        auto: "0",
        feeAllowance: "0.005",
        maxFeeBps: 1000,
        maxSendsPerHour: 50,
    });
});

test("policy set does not mutate the loaded policy", () => {
    const before = structuredClone(DEFAULT_POLICY);
    applyPolicySet(DEFAULT_POLICY, ["set", "--token", "WETH", "--per-tx", "9", "--max-fee-bps", "50"]);
    assert.deepEqual(DEFAULT_POLICY, before);
});

test("policy set accepts global limits without --token", () => {
    const { policy, token } = applyPolicySet(DEFAULT_POLICY, ["set", "--sends-per-hour", "30"]);
    assert.equal(token, undefined);
    assert.equal(policy.maxSendsPerHour, 30);
    assert.equal(policy.maxFeeBps, DEFAULT_POLICY.maxFeeBps);
});

test("policy set rejects malformed or missing values", () => {
    for (const args of [
        ["--max-fee-bps", "10001"],
        ["--max-fee-bps", "abc"],
        ["--sends-per-hour", "0"],
        ["--sends-per-hour", "2.5"],
        ["--per-tx", "2"],
        ["--token", "WETH", "--daily", "1e3"],
        ["--token", "W ETH", "--daily", "1"],
        ["--token", "WETH"],
        [],
    ]) {
        assert.throws(() => applyPolicySet(DEFAULT_POLICY, ["set", ...args]), CliError, args.join(" "));
    }
});
