/** Unit tests for the agent-wallet building blocks (no chain). */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
    Interface,
    MaxUint256,
    SigningKey,
    Transaction,
    TypedDataEncoder,
    Wallet,
    getAddress,
    parseEther,
    recoverAddress,
} from "ethers";

import {
    callEffects,
    decodeCalldata,
    decodeTypedData,
    signedPrimaryType,
    VAULT_ASSETS,
} from "../../src/mcp/agent/decode.ts";
import {
    caveatsFor,
    decodePermissionContext,
    encodePermissionContext,
    newDelegation,
    type DelegationContracts,
} from "../../src/mcp/agent/delegation.ts";
import {
    authorizationDigest,
    decodeSetCodeTx,
    delegatedTo,
    signAuthorization,
    signSetCodeTx,
    signingHash,
} from "../../src/mcp/agent/eip7702.ts";
import {
    checkAgentPolicy,
    checkTokenCaps,
    grantWindowExposure,
    OutflowLedger,
} from "../../src/mcp/agent/policy-agent.ts";
import { mergeTracedOutflows } from "../../src/mcp/agent/simulate.ts";
import { Ledger } from "../../src/mcp/ledger.ts";
import { RequestStore } from "../../src/mcp/agent/requests.ts";
import { assessCall, assessTypedData } from "../../src/mcp/agent/threat.ts";
import { chainIdForNetwork, resolveTokenDomain, urlAllowed } from "../../src/mcp/agent/x402.ts";
import { fitsWindow, MAX_WINDOW_LINES, revealInvisible, windowLines } from "../../src/mcp/agent/display.ts";
import { withinApprovedFees, type PreparedPayment } from "../../src/mcp/wallet.ts";
import type { Policy } from "../../src/mcp/policy.schema.ts";

