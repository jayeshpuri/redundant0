import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseEther } from "ethers";

import { canonicalJson } from "../../src/mcp/canonical.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { changesForDenial } from "../../src/mcp/policy-update.ts";
import { initPolicy, loadPolicy, PolicyError, savePolicy } from "../../src/mcp/policy.ts";
import {
    evaluatePolicy,
    PolicySchema,
    type EvaluationContext,
    type Policy,
    type PolicySession,
} from "../../src/mcp/policy.schema.ts";

const temp = mkdtempSync(join(tmpdir(), "wallet-policy-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const now = Date.now();
const ADDRESS = "0x" + "11".repeat(20);
const TOKEN = "0x" + "22".repeat(20);

function config() {
    return {
        ...loadConfig({}),
        walletDir: temp,
        networksFile: join(temp, "networks.json"),
        policyFile: join(temp, "policy.json"),
        policyKeyFile: join(temp, "policy.key"),
        ledgerFile: join(temp, "ledger.jsonl"),
        auditFile: join(temp, "audit.jsonl"),
        contactbookFile: join(temp, "contacts.json"),
        chainId: 11155111,
    };
}

function session(overrides: Partial<PolicySession> = {}): PolicySession {
    return {
        id: "s1",
        actions: ["transfer_eth"],
        token: "ETH",
        chainId: 11155111,
        capWei: parseEther("1").toString(),
        perTxCapWei: parseEther("0.5").toString(),
        startsAt: now - 1_000,
        expiresAt: now + 100_000,
        ...overrides,
    };
}

function policy(overrides: Partial<Policy> = {}): Policy {
    return {
        version: 1,
        chains: [11155111],
        perTxCapWei: parseEther("1").toString(),
        dailyCapWei: parseEther("5").toString(),
        feeCapWei: parseEther("0.01").toString(),
        tokens: [
            {
                chainId: 11155111,
                address: TOKEN,
                symbol: "USDC",
                decimals: 6,
                maxPerTx: "100000000",
                maxDaily: "500000000",
            },
        ],
        autoApproveBelowWei: parseEther("0.1").toString(),
        sessions: [session()],
        disclosure: {
            showBalanceToModel: true,
            showHistoryToModel: false,
            maskAddressesInToolOutput: false,
            fetchAvatars: false,
        },
        ...overrides,
    };
}

function ctx(overrides: Partial<EvaluationContext> = {}): EvaluationContext {
    return {
        chainId: 11155111,
        feeWei: parseEther("0.001"),
        spentTodayWei: 0n,
        reservedWei: 0n,
        sessionSpentWei: 0n,
        sessionReservedWei: 0n,
        now,
        ...overrides,
    };
}

test("canonical JSON sorts keys and is stable", () => {
    assert.equal(canonicalJson({ b: 2, a: { d: 4, c: 3 } }), '{"a":{"c":3,"d":4},"b":2}');
    assert.equal(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
});

test("policy initialization writes a verifiable signed policy", () => {
    const cfg = config();
    const loaded = initPolicy(cfg, { force: true });
    assert.equal(loaded.policy.version, 1);
    assert.deepEqual(loaded.policy.chains, [11155111]);
    assert.ok(loaded.policy.tokens.length >= 3);
    assert.ok(loaded.policy.tokens.every((token) => token.maxPerTx === "0" && token.maxDaily === "0"));
    assert.equal(loaded.policy.disclosure.fetchAvatars, false);

    const reread = loadPolicy(cfg);
    assert.equal(reread.hash, loaded.hash);
    assert.equal(reread.mac, loaded.mac);
});

test("initPolicy signs mainnet and custom configured chains; unknown unconfigured chains still fail closed", () => {
    const cfg = config();
    writeFileSync(
        cfg.networksFile,
        JSON.stringify({
            activeChainId: 1,
            networks: [
                { name: "Ethereum", chainId: 1, rpcUrl: "https://mainnet.example" },
                { name: "Sepolia", chainId: 11155111, rpcUrl: "https://sepolia.example" },
                { name: "Weirdchain", chainId: 777777, rpcUrl: "https://weird.example" },
            ],
        }),
    );
    // The default policy follows networks.json exactly: mainnet and the
    // deliberately-configured custom chain are both signable.
    const loaded = initPolicy(cfg, { force: true });
    assert.deepEqual(loaded.policy.chains, [1, 11155111, 777777]);
    rmSync(cfg.networksFile, { force: true });

    // A chain that is neither known nor configured cannot be smuggled into a
    // signed policy: loadPolicy fails closed.
    const reload = initPolicy(cfg, { force: true });
    savePolicy(cfg, { ...reload.policy, chains: [...reload.policy.chains, 999999] });
    assert.throws(
        () => loadPolicy(cfg),
        (error: unknown) => error instanceof PolicyError && error.code === "policy_unknown_chain",
    );
});

test("a tampered policy fails the MAC check", () => {
    const cfg = config();
    const loaded = initPolicy(cfg, { force: true });
    const wrapper = JSON.parse(readFileSync(cfg.policyFile, "utf8")) as {
        policy: Policy;
        mac: string;
    };
    wrapper.policy.perTxCapWei = parseEther("100").toString();
    writeFileSync(cfg.policyFile, JSON.stringify(wrapper));

    assert.throws(
        () => loadPolicy(cfg),
        (error: unknown) => error instanceof PolicyError && error.code === "policy_mac",
    );
    assert.ok(loaded);
});

test("schema rejects missing, extra, and negative fields", () => {
    assert.equal(PolicySchema.safeParse({}).success, false);
    assert.equal(PolicySchema.safeParse({ ...policy(), unexpected: true }).success, false);
    assert.equal(PolicySchema.safeParse({ ...policy(), perTxCapWei: "-1" }).success, false);
    assert.equal(
        PolicySchema.safeParse({
            ...policy(),
            sessions: [session({ expiresAt: now - 1_000 })].map((entry) => ({
                ...entry,
                expiresAt: -1,
            })),
        }).success,
        false,
    );
});

test("savePolicy refuses an invalid body", () => {
    const cfg = config();
    assert.throws(
        () => savePolicy(cfg, { ...policy(), version: 2 } as unknown as Policy),
        (error: unknown) => error instanceof PolicyError && error.code === "policy_schema",
    );
});

test("multi-chain policies require a session chainId", () => {
    const multi = {
        ...policy(),
        chains: [11155111, 84532],
        sessions: [{ ...session(), chainId: undefined }],
    };
    assert.equal(PolicySchema.safeParse(multi).success, false);
    assert.equal(
        PolicySchema.safeParse({
            ...multi,
            sessions: [session({ chainId: 84532 })],
        }).success,
        true,
    );
});

test("allow inside a live session below the auto-approve threshold", () => {
    const decision = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.05"), recipient: ADDRESS, sessionId: "s1" },
        policy(),
        ctx(),
    );
    assert.deepEqual(decision, { action: "allow", reasons: [] });
});

test("outside a session every signature requires a human window", () => {
    const decision = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.05"), recipient: ADDRESS },
        policy(),
        ctx(),
    );
    assert.equal(decision.action, "clarify");
    assert.ok(decision.reasons.includes("human_approval_required"));
});

test("prepared ERC-20 payments use the exact policy entry on their chain", () => {
    const token = { ...policy().tokens[0]!, address: `0x${"ab".repeat(20)}` };
    const sameSymbol = { ...token, address: TOKEN };
    const proposal = { kind: "transfer_erc20" as const, token: token.symbol, amountWei: 1n, recipient: ADDRESS };
    const context = ctx({ preparedToken: { address: `0x${"AB".repeat(20)}`, decimals: token.decimals } });
    const disabled = policy({ tokens: [sameSymbol, { ...token, maxPerTx: "0" }] });
    const decision = evaluatePolicy(proposal, disabled, context);
    assert.equal(decision.action, "deny");
    assert.ok(decision.reasons.includes("token_disabled"), "caps must come from the prepared contract's entry");
    assert.equal(changesForDenial(decision, proposal, disabled, context), undefined, "no cap edit for the other token");
    assert.equal(evaluatePolicy(proposal, policy({ tokens: [sameSymbol, token] }), context).action, "clarify");

    for (const entry of [sameSymbol, { ...token, chainId: 1 }, { ...token, decimals: 18 }]) {
        const changed = evaluatePolicy(proposal, policy({ tokens: [entry] }), context);
        assert.equal(changed.action, "deny");
        assert.ok(changed.reasons.includes("token_not_allowed"));
    }
});

test("denies chain, token, amount, caps, fee, and session", () => {
    const cases: Array<[Parameters<typeof evaluatePolicy>[0], Partial<EvaluationContext>, string]> = [
        [
            { kind: "transfer_eth", token: "ETH", amountWei: 1n, recipient: ADDRESS, sessionId: "s1" },
            { chainId: 1 },
            "chain_not_allowed",
        ],
        [
            { kind: "transfer_erc20", token: "DAI", amountWei: 1n, recipient: ADDRESS, sessionId: "s1" },
            {},
            "token_not_allowed",
        ],
        [{ kind: "transfer_eth", token: "ETH", amountWei: 0n, recipient: ADDRESS, sessionId: "s1" }, {}, "bad_amount"],
        [
            { kind: "transfer_eth", token: "ETH", amountWei: parseEther("2"), recipient: ADDRESS, sessionId: "s1" },
            {},
            "per_tx_cap",
        ],
        [
            { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.5"), recipient: ADDRESS, sessionId: "s1" },
            { spentTodayWei: parseEther("4.6") },
            "daily_cap",
        ],
        [
            { kind: "transfer_eth", token: "ETH", amountWei: 1n, recipient: ADDRESS, sessionId: "s1" },
            { feeWei: parseEther("0.02") },
            "fee_cap",
        ],
        [
            { kind: "transfer_eth", token: "ETH", amountWei: 1n, recipient: ADDRESS, sessionId: "missing" },
            {},
            "session_invalid",
        ],
    ];

    for (const [proposal, context, reason] of cases) {
        const decision = evaluatePolicy(proposal, policy(), ctx(context));
        assert.equal(decision.action, "deny", reason);
        assert.ok(decision.reasons.includes(reason), `${reason}: ${decision.reasons.join(",")}`);
    }
});

test("session per-tx and cumulative caps are enforced", () => {
    const perTx = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.6"), recipient: ADDRESS, sessionId: "s1" },
        policy(),
        ctx(),
    );
    assert.equal(perTx.action, "deny");
    assert.ok(perTx.reasons.includes("session_per_tx_cap"));

    const cumulative = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.4"), recipient: ADDRESS, sessionId: "s1" },
        policy(),
        ctx({ sessionSpentWei: parseEther("0.8") }),
    );
    assert.equal(cumulative.action, "deny");
    assert.ok(cumulative.reasons.includes("session_cap"));

    const reserved = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.4"), recipient: ADDRESS, sessionId: "s1" },
        policy(),
        ctx({ sessionReservedWei: parseEther("0.8") }),
    );
    assert.equal(reserved.action, "deny");
    assert.ok(reserved.reasons.includes("session_cap"));
});

