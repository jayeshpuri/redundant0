/** Narrow policy updates: proposal, application and the bridge wire format. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { SEPOLIA_CHAIN_ID } from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import {
    applyPolicyUpdate,
    changesForDenial,
    diffPolicyValues,
    validPolicyUpdateChange,
    validPolicyUpdateRequest,
    type PolicyUpdateRequest,
} from "../../src/mcp/policy-update.ts";
import { initPolicy } from "../../src/mcp/policy.ts";
import {
    evaluatePolicy,
    type EvaluationContext,
    type PaymentProposal,
    type Policy,
} from "../../src/mcp/policy.schema.ts";

const RECIPIENT = "0x" + "ab".repeat(20);
const home = mkdtempSync(join(tmpdir(), "policy-update-"));
const config = loadConfig({ ...process.env, WALLET_DIR: home, EVM_CHAIN_ID: String(SEPOLIA_CHAIN_ID) });
const signed = initPolicy(config, { force: true });
const base: Policy = signed.policy;
after(() => rmSync(home, { recursive: true, force: true }));

function policy(overrides: Partial<Policy> = {}): Policy {
    return JSON.parse(JSON.stringify({ ...base, ...overrides })) as Policy;
}

function context(overrides: Partial<EvaluationContext> = {}): EvaluationContext {
    return {
        chainId: SEPOLIA_CHAIN_ID,
        feeWei: 1_000n,
        spentTodayWei: 0n,
        reservedWei: 0n,
        sessionSpentWei: 0n,
        sessionReservedWei: 0n,
        now: Date.now(),
        ...overrides,
    };
}

function eth(amount: bigint): PaymentProposal {
    return { kind: "transfer_eth", token: "ETH", amountWei: amount, recipient: RECIPIENT };
}

test("a per-tx cap denial proposes only that raise, and the payment is no longer denied", () => {
    const p = policy({ perTxCapWei: "100" });
    const proposal = eth(500n);
    const ctx = context();
    const decision = evaluatePolicy(proposal, p, ctx);
    assert.deepEqual(decision.reasons, ["per_tx_cap"]);

    const changes = changesForDenial(decision, proposal, p, ctx);
    assert.deepEqual(changes, [{ kind: "raise_cap", field: "perTxCapWei", valueWei: "500" }]);

    const applied = applyPolicyUpdate(p, changes!);
    assert.match(applied.lines.join("\n"), /perTxCapWei: "100" → "500"/);
    assert.notEqual(evaluatePolicy(proposal, applied.policy, ctx).action, "deny");
    assert.equal(p.perTxCapWei, "100", "the signed policy is not mutated in place");
});

test("daily and fee caps are raised to exactly the needed amount, never below it", () => {
    const p = policy({ dailyCapWei: "1000", feeCapWei: "500" });
    const proposal = eth(400n);
    const ctx = context({ spentTodayWei: 700n, reservedWei: 100n, feeWei: 900n });
    const decision = evaluatePolicy(proposal, p, ctx);
    assert.deepEqual(decision.reasons.sort(), ["daily_cap", "fee_cap"]);

    const changes = changesForDenial(decision, proposal, p, ctx)!;
    const applied = applyPolicyUpdate(p, changes);
    assert.equal(applied.policy.dailyCapWei, "1200");
    assert.equal(applied.policy.feeCapWei, "900");
    assert.notEqual(evaluatePolicy(proposal, applied.policy, ctx).action, "deny");

    const lower = applyPolicyUpdate(policy({ perTxCapWei: "900" }), [
        { kind: "raise_cap", field: "perTxCapWei", valueWei: "100" },
    ]);
    assert.equal(lower.changed, false);
    assert.equal(lower.policy.perTxCapWei, "900");
});

test("a disabled token gets its own caps raised, not the global ETH caps", () => {
    const token = base.tokens.find((t) => t.chainId === SEPOLIA_CHAIN_ID)!;
    const p = policy({
        tokens: base.tokens.map((t) =>
            t.chainId === token.chainId && t.symbol === token.symbol ? { ...t, maxDaily: "100000000" } : t,
        ),
    });
    const proposal: PaymentProposal = {
        kind: "transfer_erc20",
        token: token.symbol,
        amountWei: 10n ** 6n,
        recipient: RECIPIENT,
    };
    const ctx = context();
    const decision = evaluatePolicy(proposal, p, ctx);
    assert.deepEqual(decision.reasons, ["token_disabled"]);

    const changes = changesForDenial(decision, proposal, p, ctx)!;
    const applied = applyPolicyUpdate(p, changes);
    const raised = applied.policy.tokens.find((t) => t.chainId === token.chainId && t.symbol === token.symbol)!;
    assert.equal(raised.maxPerTx, "1000000");
    assert.equal(applied.policy.perTxCapWei, base.perTxCapWei);
    assert.match(applied.lines.join("\n"), new RegExp(`${token.symbol}|maxPerTx`));
});

test("a chain denial adds the known chain and refuses an unknown one", () => {
    const p = policy({ chains: [1] });
    const proposal = eth(1n);
    const ctx = context({ chainId: SEPOLIA_CHAIN_ID });
    const decision = evaluatePolicy(proposal, p, ctx);
    assert.ok(decision.reasons.includes("chain_not_allowed"));

    const changes = changesForDenial(decision, proposal, p, ctx)!;
    assert.deepEqual(changes, [{ kind: "add_chain", chainId: SEPOLIA_CHAIN_ID }]);
    const applied = applyPolicyUpdate(p, changes);
    assert.ok(applied.policy.chains.includes(SEPOLIA_CHAIN_ID));
    assert.doesNotThrow(() => applyPolicyUpdate(p, [{ kind: "add_chain", chainId: 999999 }]));
    assert.equal(
        applyPolicyUpdate(p, [{ kind: "add_chain", chainId: 999999 }]).changed,
        false,
        "an unknown chain is never added",
    );
});

test("reasons a cap cannot fix are refused instead of offering a misleading prompt", () => {
    const p = policy();
    const badAmount = evaluatePolicy(eth(0n), p, context());
    assert.ok(badAmount.reasons.includes("bad_amount"));
    assert.equal(changesForDenial(badAmount, eth(0n), p, context()), undefined);
    assert.equal(
        changesForDenial({ action: "deny", reasons: ["unknown_future_reason"] }, eth(1n), p, context()),
        undefined,
    );
    assert.equal(
        changesForDenial({ action: "clarify", reasons: ["above_auto_approve"] }, eth(1n), p, context()),
        undefined,
    );
});

test("the bridge wire format accepts only the allowlisted fields", () => {
    const request: PolicyUpdateRequest = {
        changes: [{ kind: "raise_cap", field: "perTxCapWei", valueWei: "500" }],
        reasons: ["per_tx_cap"],
        action: {
            kind: "transfer_eth",
            amount: ".5",
            tokenSymbol: "ETH",
            recipient: RECIPIENT,
            chainId: SEPOLIA_CHAIN_ID,
            networkName: "Sepolia",
        },
    };
    assert.equal(validPolicyUpdateRequest(request), true);
    assert.equal(validPolicyUpdateRequest({ ...request, policy: base }), false);
    assert.equal(
        validPolicyUpdateRequest({
            ...request,
            changes: [{ ...request.changes[0], agent: { mode: "beast" } }],
        }),
        false,
    );
    assert.equal(
        validPolicyUpdateChange({ kind: "raise_token_cap", chainId: 1, symbol: "USDC", address: RECIPIENT }),
        false,
    );
    assert.equal(validPolicyUpdateChange({ kind: "raise_cap", field: "perTxCapWei", valueWei: "-1" }), false);
});

test("the field-level diff is readable and bounded", () => {
    const lines = diffPolicyValues(
        { perTxCapWei: "1", nested: { daily: "2" } },
        { perTxCapWei: "3", nested: { daily: "4" } },
    );
    assert.deepEqual(lines, ['nested.daily: "2" → "4"', 'perTxCapWei: "1" → "3"']);
    assert.equal(diffPolicyValues(base, base).length, 0);

    const wide = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, i])) as Record<string, number>;
    const bounded = diffPolicyValues(wide, Object.fromEntries(Object.entries(wide).map(([k, v]) => [k, v + 1])), 5);
    assert.equal(bounded.length, 6);
    assert.match(bounded[5]!, /and \d+ more change/);
});