const temp = mkdtempSync(join(tmpdir(), "agent-unit-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const ERC20 = new Interface(["function approve(address,uint256)", "function transfer(address,uint256)"]);
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CAROL = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const TOKEN = "0x5FbDB2315678afecb367f032d93F642f64180aa3";

function policy(agent: Policy["agent"]): Policy {
    return {
        version: 1,
        chains: [84532],
        perTxCapWei: "1",
        dailyCapWei: "1",
        feeCapWei: "1",
        tokens: [{ chainId: 84532, address: TOKEN, symbol: "USDC", decimals: 6, maxPerTx: "1", maxDaily: "1" }],
        autoApproveBelowWei: "0",
        sessions: [],
        disclosure: { showBalanceToModel: true, showHistoryToModel: true, maskAddressesInToolOutput: false },
        agent,
    };
}

test("decode: transfer, unlimited approve, unknown selector, batch via multicall", () => {
    const transfer = decodeCalldata(ERC20.encodeFunctionData("transfer", [BOB, 5n]));
    assert.deepEqual(transfer.transfer, { to: BOB, amount: "5", standard: "erc20" });
    assert.deepEqual(decodeCalldata(ERC20.encodeFunctionData("approve", [BOB, MaxUint256])).risks, [
        "token_approval",
        "unlimited_approval",
    ]);
    assert.deepEqual(decodeCalldata("0xdeadbeef00").risks, ["unknown_selector"]);
    const multicall = new Interface(["function aggregate3((address,bool,bytes)[])"]).encodeFunctionData("aggregate3", [
        [[TOKEN, false, ERC20.encodeFunctionData("approve", [BOB, MaxUint256])]],
    ]);
    const batch = decodeCalldata(multicall);
    assert.ok(batch.risks.includes("batch_call") && batch.risks.includes("unlimited_approval"));
});

test("decode typed data: permit, EIP-3009 and unknown messages", () => {
    const permit = decodeTypedData({
        domain: { chainId: 1, verifyingContract: TOKEN },
        types: { Permit: [] },
        primaryType: "Permit",
        message: { spender: BOB, value: MaxUint256.toString(), deadline: "1" },
    });
    assert.equal(permit.kind, "permit");
    assert.ok(permit.risks.includes("unlimited_approval"));
    assert.equal(
        decodeTypedData({ domain: {}, types: { TransferWithAuthorization: [] }, message: { to: BOB, value: "1" } })
            .kind,
        "transfer_authorization",
    );
    assert.equal(decodeTypedData({ domain: {}, types: { Mail: [] }, message: {} }).kind, "other");
});

test("threat: calldata to an EOA and unlimited approval to an EOA are malicious", () => {
    const data = ERC20.encodeFunctionData("approve", [BOB, MaxUint256]);
    const base = {
        to: TOKEN,
        data,
        value: 0n,
        decoded: decodeCalldata(data),
        isAllowed: () => false,
        isDenied: () => false,
    };
    assert.equal(assessCall({ ...base, targetHasCode: false }).level, "malicious");
    assert.equal(assessCall({ ...base, targetHasCode: true, spenderHasCode: false }).level, "malicious");
    const flagged = assessCall({ ...base, targetHasCode: true, spenderHasCode: true });
    assert.equal(flagged.level, "flagged");
    assert.ok(flagged.reasons.includes("unlimited_approval"));
});

test("agent policy: guard denies, beast warns, unpriced and denylisted handled", () => {
    const ledger = new OutflowLedger(join(temp, "outflow.jsonl"));
    const agent = {
        mode: "guard" as const,
        allowlists: { addresses: [BOB], tokenRecipients: [] },
        outflow: { windowHours: 24, limitUsd: "100" },
        prices: { ETH: "2000" },
        denylist: [CAROL],
    };
    const input = {
        chainId: 84532,
        targets: [CAROL],
        tokenRecipients: [],
        tokens: [],
        outflows: [{ symbol: "ETH", amount: parseEther("0.1"), decimals: 18 }],
        savedContacts: [],
    };
    const guard = checkAgentPolicy(policy(agent), input, ledger);
    assert.ok(guard.deny.some((d) => d.startsWith("denylisted_address")));
    assert.ok(guard.deny.some((d) => d.startsWith("address_not_allowlisted")));
    assert.ok(guard.deny.some((d) => d.startsWith("outflow_limit"))); // $200 > $100
    const beast = checkAgentPolicy(policy({ ...agent, mode: "beast" }), input, ledger);
    assert.deepEqual(beast.deny, [`denylisted_address:${CAROL}`]); // denylist is never relaxed
    assert.ok(beast.warnings.some((w) => w.startsWith("beast_mode:outflow_limit")));
    const unpriced = checkAgentPolicy(
        policy(agent),
        { ...input, targets: [BOB], outflows: [{ symbol: "DOGE", amount: 1n, decimals: 0 }] },
        ledger,
    );
    assert.deepEqual(unpriced.deny, ["unpriced_outflow:DOGE"]);
    ledger.record("a", 60);
    const windowed = checkAgentPolicy(
        policy(agent),
        { ...input, targets: [BOB], outflows: [{ symbol: "ETH", amount: parseEther("0.025"), decimals: 18 }] },
        ledger,
    );
    assert.ok(windowed.deny.some((d) => d.startsWith("outflow_limit:110.00"))); // $60 used + $50
    const missingAgent = checkAgentPolicy(policy(undefined), { ...input, targets: [], outflows: [] }, ledger);
    assert.equal(missingAgent.mode, "guard");
});

test("request store persists, expires stale approvals on reload, and keeps terminal states final", () => {
    const file = join(temp, "requests.jsonl");
    const store = new RequestStore(file);
    const pending = store.create({
        kind: "sign_message",
        chainId: 1,
        account: BOB,
        summary: "x",
        reasons: [],
        warnings: [],
    });
    const done = store.create({
        kind: "sign_message",
        chainId: 1,
        account: BOB,
        summary: "y",
        reasons: [],
        warnings: [],
    });
    store.update(done.pollingId, { state: "signed" });
    assert.throws(() => store.update(done.pollingId, { state: "failed" }), /already signed/);
    const reloaded = new RequestStore(file);
    assert.equal(reloaded.get(pending.pollingId)!.state, "expired");
    assert.equal(reloaded.get(done.pollingId)!.state, "signed");
});

test("EIP-7702: authorization recovers to the signer; type-4 tx round-trips and signs over its fields", () => {
    const wallet = Wallet.createRandom();
    const key = new SigningKey(wallet.privateKey);
    const auth = signAuthorization(key, 84532n, CAROL, 5n);
    assert.equal(
        recoverAddress(authorizationDigest(84532n, CAROL, 5n), {
            r: auth.r,
            s: auth.s,
            yParity: auth.yParity as 0 | 1,
        }),
        wallet.address,
    );
    const tx = {
        chainId: 84532n,
        nonce: 4n,
        maxPriorityFeePerGas: 1n,
        maxFeePerGas: 2n,
        gasLimit: 100_000n,
        to: wallet.address,
        value: 0n,
        data: "0x",
        authorizationList: [auth],
    };
    const { raw } = signSetCodeTx(key, tx);
    const decoded = decodeSetCodeTx(raw);
    assert.equal(decoded.to, wallet.address);
    assert.deepEqual(decoded.authorizations, [{ chainId: 84532n, address: getAddress(CAROL), nonce: 5n }]);
    assert.notEqual(signingHash(tx), signingHash({ ...tx, authorizationList: [{ ...auth, address: BOB }] }));
    assert.throws(() => Transaction.from(raw)); // ethers 6.13 cannot parse type 4: why this module exists
    assert.equal(delegatedTo(`0xef0100${CAROL.slice(2).toLowerCase()}`), getAddress(CAROL));
    assert.equal(delegatedTo("0x6080"), undefined);
});

test("caveats: terms layouts match the enforcers; permission contexts round-trip", () => {
    const contracts: DelegationContracts = {
        delegationManager: BOB,
        statelessDeleGator: CAROL,
        enforcers: Object.fromEntries(
            [
                "NativeTokenPeriodTransferEnforcer",
                "ERC20TransferAmountEnforcer",
                "AllowedTargetsEnforcer",
                "AllowedMethodsEnforcer",
                "TimestampEnforcer",
                "LimitedCallsEnforcer",
                "ValueLteEnforcer",
            ].map((name, i) => [name, `0x${String(i + 1).padStart(40, "0")}`]),
        ),
    };
    const periodic = caveatsFor(
        {
            type: "native-token-periodic",
            amount: 5n,
            periodSeconds: 60,
            startTimestamp: 7,
            allowedTargets: [BOB, CAROL],
            allowedMethods: ["transfer(address,uint256)"],
            validUntil: 99,
            maxCalls: 3,
            maxValueWei: 1n,
        },
        contracts,
    );
    assert.equal((periodic[0]!.terms.length - 2) / 2, 96); // packed uint256 x3
    assert.equal((periodic[1]!.terms.length - 2) / 2, 40); // two packed addresses
    assert.equal(periodic[2]!.terms, "0xa9059cbb");
    assert.equal((periodic[3]!.terms.length - 2) / 2, 32); // ValueLte uint256
    assert.equal((periodic[4]!.terms.length - 2) / 2, 32); // uint128 + uint128
    const erc20 = caveatsFor({ type: "erc20-token-allowance", amount: 9n, token: TOKEN }, contracts);
    assert.equal((erc20[0]!.terms.length - 2) / 2, 52); // address + uint256 packed
    assert.throws(() => caveatsFor({ type: "erc20-token-periodic", amount: 1n }, contracts), /need a token/);
    assert.throws(() => caveatsFor({ type: "native-token-allowance", amount: 0n }, contracts), /greater than zero/);
    assert.throws(
        () => caveatsFor({ type: "native-token-allowance", amount: 1n }, contracts),
        /NativeTokenTransferAmountEnforcer is not deployed/,
    );
    const d = { ...newDelegation(BOB, CAROL, periodic), signature: "0x1234" };
    assert.deepEqual(decodePermissionContext(encodePermissionContext([d])), [d]);
});

test("x402 helpers: only https or localhost http; network names map to chains", () => {
    assert.ok(urlAllowed("https://api.example.com/x"));
    assert.ok(urlAllowed("http://127.0.0.1:4021/weather"));
    assert.equal(urlAllowed("http://example.com/"), undefined);
    assert.equal(urlAllowed("https://user:pass@example.com/"), undefined);
    assert.equal(urlAllowed("file:///etc/passwd"), undefined);
    assert.equal(chainIdForNetwork("base-sepolia"), 84532);
    assert.equal(chainIdForNetwork("eip155:84532"), 84532);
    assert.equal(chainIdForNetwork("mars"), undefined);
});

test("outflow reservations: a concurrent action sees in-flight outflow; release and record settle it", () => {
    const ledger = new OutflowLedger(join(temp, "reserve.jsonl"));
    const p = policy({
        mode: "guard",
        allowlists: { addresses: [BOB], tokenRecipients: [] },
        outflow: { windowHours: 24, limitUsd: "100" },
        prices: { ETH: "2000" },
    });
    const input = {
        chainId: 84532,
        targets: [BOB],
        tokenRecipients: [],
        tokens: [],
        outflows: [{ symbol: "ETH", amount: parseEther("0.03"), decimals: 18 }],
        savedContacts: [],
    };
    const first = checkAgentPolicy(p, input, ledger);
    assert.deepEqual(first.deny, []);
    ledger.reserve("a", first.outflowUsd!);
    // $60 in flight + $60 more > $100: the second concurrent action is refused.
    const second = checkAgentPolicy(p, input, ledger);
    assert.ok(
        second.deny.some((d) => d.startsWith("outflow_limit:120.00")),
        JSON.stringify(second),
    );
    // The send-time re-check of the first action does not count its own reservation.
    assert.deepEqual(checkAgentPolicy(p, input, ledger, Date.now(), "a").deny, []);
    ledger.release("a");
    assert.deepEqual(checkAgentPolicy(p, input, ledger).deny, []);
    ledger.reserve("b", 60);
    ledger.record("b-request", 60);
    ledger.release("b");
    assert.equal(ledger.windowUsd(24), 60, "recorded once, reservation gone");
});

test("dependent calls: a re-estimated tx is used only within every approved fee field", () => {
    const approved = {
        gasLimit: 100_000n,
        maxFeePerGas: 10n,
        maxPriorityFeePerGas: 2n,
        feeWei: 1_000_000n,
    } as PreparedPayment;
    const cap = 10_000_000n;
    assert.equal(withinApprovedFees({ ...approved, gasLimit: 90_000n, feeWei: 900_000n }, approved, cap), true);
    assert.equal(
        withinApprovedFees({ ...approved, gasLimit: 90_000n, maxFeePerGas: 50n, feeWei: 4_500_000n }, approved, cap),
        false,
        "gas price spike",
    );
    assert.equal(withinApprovedFees({ ...approved, maxPriorityFeePerGas: 3n }, approved, cap), false, "tip raised");
    assert.equal(
        withinApprovedFees({ ...approved, gasLimit: 120_000n, feeWei: 1_200_000n }, approved, cap),
        false,
        "more gas",
    );
    assert.equal(withinApprovedFees(approved, approved, 999_999n), false, "above the signed fee cap");
});

test("delegation grants: worst-case window exposure includes the period before a reset", () => {
    assert.equal(grantWindowExposure({ periodic: false, amount: 100, periodHours: 1, windowHours: 24 }), 100);
    assert.equal(grantWindowExposure({ periodic: true, amount: 10, periodHours: 1, windowHours: 24 }), 250);
    assert.equal(
        grantWindowExposure({ periodic: true, amount: 10, periodHours: 1, windowHours: 24, expiresInHours: 3 }),
        30,
    );
    assert.equal(grantWindowExposure({ periodic: true, amount: 100, periodHours: 24, windowHours: 24 }), 200);
    assert.equal(grantWindowExposure({ periodic: true, amount: 10, periodHours: 48, windowHours: 24 }), 20);
});

test("outflow damage is a hard denial, even in beast mode", () => {
    const file = join(temp, "damaged-outflow.jsonl");
    const ledger = new OutflowLedger(file);
    const p = policy({
        mode: "beast",
        allowlists: { addresses: [], tokenRecipients: [] },
        outflow: { windowHours: 24, limitUsd: "100" },
        prices: { ETH: "100" },
    });
    for (const row of [
        '{"ts":123,"usd":100',
        '{"ts":123,"usd":100}\n',
        '{"ts":123,"usd":-100,"id":"x"}\n',
        '{"ts":123,"usd":null,"id":"x"}\n',
    ]) {
        writeFileSync(file, row);
        assert.throws(() => ledger.windowUsd(24), /ledger/i);
        const result = checkAgentPolicy(
            p,
            {
                chainId: 84532,
                targets: [],
                tokenRecipients: [],
                tokens: [],
                outflows: [{ symbol: "ETH", amount: parseEther("0.01"), decimals: 18 }],
                savedContacts: [],
            },
            ledger,
        );
        assert.ok(result.deny.includes("outflow_ledger_unreadable"));
    }
});

test("a durable grant counts on restart through expiry plus the current rolling window", () => {
    const file = join(temp, "grant-outflow.jsonl");
    const h = 3600_000;
    const startsAt = 100 * h;
    const expiresAt = startsAt + 72 * h;
    const first = new OutflowLedger(file);
    first.locked(() =>
        first.recordLocked({
            id: "grant",
            ts: startsAt,
            usd: 100,
            grant: { startsAt, expiresAt, periodMs: 24 * h },
        }),
    );
    const restarted = new OutflowLedger(file);
    assert.equal(restarted.windowUsd(24, startsAt + 50 * h), 200);
    assert.equal(restarted.windowUsd(48, expiresAt + 24 * h), 300);
    assert.equal(restarted.windowUsd(24, expiresAt + 24 * h + 1), 0);
    restarted.locked(() =>
        restarted.recordLocked({
            id: "unpriced-grant",
            ts: startsAt,
            usd: null,
            unpriced: true,
            grant: { startsAt, expiresAt },
        }),
    );
    assert.equal(first.windowUsd(24, expiresAt), Infinity);
    assert.equal(first.windowUsd(24, expiresAt + 24 * h + 1), 0);
});

test("approval window: long lines wrap instead of being cut; overflow is detected; hidden unicode is shown", () => {
    const wrapped = windowLines(["x".repeat(650)]);
    assert.deepEqual(
        wrapped.map((l) => l.length),
        [300, 300, 50],
    );
    assert.equal(wrapped.join(""), "x".repeat(650));
    assert.equal(fitsWindow(Array.from({ length: MAX_WINDOW_LINES }, () => "ok")), true);
    assert.equal(fitsWindow([...Array.from({ length: MAX_WINDOW_LINES - 1 }, () => "ok"), "y".repeat(301)]), false);
    assert.equal(revealInvisible("pay\u202eevil\u200b"), "pay\\u{202e}evil\\u{200b}");
});

test("x402 domain: taken from the token and checked against DOMAIN_SEPARATOR; seller mismatches refused", async () => {
    const token = { address: TOKEN, symbol: "USDC" };
    const real = { name: "USD Coin", version: "2", chainId: 84532, verifyingContract: getAddress(TOKEN) };
    const separator = TypedDataEncoder.hashDomain(real);
    const chain = { name: async () => "USD Coin", version: async () => "2", separator: async () => separator };

    const ok = await resolveTokenDomain(chain, token, 84532, { name: "USD Coin", version: "2" });
    assert.deepEqual(ok.deny, []);
    assert.equal(ok.verifiedBy, "DOMAIN_SEPARATOR");
    assert.deepEqual(ok.domain, real);

    const lying = await resolveTokenDomain(chain, token, 84532, { name: "Totally USDC", version: "9" });
    assert.ok(lying.deny.some((d) => d.startsWith("x402_domain_name_mismatch")));
    assert.ok(lying.deny.some((d) => d.startsWith("x402_domain_version_mismatch")));

    // No name/version on-chain: seller values are used, but the separator still has to match.
    const noGetters = { separator: async () => separator };
    assert.ok(
        (await resolveTokenDomain(noGetters, token, 84532, { name: "Fake", version: "2" })).deny.includes(
            "x402_domain_separator_mismatch",
        ),
    );

    // Neither on-chain getter nor a signed pin: the seller's metadata alone is refused.
    const unverifiable = await resolveTokenDomain({}, token, 84532, { name: "USD Coin", version: "2" });
    assert.equal(unverifiable.verifiedBy, undefined);
    assert.ok(unverifiable.deny.includes("x402_domain_unverified"));

    // Pinned in the signed policy: accepted, and the seller must agree with the pin.
    const pinned = await resolveTokenDomain(
        {},
        token,
        84532,
        { name: "USD Coin", version: "2" },
        { name: "USD Coin", version: "2" },
    );
    assert.deepEqual(pinned.deny, []);
    assert.equal(pinned.verifiedBy, "policy");
    assert.deepEqual(pinned.domain, real);
    const sellerDisagrees = await resolveTokenDomain(
        {},
        token,
        84532,
        { name: "Other", version: "2" },
        { name: "USD Coin", version: "2" },
    );
    assert.ok(sellerDisagrees.deny.some((d) => d.startsWith("x402_domain_name_mismatch")));
    // A pin that contradicts the chain is refused too.
    const wrongPin = await resolveTokenDomain(chain, token, 84532, undefined, { name: "Wrong", version: "2" });
    assert.ok(wrongPin.deny.includes("x402_domain_policy_mismatch"));
});

// ---------- raw-transaction effects, typed-data primary type, signed token caps ----------

const ME = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const ROUTER = getAddress("0x00000000000000000000000000000000000000aa");
const VAULT = getAddress("0x00000000000000000000000000000000000000bb");
const NFT = getAddress("0x00000000000000000000000000000000000000cc");
const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11";
const RAW = new Interface([
    "function transferFrom(address from, address to, uint256 amount)",
    "function transfer(address to, uint256 amount)",
    "function safeTransferFrom(address from, address to, uint256 tokenId)",
    "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
    "function withdraw(uint256 assets, address receiver, address owner)",
    "function redeem(uint256 shares, address receiver, address owner)",
    "function aggregate3((address target, bool allowFailure, bytes callData)[] calls)",
    "function execute(bytes32 mode, bytes executionData)",
    "function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)",
    "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params)",
    "function unwrapWETH9(uint256 amountMinimum, address recipient)",
    "function multicall(uint256 deadline, bytes[] data)",
]);
const BATCH_MODE = `0x01${"00".repeat(31)}`;
const batch7821 = (calls: Array<{ to: string; value: bigint; data: string }>) =>
    RAW.encodeFunctionData("execute", [
        BATCH_MODE,
        new Interface(["function f((address to, uint256 value, bytes data)[] calls)"])
            .encodeFunctionData("f", [calls.map((c) => [c.to, c.value, c.data])])
            .replace(/^0x[0-9a-f]{8}/, "0x"),
    ]);
const aggregate = (calls: Array<{ to: string; data: string }>) =>
    RAW.encodeFunctionData("aggregate3", [calls.map((c) => [c.to, false, c.data])]);

test("effects: V2 swap shows amount, path and recipient; the recipient and amountIn reach the policy", () => {
    const data = RAW.encodeFunctionData("swapExactTokensForTokens", [5_000_000n, 1n, [TOKEN, BOB], CAROL, 9n]);
    const decoded = decodeCalldata(data);
    assert.match(decoded.summary, /5000000 base units/);
    assert.match(decoded.summary, new RegExp(`recipient ${CAROL}`));
    const effects = callEffects({ to: ROUTER, value: 0n, data }, ME);
    assert.deepEqual(effects.recipients, [CAROL]);
    assert.deepEqual(
        effects.outflows.map((o) => [o.asset, o.amount]),
        [[getAddress(TOKEN), 5_000_000n]],
    );
    assert.deepEqual(effects.targets, [getAddress(ROUTER)]);
    assert.deepEqual(effects.unresolved, []);
});

test("effects: ERC-4626 exits name the receiver; to yourself they are not an outflow", () => {
    const toCarol = callEffects(
        { to: VAULT, value: 0n, data: RAW.encodeFunctionData("withdraw", [7n, CAROL, ME]) },
        ME,
    );
    assert.deepEqual(toCarol.recipients, [CAROL]);
    assert.deepEqual(toCarol.outflows, [
        { asset: VAULT_ASSETS, amount: 7n, recipient: CAROL, vault: getAddress(VAULT) },
    ]);
    assert.match(decodeCalldata(RAW.encodeFunctionData("redeem", [3n, CAROL, ME])).summary, /receiver/);
    const toMe = callEffects({ to: VAULT, value: 0n, data: RAW.encodeFunctionData("redeem", [3n, ME, ME]) }, ME);
    assert.deepEqual(toMe.recipients, []);
    assert.deepEqual(toMe.outflows, []);
});

test("effects: transferFrom and ERC-721 safeTransferFrom are recipient transfers", () => {
    const own = callEffects(
        { to: TOKEN, value: 0n, data: RAW.encodeFunctionData("transferFrom", [ME, CAROL, 9n]) },
        ME,
    );
    assert.deepEqual(own.recipients, [CAROL]);
    assert.deepEqual(own.outflows, [{ asset: getAddress(TOKEN), amount: 9n, recipient: CAROL }]);
    // Someone else's allowance: still a recipient check, not this wallet's outflow.
    const theirs = callEffects(
        { to: TOKEN, value: 0n, data: RAW.encodeFunctionData("transferFrom", [BOB, CAROL, 9n]) },
        ME,
    );
    assert.deepEqual(theirs.recipients, [CAROL]);
    assert.deepEqual(theirs.outflows, []);
    const nft = callEffects(
        { to: NFT, value: 0n, data: RAW.encodeFunctionData("safeTransferFrom", [ME, CAROL, 42n]) },
        ME,
    );
    assert.deepEqual(nft.recipients, [CAROL]);
    assert.deepEqual(nft.tokens, [getAddress(NFT)]);
    assert.deepEqual(nft.outflows, [{ asset: getAddress(NFT), amount: 1n, recipient: CAROL, nft: true }]);
    assert.match(decodeCalldata(RAW.encodeFunctionData("safeTransferFrom", [ME, CAROL, 42n])).summary, /NFT #42/);
});

test("effects: nested Multicall3 and ERC-7821 calls are walked for targets, recipients, values and outflows", () => {
    const inner = aggregate([{ to: TOKEN, data: RAW.encodeFunctionData("transfer", [CAROL, 11n]) }]);
    const data = batch7821([
        { to: BOB, value: 5n, data: "0x" },
        { to: MULTICALL3, value: 0n, data: inner },
    ]);
    const effects = callEffects({ to: ME, value: 0n, data }, ME);
    assert.deepEqual(effects.recipients, [CAROL]);
    assert.ok(effects.targets.includes(getAddress(BOB)) && effects.targets.includes(getAddress(MULTICALL3)));
    assert.deepEqual(
        effects.outflows.map((o) => [o.asset, o.amount]),
        [
            ["native", 5n],
            [getAddress(TOKEN), 11n],
        ],
    );
    assert.deepEqual(effects.selfCalls, ["ERC7821.execute"]);
    assert.deepEqual(effects.unresolved, []);
});

test("effects: a batch nested past the depth limit, an unknown inner call or an unsupported mode is unresolved", () => {
    const leaf = aggregate([{ to: TOKEN, data: RAW.encodeFunctionData("transfer", [CAROL, 1n]) }]);
    const deep = aggregate([{ to: MULTICALL3, data: aggregate([{ to: MULTICALL3, data: leaf }]) }]);
    const effects = callEffects({ to: MULTICALL3, value: 0n, data: deep }, ME);
    assert.ok(
        effects.unresolved.some((r) => r.startsWith("batch_not_decoded:nested_too_deep")),
        JSON.stringify(effects),
    );
    const unknown = callEffects({ to: MULTICALL3, value: 0n, data: aggregate([{ to: BOB, data: "0xdeadbeef" }]) }, ME);
    assert.ok(unknown.unresolved.some((r) => r.startsWith("unknown_function:0xdeadbeef")));
    const opData = RAW.encodeFunctionData("execute", [`0x01${"00".repeat(5)}78210001${"00".repeat(22)}`, "0x"]);
    assert.ok(
        callEffects({ to: BOB, value: 0n, data: opData }, ME).unresolved.some((r) =>
            r.includes("erc7821_mode_unsupported"),
        ),
    );
    // 1-3 bytes reach a fallback: not a plain transfer.
    assert.deepEqual(decodeCalldata("0x01").risks, ["unknown_selector"]);
});

test("effects: DelegationManager calls are found at any depth", () => {
    const redeem = RAW.encodeFunctionData("redeemDelegations", [[], [], []]);
    const nested = aggregate([{ to: BOB, data: redeem }]);
    assert.deepEqual(callEffects({ to: MULTICALL3, value: 0n, data: nested }, ME).delegationCalls, [
        "DelegationManager.redeemDelegations",
    ]);
});

test("effects: a V3 router multicall paying the router and unwrapping to yourself has no third-party recipient", () => {
    const path = `${TOKEN}${"000bb8"}${BOB.slice(2)}`.toLowerCase();
    const swap = RAW.encodeFunctionData("exactInput", [[path, ROUTER, 100n, 1n]]);
    const unwrap = RAW.encodeFunctionData("unwrapWETH9", [1n, ME]);
    const effects = callEffects(
        { to: ROUTER, value: 0n, data: RAW.encodeFunctionData("multicall", [9n, [swap, unwrap]]) },
        ME,
    );
    assert.deepEqual(effects.recipients, []);
    assert.deepEqual(
        effects.outflows.map((o) => [o.asset, o.amount]),
        [[getAddress(TOKEN), 100n]],
    );
    // Paid with ETH: the WETH leg is the attached value, not a second outflow.
    const ethIn = callEffects({ to: ROUTER, value: 100n, data: RAW.encodeFunctionData("multicall", [9n, [swap]]) }, ME);
    assert.deepEqual(
        ethIn.outflows.map((o) => o.asset),
        ["native"],
    );
});

test("trace merge: the larger amount per asset wins and every disagreement is reported", () => {
    const info = (key: string) =>
        key === "native" ? { symbol: "ETH", decimals: 18 } : { symbol: "USDC", decimals: 6 };
    const merged = mergeTracedOutflows(
        [
            { symbol: "USDC", amount: 0n, decimals: 6, asset: TOKEN },
            { symbol: "ETH", amount: 5n, decimals: 18, asset: "native" },
        ],
        new Map([
            [TOKEN.toLowerCase(), { amount: 70n, nft: false, recipient: CAROL }],
            ["native", { amount: 5n, nft: false, recipient: BOB }],
            [NFT.toLowerCase(), { amount: 1n, nft: true, recipient: CAROL }],
        ]),
        info,
    );
    assert.deepEqual(
        merged.outflows.map((o) => [o.symbol, o.amount]),
        [
            ["USDC", 70n],
            ["ETH", 5n],
            [`NFT:${NFT.toLowerCase()}`, 1n],
        ],
    );
    assert.equal(merged.lines.length, 2);
    assert.match(merged.lines[0]!, /calldata 0, simulation 70/);
    assert.ok(merged.warnings.every((w) => w.startsWith("decode_trace_mismatch:")));
});

test("typed data: a primaryType that is not the signed struct, or ambiguous types, are refused as malicious", () => {
    const permitTypes = {
        Permit: [
            { name: "owner", type: "address" },
            { name: "spender", type: "address" },
            { name: "value", type: "uint256" },
        ],
    };
    const message = { owner: ME, spender: CAROL, value: MaxUint256.toString() };
    const spoof = { domain: { chainId: 84532 }, types: permitTypes, primaryType: "Mail", message };
    assert.match(String((signedPrimaryType(spoof) as { error: string }).error), /does not match.*"Permit"/);
    const decoded = decodeTypedData(spoof);
    assert.deepEqual(decoded.risks, ["primary_type_mismatch"]);
    assert.equal(
        assessTypedData(
            decoded,
            84532,
            () => true,
            () => false,
        ).level,
        "malicious",
    );
    const ambiguous = {
        domain: { chainId: 84532 },
        types: { ...permitTypes, Mail: [{ name: "text", type: "string" }] },
        message,
    };
    assert.ok("error" in signedPrimaryType(ambiguous));
    // Without a label, or with the right one, the derived struct is used.
    assert.deepEqual(signedPrimaryType({ ...spoof, primaryType: undefined }), { primaryType: "Permit" });
    assert.equal(decodeTypedData({ ...spoof, primaryType: "Permit" }).kind, "permit");
});

test("token caps: disabled token, per-tx and daily caps are hard limits; unlisted outflows are findings", () => {
    const ledger = new Ledger(join(temp, "caps-ledger.jsonl"));
    const signed: Policy = {
        ...policy(undefined),
        perTxCapWei: parseEther("1").toString(),
        dailyCapWei: parseEther("1.5").toString(),
        tokens: [
            { chainId: 84532, address: TOKEN, symbol: "USDC", decimals: 6, maxPerTx: "100", maxDaily: "150" },
            { chainId: 84532, address: BOB, symbol: "DAI", decimals: 18, maxPerTx: "0", maxDaily: "0" },
        ],
    };
    const check = (outflows: Parameters<typeof checkTokenCaps>[1]["outflows"], reservation?: string) =>
        checkTokenCaps(signed, { chainId: 84532, nativeSymbol: "ETH", outflows }, ledger, reservation);
    assert.deepEqual(check([{ symbol: "DAI", amount: 1n, decimals: 18, asset: BOB }]).deny, ["token_disabled:DAI"]);
    assert.deepEqual(check([{ symbol: "USDC", amount: 101n, decimals: 6, asset: TOKEN }]).deny, [
        "token_per_tx_cap:USDC",
    ]);
    assert.deepEqual(check([{ symbol: "ETH", amount: parseEther("2"), decimals: 18 }]).deny, [
        "native_per_tx_cap:ETH",
        "native_daily_cap:ETH",
    ]);
    // Two items of one token in one action are summed.
    const split = check([
        { symbol: "USDC", amount: 60n, decimals: 6, asset: TOKEN },
        { symbol: "USDC", amount: 60n, decimals: 6, asset: TOKEN },
    ]);
    assert.deepEqual(split.deny, ["token_per_tx_cap:USDC"]);
    // The daily cap reads the same ledger as prepare_payment, plus in-flight reservations.
    ledger.record({
        ts: Date.now(),
        id: "earlier",
        kind: "transfer_erc20",
        chainId: 84532,
        token: "USDC",
        to: BOB,
        value: "100",
        fee: "0",
        txHash: "0x",
    });
    assert.deepEqual(check([{ symbol: "USDC", amount: 60n, decimals: 6, asset: TOKEN }]).deny, [
        "token_daily_cap:USDC",
    ]);
    ledger.reserve("other:USDC", 40n, "USDC", 84532);
    assert.deepEqual(check([{ symbol: "USDC", amount: 20n, decimals: 6, asset: TOKEN }]).deny, [
        "token_daily_cap:USDC",
    ]);
    // An action's own reservation does not count against itself.
    assert.deepEqual(check([{ symbol: "USDC", amount: 10n, decimals: 6, asset: TOKEN }], "other").deny, []);
    ledger.release("other:USDC");
    // A grant: one redemption against maxPerTx, its 24h worst case against maxDaily.
    assert.deepEqual(check([{ symbol: "USDC", amount: 30n, decimals: 6, asset: TOKEN, dailyAmount: 90n }]).deny, [
        "token_daily_cap:USDC",
    ]);
    const unlisted = check([{ symbol: "MEME", amount: 1n, decimals: 18, asset: CAROL }]);
    assert.deepEqual(unlisted, { deny: [], findings: [`token_not_in_policy:${CAROL}`], charges: [] });
    const vetted = checkTokenCaps(
        signed,
        {
            chainId: 84532,
            nativeSymbol: "ETH",
            outflows: [{ symbol: "MEME", amount: 1n, decimals: 18, asset: CAROL }],
            extraAllowed: [CAROL],
        },
        ledger,
    );
    assert.deepEqual(vetted.findings, []);
    const ok = check([{ symbol: "USDC", amount: 40n, decimals: 6, asset: TOKEN, recipient: BOB }]);
    assert.deepEqual(ok.charges, [{ kind: "transfer_erc20", token: "USDC", amount: 40n, recipient: BOB }]);
    writeFileSync(join(temp, "caps-ledger.jsonl"), "{broken\n");
    assert.deepEqual(check([{ symbol: "USDC", amount: 1n, decimals: 6, asset: TOKEN }]).deny, ["ledger_unreadable"]);
});