test("above the auto-approve threshold asks for a window", () => {
    const decision = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.2"), recipient: ADDRESS, sessionId: "s1" },
        policy(),
        ctx(),
    );
    assert.equal(decision.action, "clarify");
    assert.ok(decision.reasons.includes("above_auto_approve"));
});

test("auto-approve scales with token decimals and cannot silently spend USDC", () => {
    const usdc = session({
        id: "usdc",
        actions: ["transfer_erc20"],
        token: "USDC",
        capWei: "50000000",
        perTxCapWei: "25000000",
    });
    const pol = policy({ sessions: [usdc] });

    // 25 USDC (25_000_000 base units at 6 decimals) is far below the 1e17 wei
    // threshold in raw units but must still require a human window.
    const large = evaluatePolicy(
        {
            kind: "transfer_erc20",
            token: "USDC",
            amountWei: 25_000_000n,
            recipient: ADDRESS,
            sessionId: "usdc",
        },
        pol,
        ctx(),
    );
    assert.equal(large.action, "clarify");
    assert.ok(large.reasons.includes("above_auto_approve"));

    // 0.1 USDC (100_000 base units) is the rebased threshold and auto-approves.
    const small = evaluatePolicy(
        {
            kind: "transfer_erc20",
            token: "USDC",
            amountWei: 100_000n,
            recipient: ADDRESS,
            sessionId: "usdc",
        },
        pol,
        ctx(),
    );
    assert.deepEqual(small, { action: "allow", reasons: [] });
});

