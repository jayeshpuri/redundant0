/**
 * wallet_send_transaction is no longer a policy escape hatch: nested calls,
 * swap/vault recipients, transferFrom and NFT transfers reach the allowlists;
 * outflows are charged against the signed per-token caps in the shared spend
 * ledger; delegation-framework and self calls are refused in every mode; and
 * EIP-712 payloads whose primaryType is not the signed struct are refused.
 * In-process fake Sepolia chain, real MCP server, fake Pi approval bridge.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { AbiCoder, Interface, MaxUint256, getAddress } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, loadPolicy, savePolicy } from "../../src/mcp/policy.ts";
import type { Policy } from "../../src/mcp/policy.schema.ts";
import {
    TEST_ADDR_0,
    TEST_ADDR_1,
    TEST_ADDR_2,
    TEST_KEY_0,
    call,
    connect,
    startFakeBridge,
    type FakeBridge,
} from "./helpers/harness.ts";
import { SEPOLIA, startFundedChain, type FakeChain } from "./helpers/fake-chain.ts";

const ME = TEST_ADDR_0;
const BOB = TEST_ADDR_1; // allowlisted
const CAROL = TEST_ADDR_2; // not allowlisted
const USDC = getAddress("0x00000000000000000000000000000000000000a1");
const DAI = getAddress("0x00000000000000000000000000000000000000a2"); // in the policy, disabled
const ROUTER = getAddress("0x00000000000000000000000000000000000000a3");
const VAULT = getAddress("0x00000000000000000000000000000000000000a4");
const NFT = getAddress("0x00000000000000000000000000000000000000a5");
const MULTICALL3 = getAddress("0x00000000000000000000000000000000000000a6");
const MANAGER = getAddress("0x00000000000000000000000000000000000000a7");
const DELEGATOR = getAddress("0x00000000000000000000000000000000000000a8");

const RAW = new Interface([
    "function transfer(address to, uint256 amount)",
    "function transferFrom(address from, address to, uint256 amount)",
    "function safeTransferFrom(address from, address to, uint256 tokenId)",
    "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
    "function withdraw(uint256 assets, address receiver, address owner)",
    "function aggregate3((address target, bool allowFailure, bytes callData)[] calls)",
    "function execute(bytes32 mode, bytes executionData)",
    "function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)",
]);
const aggregate = (calls: Array<{ to: string; data: string }>) =>
    RAW.encodeFunctionData("aggregate3", [calls.map((c) => [c.to, false, c.data])]);
const swap = (amountIn: bigint, to: string) =>
    RAW.encodeFunctionData("swapExactTokensForTokens", [amountIn, 1n, [USDC, DAI], to, 9_999_999_999n]);

const temp = mkdtempSync(join(tmpdir(), "send-tx-policy-"));
let chain: FakeChain;
let bridge: FakeBridge;
let client: Client;
let env: Record<string, string | undefined>;
let signed: Policy;

function withMode(mode: "guard" | "beast"): void {
    savePolicy(loadConfig(env as NodeJS.ProcessEnv), { ...signed, agent: { ...signed.agent!, mode } });
}

before(async () => {
    chain = await startFundedChain();
    bridge = await startFakeBridge(temp);
    const walletDir = join(temp, "wallet");
    env = {
        ...process.env,
        WALLET_DIR: walletDir,
        WALLET_KEY_FILE: join(walletDir, "key"),
        WALLET_NETWORKS_FILE: join(walletDir, "networks.json"),
        WALLET_POLICY_FILE: join(walletDir, "policy.json"),
        WALLET_POLICY_KEY_FILE: join(walletDir, "policy.key"),
        WALLET_LEDGER_FILE: join(walletDir, "ledger.jsonl"),
        WALLET_AUDIT_FILE: join(walletDir, "audit.jsonl"),
        CONTACTBOOK_FILE: join(temp, "contacts.json"),
        WALLET_APPROVAL_BRIDGE: bridge.file,
        WALLET_APPROVAL_MODE: "auto",
        WALLET_APPROVAL_TIMEOUT_MS: "10000",
        WALLET_NOTIFICATIONS: "0",
        WALLET_SIGNER_ENABLED: "0",
        EVM_RPC_URL: chain.url,
        EVM_CHAIN_ID: String(SEPOLIA),
    };
    const config = loadConfig(env as NodeJS.ProcessEnv);
    mkdirSync(walletDir, { recursive: true, mode: 0o700 });
    writeFileSync(config.keyFile, `${TEST_KEY_0}\n`, { mode: 0o600 });
    writeFileSync(
        config.networksFile,
        JSON.stringify({ networks: [{ name: "Sepolia", chainId: SEPOLIA, rpcUrl: chain.url, nativeSymbol: "ETH" }] }),
    );
    writeFileSync(env.CONTACTBOOK_FILE!, "[]");
    for (const address of [ROUTER, VAULT, NFT, MULTICALL3, MANAGER]) chain.setCode(address, "0x6000");
    chain.addToken({ address: USDC, symbol: "USDC", decimals: 6 });
    chain.addToken({ address: DAI, symbol: "DAI", decimals: 18 });
    chain.setTokenBalance(USDC, ME, 1_000_000_000n);
    chain.setTokenBalance(DAI, ME, 10n ** 21n);
    // The vault reports USDC as its asset.
    const vaultAsset = new Interface(["function asset() view returns (address)"]);
    chain.onCall((request) =>
        request.to?.toLowerCase() === VAULT.toLowerCase() &&
        request.data?.startsWith(vaultAsset.getFunction("asset")!.selector)
            ? AbiCoder.defaultAbiCoder().encode(["address"], [USDC])
            : undefined,
    );
    const base = initPolicy(config, { force: true }).policy;
    signed = {
        ...base,
        tokens: [
            {
                chainId: SEPOLIA,
                address: USDC,
                symbol: "USDC",
                decimals: 6,
                maxPerTx: "50000000",
                maxDaily: "60000000",
            },
            { chainId: SEPOLIA, address: DAI, symbol: "DAI", decimals: 18, maxPerTx: "0", maxDaily: "0" },
        ],
        agent: {
            mode: "guard",
            allowlists: { addresses: [BOB, ROUTER, VAULT, NFT, MULTICALL3], tokenRecipients: [] },
            outflow: { windowHours: 24, limitUsd: "1000" },
            prices: { ETH: "2000", USDC: "1", DAI: "1" },
            delegation: { chainId: SEPOLIA, delegationManager: MANAGER, statelessDeleGator: DELEGATOR, enforcers: {} },
        },
    };
    savePolicy(config, signed);
    client = await connect(env);
});

after(async () => {
    await client?.close().catch(() => undefined);
    await bridge?.close();
    await chain?.close();
    rmSync(temp, { recursive: true, force: true });
});

test("V2 swap: a third-party recipient is refused; to yourself, the card headline is the amount paid in", async () => {
    const windows = bridge.seen.length;
    const toCarol = await call(client, "wallet_send_transaction", { to: ROUTER, data: swap(5_000_000n, CAROL) });
    assert.equal(toCarol.state, "denied", JSON.stringify(toCarol));
    assert.ok((toCarol.reasons as string[]).includes(`token_recipient_not_allowlisted:${CAROL}`));
    assert.equal(bridge.seen.length, windows, "refused before any window");

    bridge.decisions.push(true);
    const toMe = await call(client, "wallet_send_transaction", { to: ROUTER, data: swap(5_000_000n, ME) });
    assert.equal(toMe.state, "confirmed", JSON.stringify(toMe));
    const card = bridge.seen.at(-1)!;
    assert.equal(card.amount, "5");
    assert.equal(card.tokenSymbol, "USDC");
    assert.match(String(card.actionLines), /5000000 base units .* recipient 0x/);
    assert.ok((card.actionLines as string[]).some((line) => line.includes("Outflow: $5.00")));
    // Charged to the same spend ledger as prepare_payment.
    const rows = readFileSync(env.WALLET_LEDGER_FILE!, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const row = rows.find((r) => r.id === `${toMe.pollingId}:USDC`);
    assert.equal(row.value, "5000000");
    assert.equal(row.txHash, (toMe.txHashes as string[])[0]);
});

test("signed per-token caps: per-tx, daily (shared ledger) and a disabled token hold even in beast mode", async () => {
    const perTx = await call(client, "wallet_send_transaction", { to: ROUTER, data: swap(51_000_000n, ME) });
    assert.ok((perTx.reasons as string[]).includes("token_per_tx_cap:USDC"), JSON.stringify(perTx));
    // 5 USDC already spent today; 56 more passes the per-tx cap but not the 60 USDC daily cap.
    const daily = await call(client, "wallet_send_transaction", { to: ROUTER, data: swap(56_000_000n, ME) });
    assert.ok((daily.reasons as string[]).includes("token_daily_cap:USDC"), JSON.stringify(daily));
    withMode("beast");
    try {
        const windows = bridge.seen.length;
        const disabled = await call(client, "wallet_send_transaction", {
            to: DAI,
            data: RAW.encodeFunctionData("transfer", [BOB, 1n]),
        });
        assert.equal(disabled.state, "denied", JSON.stringify(disabled));
        assert.ok((disabled.reasons as string[]).includes("token_disabled:DAI"));
        const beastDaily = await call(client, "wallet_send_transaction", { to: ROUTER, data: swap(56_000_000n, ME) });
        assert.ok((beastDaily.reasons as string[]).includes("token_daily_cap:USDC"), JSON.stringify(beastDaily));
        assert.equal(bridge.seen.length, windows);
    } finally {
        withMode("guard");
    }
});

test("ERC-4626 withdraw to a third party: the receiver is checked and the asset is valued", async () => {
    const result = await call(client, "wallet_send_transaction", {
        to: VAULT,
        data: RAW.encodeFunctionData("withdraw", [7_000_000n, CAROL, ME]),
    });
    assert.equal(result.state, "denied", JSON.stringify(result));
    assert.ok((result.reasons as string[]).includes(`token_recipient_not_allowlisted:${CAROL}`));
    assert.match(String(result.summary), /receiver 0x3C44/);
});

test("transferFrom and NFT safeTransferFrom are recipient transfers", async () => {
    const pull = await call(client, "wallet_send_transaction", {
        to: USDC,
        data: RAW.encodeFunctionData("transferFrom", [ME, CAROL, 1_000_000n]),
    });
    assert.ok((pull.reasons as string[]).includes(`token_recipient_not_allowlisted:${CAROL}`), JSON.stringify(pull));
    const nft = await call(client, "wallet_send_transaction", {
        to: NFT,
        data: RAW.encodeFunctionData("safeTransferFrom", [ME, BOB, 42n]),
    });
    assert.equal(nft.state, "denied", JSON.stringify(nft));
    assert.ok((nft.reasons as string[]).includes(`token_not_in_policy:${NFT}`));
    assert.ok((nft.reasons as string[]).some((r) => r.startsWith("unpriced_outflow:NFT:")));
});

test("nested batches: inner recipients are checked; an undecodable batch is refused in guard, a warning in beast", async () => {
    const nested = aggregate([{ to: USDC, data: RAW.encodeFunctionData("transfer", [CAROL, 1n]) }]);
    const hidden = await call(client, "wallet_send_transaction", { to: MULTICALL3, data: nested });
    assert.ok(
        (hidden.reasons as string[]).includes(`token_recipient_not_allowlisted:${CAROL}`),
        JSON.stringify(hidden),
    );

    const unknown = aggregate([{ to: BOB, data: "0xdeadbeef" }]);
    const guard = await call(client, "wallet_send_transaction", { to: MULTICALL3, data: unknown });
    assert.ok(
        (guard.reasons as string[]).some((r) => r.startsWith("outflow_undetermined:unknown_function:0xdeadbeef")),
    );
    withMode("beast");
    try {
        bridge.decisions.push(false);
        const beast = await call(client, "wallet_send_transaction", { to: MULTICALL3, data: unknown });
        assert.equal(beast.state, "declined", JSON.stringify(beast));
        assert.ok((beast.warnings as string[]).some((w) => w.startsWith("beast_mode:outflow_undetermined:")));
    } finally {
        withMode("guard");
    }
});

test("delegation framework and smart-account self calls are refused in every mode", async () => {
    withMode("beast");
    try {
        const windows = bridge.seen.length;
        const redeem = await call(client, "wallet_send_transaction", {
            to: MANAGER,
            data: RAW.encodeFunctionData("redeemDelegations", [[], [], []]),
        });
        assert.equal(redeem.state, "denied", JSON.stringify(redeem));
        assert.ok(
            (redeem.reasons as string[]).includes(
                "delegation_framework_call_requires_delegation_tools:DelegationManager.redeemDelegations",
            ),
        );
        assert.ok((redeem.reasons as string[]).includes("delegation_manager_call_requires_delegation_tools"));
        const viaBatch = await call(client, "wallet_send_transaction", {
            to: MULTICALL3,
            data: aggregate([{ to: BOB, data: RAW.encodeFunctionData("redeemDelegations", [[], [], []]) }]),
        });
        assert.ok((viaBatch.reasons as string[]).some((r) => r.startsWith("delegation_framework_call_requires")));
        const self = await call(client, "wallet_send_transaction", {
            to: ME,
            data: RAW.encodeFunctionData("execute", [`0x01${"00".repeat(31)}`, "0x"]),
        });
        assert.ok(
            (self.reasons as string[]).includes("self_call_requires_smart_account_tools:ERC7821.execute"),
            JSON.stringify(self),
        );
        assert.equal(bridge.seen.length, windows);
    } finally {
        withMode("guard");
    }
});

test("typed data: a Permit labelled 'Mail' is refused before any window", async () => {
    const windows = bridge.seen.length;
    const typedData = JSON.stringify({
        domain: { name: "USD Coin", version: "2", chainId: SEPOLIA, verifyingContract: USDC },
        types: {
            Permit: [
                { name: "owner", type: "address" },
                { name: "spender", type: "address" },
                { name: "value", type: "uint256" },
                { name: "nonce", type: "uint256" },
                { name: "deadline", type: "uint256" },
            ],
        },
        primaryType: "Mail",
        message: { owner: ME, spender: CAROL, value: MaxUint256.toString(), nonce: "0", deadline: "9999999999" },
    });
    const result = await call(client, "wallet_sign_typed_data", { typedData });
    assert.equal(result.state, "denied", JSON.stringify(result));
    assert.deepEqual(result.reasons, ["malicious:typed_data_primary_type_mismatch"]);
    assert.match(String(result.error), /"Permit"/);
    assert.equal(result.signature, undefined);
    assert.equal(bridge.seen.length, windows);
    const decoded = await call(client, "wallet_decode", { typedData });
    assert.deepEqual(decoded.risks, ["primary_type_mismatch"]);
    assert.ok(existsSync(env.WALLET_POLICY_FILE!));
    assert.equal(loadPolicy(loadConfig(env as NodeJS.ProcessEnv)).policy.agent?.mode, "guard");
});
