import { test } from "node:test";
import assert from "node:assert/strict";

import { Keystore } from "../../src/shielded/keystore.ts";
import { DEFAULT_POLICY, LEGACY_DEFAULT_POLICIES, PolicyEngine, type Policy } from "../../src/shielded/policy.ts";
import { Store } from "../../src/shielded/store.ts";
import type { ResolvedDraft } from "../../src/shielded/intent.ts";

const PASS = "correct horse battery";
const ETH = 10n ** 18n;

function engine(policy?: Policy) {
    const store = new Store(":memory:");
    const keys = new Keystore(store, 0);
    keys.setup(PASS);
    const policyEngine = new PolicyEngine(store, keys);
    policyEngine.save(policy ?? DEFAULT_POLICY);
    return { store, keys, policyEngine };
}

// The live denial: unshield 0.01 ETH with a ~0.0023 ETH broadcaster fee cap.
function unshield(amountBase: bigint, maxFeeBase: bigint): ResolvedDraft {
    return {
        id: "d1",
        action: "unshield",
        chainId: 11155111,
        tokenSymbol: "ETH",
        tokenAddress: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
        decimals: 18,
        native: true,
        policySymbol: "WETH",
        amountBase: amountBase.toString(),
        recipientAddress: "0xfdfac606F11554f2b44Ab7ff924a6E8BE0A8Ec78",
        recipientLabel: "janus",
        maxFeeBase: maxFeeBase.toString(),
        maxFeeWei: "0",
        gasLimit: "1849714",
        maxFeePerGas: "1000000004",
        maxPriorityFeePerGas: "999999984",
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
    };
}

test("a small private send with a gas-sized broadcaster fee passes the fee cap", () => {
    const { policyEngine } = engine();
    const r = policyEngine.evaluate(unshield(ETH / 100n, 2_301_339_350_005_357n));
    assert.notEqual(r.decision, "deny", r.rules.join());
});

test("a fee above both the flat allowance and the percentage is still denied", () => {
    const { policyEngine } = engine();
    const r = policyEngine.evaluate(unshield(ETH / 100n, ETH / 100n)); // fee = 100% of a 0.01 send
    assert.equal(r.decision, "deny");
    assert.deepEqual(r.rules, ["fee_cap"]);
});

test("large sends are capped by maxFeeBps, not the flat allowance", () => {
    const { policyEngine } = engine();
    assert.notEqual(policyEngine.evaluate(unshield(ETH, (ETH * 3n) / 100n)).decision, "deny"); // 3% of 1 ETH
    assert.equal(policyEngine.evaluate(unshield(ETH, (ETH * 4n) / 100n)).decision, "deny");
});

test("a stored policy without maxFeeFloor uses the default flat allowance", () => {
    const { maxFeeFloor: _drop, ...custom } = {
        ...DEFAULT_POLICY,
        perTxMax: { ...DEFAULT_POLICY.perTxMax, WETH: "1" },
    };
    const { policyEngine } = engine(custom as Policy);
    assert.notEqual(policyEngine.evaluate(unshield(ETH / 100n, 2_000_000_000_000_000n)).decision, "deny");
});

test("a never-edited legacy default policy is upgraded to the new defaults", () => {
    const { policyEngine } = engine(LEGACY_DEFAULT_POLICIES[0]);
    assert.equal(policyEngine.upgradeLegacyDefault(), true);
    assert.deepEqual(policyEngine.load(), DEFAULT_POLICY);
    assert.equal(policyEngine.upgradeLegacyDefault(), false, "second run changes nothing");
});

test("a legacy policy stored with a different key order is still recognised", () => {
    const legacy = LEGACY_DEFAULT_POLICIES[0]!;
    const reordered = Object.fromEntries(Object.entries(legacy).reverse()) as unknown as Policy;
    const { policyEngine } = engine(reordered);
    assert.equal(policyEngine.upgradeLegacyDefault(), true);
});

test("a user-edited policy is never upgraded", () => {
    const edited = { ...LEGACY_DEFAULT_POLICIES[0]!, perTxMax: { USDC: "100", WETH: "0.05" } };
    const { policyEngine } = engine(edited);
    assert.equal(policyEngine.upgradeLegacyDefault(), false);
    assert.deepEqual(policyEngine.load(), edited);
});

test("a tampered policy row is not upgraded (MAC still fails closed)", () => {
    const { store, policyEngine } = engine(LEGACY_DEFAULT_POLICIES[0]);
    store.putPolicyRow(JSON.stringify(LEGACY_DEFAULT_POLICIES[0]), "00".repeat(32));
    assert.equal(policyEngine.upgradeLegacyDefault(), false);
    assert.throws(() => policyEngine.load(), /MAC/);
});

test("a denial says which limit, the numbers, and how to change it", () => {
    const { policyEngine } = engine(LEGACY_DEFAULT_POLICIES[0]);
    const d = unshield(ETH / 5n, ETH / 5n);
    const r = policyEngine.evaluate(d);
    assert.equal(r.decision, "deny");
    const text = policyEngine.explain(d, r.rules);
    assert.match(text, /0\.2 WETH is above the per-send limit of 0\.1 WETH/);
    assert.match(text, /fee cap/);
    assert.match(text, /\/policy edit does not change them/);
    assert.match(text, /npm run wallet -- policy set --token WETH/);
});