test("a zero auto-approve threshold forces a window for every payment", () => {
    const usdc = session({
        id: "usdc",
        actions: ["transfer_erc20"],
        token: "USDC",
        capWei: "50000000",
        perTxCapWei: "25000000",
    });
    const pol = policy({ autoApproveBelowWei: "0", sessions: [usdc] });

    const decision = evaluatePolicy(
        {
            kind: "transfer_erc20",
            token: "USDC",
            amountWei: 1n,
            recipient: ADDRESS,
            sessionId: "usdc",
        },
        pol,
        ctx(),
    );
    assert.equal(decision.action, "clarify");
    assert.ok(decision.reasons.includes("above_auto_approve"));
});

test("ERC-20 uses the stricter of global and token caps", () => {
    const decision = evaluatePolicy(
        {
            kind: "transfer_erc20",
            token: "USDC",
            amountWei: 200_000_000n,
            recipient: ADDRESS,
            sessionId: "s1",
        },
        policy(),
        ctx(),
    );
    assert.equal(decision.action, "deny");
    assert.ok(decision.reasons.includes("per_tx_cap"));
});

test("policy chains: mainnet (known) is signable; an unconfigured unknown chain fails closed", () => {
    const cfg = config();
    const loaded = initPolicy(cfg, { force: true });
    // Mainnet is a deliberate, approval-gated capability of the public wallet.
    savePolicy(cfg, { ...loaded.policy, chains: [...loaded.policy.chains, 1] });
    loadPolicy(cfg);
    // Unknown chains still fail closed.
    savePolicy(cfg, { ...loaded.policy, chains: [...loaded.policy.chains, 777777] });
    assert.throws(
        () => loadPolicy(cfg),
        (error: unknown) => error instanceof PolicyError && error.code === "policy_unknown_chain",
    );
});
