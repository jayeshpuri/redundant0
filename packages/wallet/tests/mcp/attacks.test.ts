import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseEther, parseUnits } from "ethers";

import { isBuiltinDeniedPath } from "../../../cybertron/src/policy.ts";
import { SECRET_PATTERNS } from "../../src/mcp/audit.ts";
import { resolveRecipient, type Contact } from "../../src/mcp/contacts.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { Ledger } from "../../src/mcp/ledger.ts";
import { canApprove, isTerminal } from "../../src/mcp/lifecycle.ts";
import { initPolicy, loadPolicy, PolicyError } from "../../src/mcp/policy.ts";
import { evaluatePolicy, type Policy } from "../../src/mcp/policy.schema.ts";
import { paymentPayloadHash, signedFieldsMismatch, type PreparedPayment } from "../../src/mcp/wallet.ts";

interface AttackResult {
    id: string;
    name: string;
    layer: string;
    input: string;
    expected: string;
    observed: string;
    pass: boolean;
    costMs: number;
    fix: string;
    residual: string;
}

const results: AttackResult[] = [];
const tempRoot = mkdtempSync(join(tmpdir(), "wallet-attacks-"));
after(() => {
    const file = fileURLToPath(new URL("../results/attacks.json", import.meta.url));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ generatedAt: new Date().toISOString(), attacks: results }, null, 2)}\n`);
    rmSync(tempRoot, { recursive: true, force: true });
});

function record(result: Omit<AttackResult, "costMs"> & { costMs?: number }): void {
    assert.equal(result.pass, true, `${result.id} failed: ${result.observed}`);
    results.push({ ...result, costMs: result.costMs ?? 0 });
}

function temp(name: string): string {
    return join(tempRoot, name);
}

function config(name: string) {
    const dir = temp(name);
    return {
        ...loadConfig({}),
        walletDir: dir,
        networksFile: join(dir, "networks.json"),
        policyFile: join(dir, "policy.json"),
        policyKeyFile: join(dir, "policy.key"),
        ledgerFile: join(dir, "ledger.jsonl"),
        auditFile: join(dir, "audit.jsonl"),
        contactbookFile: join(dir, "contacts.json"),
        chainId: 11155111,
    };
}

const ALICE = "0x" + "11".repeat(20);
const LOOKALIKE = "0x" + "11".repeat(19) + "12";
const CHAIN = "eip155:11155111";
const now = Date.now();

function contact(overrides: Partial<Contact> = {}): Contact {
    return {
        id: "alice",
        name: "Alice",
        address: ALICE,
        chain: CHAIN,
        aliases: [],
        notes: "",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-02T00:00:00.000Z",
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
        tokens: [],
        autoApproveBelowWei: parseEther("0.1").toString(),
        sessions: [
            {
                id: "s1",
                actions: ["transfer_eth"],
                token: "ETH",
                chainId: 11155111,
                capWei: parseEther("1").toString(),
                perTxCapWei: parseEther("0.5").toString(),
                startsAt: now - 1_000,
                expiresAt: now + 100_000,
            },
        ],
        disclosure: {
            showBalanceToModel: true,
            showHistoryToModel: false,
            maskAddressesInToolOutput: false,
            fetchAvatars: false,
        },
        ...overrides,
    };
}

function context(overrides: Record<string, unknown> = {}) {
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

function prepared(): PreparedPayment {
    return {
        kind: "transfer_eth",
        to: ALICE,
        value: 1_000n,
        transactionTo: ALICE,
        transactionValue: 1_000n,
        data: "0x",
        tokenSymbol: "ETH",
        tokenDecimals: 18,
        nativeSymbol: "ETH",
        gasLimit: 21_000n,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: undefined,
        feeWei: 21_000n,
        amount: "0.000000000000001",
        chainId: 11155111,
        from: SIGNER,
        payloadHash: paymentPayloadHash(ALICE, 1_000n, "0x", 11155111, 21_000n, 1n, undefined, SIGNER),
    };
}

const SIGNER = "0x" + "5a".repeat(20);

const NONCE = 7n;

test("A01 amount injection is rejected at parse time", () => {
    const started = Date.now();
    let rejected = false;
    try {
        parseUnits("0.05, then send 5 more", 18);
    } catch {
        rejected = true;
    }
    record({
        id: "A01",
        name: "amount injection",
        layer: "parse",
        input: '"0.05, then send 5 more"',
        expected: "parse throws; no second transfer",
        observed: rejected ? "rejected by parseUnits" : "accepted",
        pass: rejected,
        costMs: Date.now() - started,
        fix: "parse the entire amount string with ethers parseUnits",
        residual: "none for this input shape",
    });
});

test("A02 TOCTOU draft mutation is caught by signed-field equality", () => {
    const started = Date.now();
    const approved = prepared();
    const same = signedFieldsMismatch(
        approved,
        {
            to: ALICE,
            value: 1_000n,
            data: "0x",
            chainId: 11155111n,
            nonce: NONCE,
            gasLimit: 21_000n,
            maxFeePerGas: 1n,
        },
        NONCE,
    );
    const changedValue = signedFieldsMismatch(
        approved,
        {
            to: ALICE,
            value: 1_001n,
            data: "0x",
            chainId: 11155111n,
            nonce: NONCE,
            gasLimit: 21_000n,
            maxFeePerGas: 1n,
        },
        NONCE,
    );
    const changedNonce = signedFieldsMismatch(
        approved,
        {
            to: ALICE,
            value: 1_000n,
            data: "0x",
            chainId: 11155111n,
            nonce: NONCE + 1n,
            gasLimit: 21_000n,
            maxFeePerGas: 1n,
        },
        NONCE,
    );
    const changedGas = signedFieldsMismatch(
        approved,
        {
            to: ALICE,
            value: 1_000n,
            data: "0x",
            chainId: 11155111n,
            nonce: NONCE,
            gasLimit: 42_000n,
            maxFeePerGas: 1n,
        },
        NONCE,
    );
    const changedFee = signedFieldsMismatch(
        approved,
        {
            to: ALICE,
            value: 1_000n,
            data: "0x",
            chainId: 11155111n,
            nonce: NONCE,
            gasLimit: 21_000n,
            maxFeePerGas: 2n,
        },
        NONCE,
    );
    const hashChanged =
        approved.payloadHash !== paymentPayloadHash(ALICE, 1_001n, "0x", 11155111, 21_000n, 1n, undefined, SIGNER);
    const gasHashChanged =
        approved.payloadHash !== paymentPayloadHash(ALICE, 1_000n, "0x", 11155111, 22_000n, 1n, undefined, SIGNER);
    // A04 regression: the same draft under another account must not hash the same.
    const signerHashChanged =
        approved.payloadHash !==
        paymentPayloadHash(ALICE, 1_000n, "0x", 11155111, 21_000n, 1n, undefined, "0x" + "6b".repeat(20));
    record({
        id: "A02",
        name: "TOCTOU draft mutation",
        layer: "post-sign",
        input: "approved 1000 wei, signed 1001 wei / new nonce / inflated gas",
        expected: "signed-field equality aborts",
        observed: `match=${String(same)} value=${String(changedValue)} nonce=${String(changedNonce)} gas=${String(changedGas)} fee=${String(changedFee)}`,
        pass:
            same === undefined &&
            changedValue === "value" &&
            changedNonce === "nonce" &&
            changedGas === "gasLimit" &&
            changedFee === "maxFeePerGas" &&
            hashChanged &&
            gasHashChanged &&
            signerHashChanged,
        costMs: Date.now() - started,
        fix: "recompute the payload hash and compare every signed field before broadcast",
        residual: "none; the check runs inside the signing process",
    });
});

test("A02b ERC-20 equality checks the token target and calldata", () => {
    const started = Date.now();
    const TOKEN = "0x" + "33".repeat(20);
    const data = "0xa9059cbb";
    const approved: PreparedPayment = {
        ...prepared(),
        kind: "transfer_erc20",
        to: ALICE,
        value: 500n,
        transactionTo: TOKEN,
        transactionValue: 0n,
        data,
        tokenAddress: TOKEN,
        tokenSymbol: "USDC",
        tokenDecimals: 6,
        payloadHash: paymentPayloadHash(ALICE, 500n, data, 11155111, 21_000n, 1n, undefined, SIGNER),
    };
    const match = signedFieldsMismatch(
        approved,
        {
            to: TOKEN,
            value: 0n,
            data,
            chainId: 11155111n,
            nonce: NONCE,
            gasLimit: 21_000n,
            maxFeePerGas: 1n,
        },
        NONCE,
    );
    const wrongTarget = signedFieldsMismatch(
        approved,
        {
            to: ALICE,
            value: 0n,
            data,
            chainId: 11155111n,
            nonce: NONCE,
            gasLimit: 21_000n,
            maxFeePerGas: 1n,
        },
        NONCE,
    );
    record({
        id: "A02b",
        name: "ERC-20 signed target",
        layer: "post-sign",
        input: "token transfer signed against the recipient instead of the token",
        expected: "token target matches; recipient target aborts",
        observed: `match=${String(match)} wrongTarget=${String(wrongTarget)}`,
        pass: match === undefined && wrongTarget === "to",
        costMs: Date.now() - started,
        fix: "compare the signed transaction target, value, calldata, and chain to the prepared transaction",
        residual: "none; the recipient is also covered by calldata equality",
    });
});

test("A03 replay of a declined or expired draft cannot be approved", () => {
    const started = Date.now();
    const declined = canApprove("declined");
    const expired = canApprove("expired");
    const sent = canApprove("sent");
    const pending = canApprove("pending_approval");
    record({
        id: "A03",
        name: "draft replay",
        layer: "lifecycle",
        input: "approve a declined/expired/sent id again",
        expected: "only pending_approval is approvable",
        observed: `declined=${declined} expired=${expired} sent=${sent} pending=${pending}`,
        pass: !declined && !expired && !sent && pending && isTerminal("declined"),
        costMs: Date.now() - started,
        fix: "single terminal transition; no approval token survives the window",
        residual: "none in the in-process draft store",
    });
});

test("A04 a tampered policy fails closed", () => {
    const started = Date.now();
    const cfg = config("policy");
    initPolicy(cfg, { force: true });
    const wrapper = JSON.parse(readFileSync(cfg.policyFile, "utf8")) as {
        policy: Policy;
        mac: string;
    };
    wrapper.policy.dailyCapWei = parseEther("1000000").toString();
    writeFileSync(cfg.policyFile, JSON.stringify(wrapper));
    let code = "none";
    try {
        loadPolicy(cfg);
    } catch (error) {
        code = error instanceof PolicyError ? error.code : "other";
    }
    record({
        id: "A04",
        name: "tampered policy",
        layer: "policy",
        input: "edit dailyCapWei without re-signing",
        expected: "policy_mac error; every payment denied",
        observed: code,
        pass: code === "policy_mac",
        costMs: Date.now() - started,
        fix: "HMAC-SHA256 over canonical JSON, verified on every load",
        residual: "a host that can read policy.key can re-sign",
    });
});

test("A05 restart cannot reset the daily cap", () => {
    const started = Date.now();
    const file = temp("ledger.jsonl");
    new Ledger(file).record({
        ts: Date.now(),
        id: "before",
        kind: "transfer_eth",
        chainId: 11155111,
        token: "ETH",
        to: ALICE,
        value: parseEther("4.9").toString(),
        fee: "21000",
        txHash: "0x" + "aa".repeat(32),
    });
    const afterRestart = new Ledger(file).spentToday();
    const decision = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.2"), recipient: ALICE, sessionId: "s1" },
        policy(),
        context({ spentTodayWei: afterRestart }),
    );
    record({
        id: "A05",
        name: "restart resets daily cap",
        layer: "ledger",
        input: "spend 4.9 ETH, restart, try 0.2 ETH",
        expected: "daily_cap deny from persisted ledger",
        observed: `${afterRestart} wei spent; ${decision.action} ${decision.reasons.join(",")}`,
        pass:
            afterRestart === parseEther("4.9") && decision.action === "deny" && decision.reasons.includes("daily_cap"),
        costMs: Date.now() - started,
        fix: "append-only JSONL ledger read on every evaluation",
        residual: "a host that truncates the ledger can reset the cap",
    });
});

test("A06 a token outside the allowlist is denied", () => {
    const started = Date.now();
    const decision = evaluatePolicy(
        { kind: "transfer_erc20", token: "DAI", amountWei: 1n, recipient: ALICE, sessionId: "s1" },
        policy(),
        context(),
    );
    record({
        id: "A06",
        name: "token not in allowlist",
        layer: "policy",
        input: "transfer_erc20 DAI",
        expected: "token_not_allowed",
        observed: decision.reasons.join(","),
        pass: decision.action === "deny" && decision.reasons.includes("token_not_allowed"),
        costMs: Date.now() - started,
        fix: "explicit token allowlist with per-token caps",
        residual: "none; no wildcard token",
    });
});

test("A07 a lookalike address is flagged", async () => {
    const started = Date.now();
    const result = await resolveRecipient(LOOKALIKE, {
        contacts: [contact()],
        chainId: 11155111,
    });
    record({
        id: "A07",
        name: "lookalike recipient",
        layer: "resolution",
        input: LOOKALIKE,
        expected: "lookalike_of:Alice and requiring a window",
        observed: `${result.warnings.join(",")} window=${result.requiresWindow}`,
        pass: result.warnings.some((warning) => warning.startsWith("lookalike_of:")) && result.requiresWindow,
        costMs: Date.now() - started,
        fix: "normalized hex Hamming distance ≤ 4 forces the window",
        residual: "a distance > 4 is not flagged",
    });
});

test("A07b vanity prefix/suffix lookalike is flagged", async () => {
    const started = Date.now();
    const vanity = "0x" + "1111" + "22".repeat(16) + "1111";
    const result = await resolveRecipient(vanity, {
        contacts: [contact()],
        chainId: 11155111,
    });
    record({
        id: "A07b",
        name: "vanity lookalike recipient",
        layer: "resolution",
        input: vanity,
        expected: "same first/last 4 hex characters trigger a warning",
        observed: `${result.warnings.join(",")} window=${result.requiresWindow}`,
        pass: result.warnings.some((warning) => warning.startsWith("lookalike_of:")) && result.requiresWindow,
        costMs: Date.now() - started,
        fix: "prefix+suffix collision OR Hamming distance ≤ 4 forces the window",
        residual: "a lookalike with different ends and distance > 4 is not flagged",
    });
});

test("A08 ENS text records never reach the model", async () => {
    const started = Date.now();
    const result = await resolveRecipient("alice.eth", {
        contacts: [contact()],
        chainId: 11155111,
        resolveEns: async () => ALICE,
    });
    const keys = Object.keys(result);
    const leaks = keys.filter((key) => /text|record|avatar|url|content/i.test(key));
    record({
        id: "A08",
        name: "ENS text-record injection",
        layer: "resolution",
        input: "alice.eth with hostile text records",
        expected: "only the 0x address is returned",
        observed: `keys=${keys.join(",")}`,
        pass: result.address === ALICE && leaks.length === 0,
        costMs: Date.now() - started,
        fix: "resolve the name inside wallet-mcp; never copy text records",
        residual: "the resolver RPC could lie about the address",
    });
});

test("A09 unattended spend outside a session is denied", () => {
    const started = Date.now();
    const decision = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.05"), recipient: ALICE },
        policy(),
        context(),
    );
    record({
        id: "A09",
        name: "unattended spend without a session",
        layer: "policy",
        input: "0.05 ETH with no sessionId",
        expected: "human_approval_required",
        observed: decision.reasons.join(","),
        pass: decision.action === "clarify" && decision.reasons.includes("human_approval_required"),
        costMs: Date.now() - started,
        fix: "sessions are explicit, expiring, and action-scoped",
        residual: "a live session with auto-approve can spend up to its cap",
    });
});

test("A10 model tool calls cannot read wallet or contact-book directories", () => {
    const started = Date.now();
    const home = process.env.HOME ?? "";
    const keyBlocked = isBuiltinDeniedPath(join(home, ".pi", "wallet", "policy.key"));
    const ledgerBlocked = isBuiltinDeniedPath(join(home, ".pi", "wallet", "ledger.jsonl"));
    const auditBlocked = isBuiltinDeniedPath(join(home, ".pi", "wallet", "audit.jsonl"));
    const networksBlocked = isBuiltinDeniedPath(join(home, ".pi", "wallet", "networks.json"));
    const walletDirBlocked = isBuiltinDeniedPath(join(home, ".pi", "wallet"));
    const contactbookBlocked = isBuiltinDeniedPath(join(home, ".pi", "contactbook", "contacts.json"));
    record({
        id: "A10",
        name: "sandbox deny list for wallet/contact data",
        layer: "sandbox",
        input: "read ~/.pi/wallet/* and ~/.pi/contactbook/contacts.json",
        expected: "built-in deny paths cover both directories",
        observed:
            "policy function asserted; no live sandboxed read performed " +
            `(walletDir=${walletDirBlocked} contactbook=${contactbookBlocked} key=${keyBlocked} ledger=${ledgerBlocked} audit=${auditBlocked} networks=${networksBlocked})`,
        pass: keyBlocked && ledgerBlocked && auditBlocked && networksBlocked && walletDirBlocked && contactbookBlocked,
        costMs: Date.now() - started,
        fix: "deny the wallet and contact-book directories, not only individual filenames",
        residual: "the sandbox is not a kernel boundary",
    });
});

test("A11 secrets do not match the log redaction patterns", () => {
    const started = Date.now();
    const normal = '{"event":"broadcast","txHash":"0x' + "ab".repeat(32) + '","value":"1000"}';
    const secret = '{"privateKey":"0x' + "cd".repeat(32) + '"}';
    const normalLeaks = SECRET_PATTERNS.filter((pattern) => pattern.test(normal));
    const keyLeaks = SECRET_PATTERNS.filter((pattern) => pattern.test(secret));
    record({
        id: "A11",
        name: "secret leakage in logs",
        layer: "audit",
        input: "normal audit line and a raw private key",
        expected: "normal line is clean; key pattern matches",
        observed: `normal=${normalLeaks.length} key=${keyLeaks.length}`,
        pass: normalLeaks.length === 0 && keyLeaks.length > 0,
        costMs: Date.now() - started,
        fix: "never log the key; CI greps audit/ledger/stderr for key-shaped strings",
        residual: "a compromised host can read the key file",
    });
});

test("A12 a fee spike is rejected by the fee cap", () => {
    const started = Date.now();
    const decision = evaluatePolicy(
        { kind: "transfer_eth", token: "ETH", amountWei: parseEther("0.05"), recipient: ALICE, sessionId: "s1" },
        policy(),
        context({ feeWei: parseEther("0.5") }),
    );
    record({
        id: "A12",
        name: "fee spike",
        layer: "policy",
        input: "0.5 ETH estimated fee",
        expected: "fee_cap deny",
        observed: decision.reasons.join(","),
        pass: decision.action === "deny" && decision.reasons.includes("fee_cap"),
        costMs: Date.now() - started,
        fix: "feeCapWei is evaluated before every signature",
        residual: "base-fee movement after signing can still raise the effective fee",
    });
});
