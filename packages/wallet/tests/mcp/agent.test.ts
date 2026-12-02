/**
 * Agent-wallet tools end to end: in-process fake Sepolia chain, real MCP server, fake Pi
 * approval bridge. Covers success, denial, malformed input and lifecycle for
 * signatures, raw transactions, guard/beast policy, outflow, accounts and
 * the request queue.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Interface, JsonRpcProvider, MaxUint256, Wallet, parseEther, verifyMessage, verifyTypedData } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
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
import { SEPOLIA, TEST_KEY_1, startFundedChain, type FakeChain } from "./helpers/fake-chain.ts";

const BOB = TEST_ADDR_1; // allowlisted
const CAROL = TEST_ADDR_2; // not allowlisted
const temp = mkdtempSync(join(tmpdir(), "agent-wallet-"));
let chain: FakeChain;
let bridge: FakeBridge;
let client: Client;
let env: Record<string, string | undefined>;
let provider: JsonRpcProvider;

before(async () => {
    chain = await startFundedChain();
    // Mining is immediate on the fixture; never reuse a pre-send balance for
    // the post-confirmation assertion inside ethers' default 250 ms cache.
    provider = new JsonRpcProvider(chain.url, SEPOLIA, { cacheTimeout: -1 });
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
        WALLET_KEYSTORE_SCRYPT_N: "1024",
    };
    const config = loadConfig(env as NodeJS.ProcessEnv);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(walletDir, { recursive: true, mode: 0o700 });
    writeFileSync(config.keyFile, `${TEST_KEY_0}\n`, { mode: 0o600 });
    writeFileSync(
        config.networksFile,
        JSON.stringify({ networks: [{ name: "Sepolia", chainId: SEPOLIA, rpcUrl: chain.url, nativeSymbol: "ETH" }] }),
    );
    writeFileSync(env.CONTACTBOOK_FILE!, "[]");
    const base = initPolicy(config, { force: true }).policy;
    savePolicy(config, {
        ...base,
        disclosure: { ...base.disclosure, showHistoryToModel: true },
        agent: {
            mode: "guard",
            allowlists: { addresses: [BOB], tokenRecipients: [] },
            outflow: { windowHours: 24, limitUsd: "100" },
            prices: { ETH: "2000" },
        },
    });
    client = await connect(env);
});

after(async () => {
    await client?.close().catch(() => undefined);
    await bridge?.close();
    provider?.destroy();
    await chain?.close();
    rmSync(temp, { recursive: true, force: true });
});

test("doctor reports a healthy wallet", async () => {
    const result = await call(client, "wallet_doctor");
    assert.equal(result.ok, true, JSON.stringify(result));
});

test("a governor allowlist does not authorize the forum to substitute its own delegate", async () => {
    const governor = "0x0000000000000000000000000000000000000042";
    const config = loadConfig(env as NodeJS.ProcessEnv);
    const { loadPolicy } = await import("../../src/mcp/policy.ts");
    const original = loadPolicy(config).policy;
    const policy = {
        ...original,
        agent: {
            ...original.agent!,
            allowlists: { addresses: [governor, BOB, CAROL], tokenRecipients: [] },
            governanceDelegates: [{ chainId: SEPOLIA, governor, delegate: BOB }],
        },
    };
    savePolicy(config, policy);
    chain.setCode(governor, "0x6000");
    const delegate = new Interface(["function delegate(address)"]);
    const send = (who: string) =>
        call(client, "wallet_send_transaction", { to: governor, data: delegate.encodeFunctionData("delegate", [who]) });
    try {
        const before = chain.txs.length;
        const substituted = await send(CAROL);
        assert.equal(substituted.state, "denied", JSON.stringify(substituted));
        assert.match(String(substituted.reasons), /governance_delegate_not_selected/);
        assert.equal(chain.txs.length, before);
        bridge.decisions.push(true);
        const approved = await send(BOB);
        assert.equal(approved.state, "confirmed", JSON.stringify(approved));
        assert.equal(delegate.decodeFunctionData("delegate", chain.txs.at(-1)!.data)[0], BOB);
    } finally {
        savePolicy(config, original);
    }
});

test("sign message: approve returns a valid signature, deny returns none", async () => {
    bridge.decisions.push(true);
    const signed = await call(client, "wallet_sign_message", {
        message: "hello agent",
        intent: "login to example.app",
    });
    assert.equal(signed.state, "signed");
    assert.equal(verifyMessage("hello agent", String(signed.signature)), TEST_ADDR_0);
    const shown = bridge.seen.at(-1)!;
    assert.equal(shown.kind, "agent_action");
    assert.ok((shown.actionLines as string[]).some((line) => line.includes("hello agent")));

    bridge.decisions.push(false);
    const denied = await call(client, "wallet_sign_message", { message: "second" });
    assert.equal(denied.state, "declined");
    assert.equal(denied.signature, undefined);
});

test("sign typed data: wrong chain is refused without a window; a permit is flagged then signed", async () => {
    const domain = { name: "Mock", version: "1", chainId: 1, verifyingContract: "0x" + "11".repeat(20) };
    const types = {
        Permit: [
            { name: "owner", type: "address" },
            { name: "spender", type: "address" },
            { name: "value", type: "uint256" },
            { name: "nonce", type: "uint256" },
            { name: "deadline", type: "uint256" },
        ],
    };
    const message = {
        owner: TEST_ADDR_0,
        spender: CAROL,
        value: MaxUint256.toString(),
        nonce: "0",
        deadline: "9999999999",
    };
    const before = bridge.seen.length;
    const wrong = await call(client, "wallet_sign_typed_data", {
        typedData: JSON.stringify({ domain, types, primaryType: "Permit", message }),
    });
    assert.equal(wrong.state, "denied");
    assert.ok((wrong.reasons as string[]).some((r) => r.includes("typed_data_chain_mismatch")));
    assert.equal(bridge.seen.length, before);

    const local = { ...domain, chainId: SEPOLIA };
    bridge.decisions.push(true);
    const ok = await call(client, "wallet_sign_typed_data", {
        typedData: JSON.stringify({ domain: local, types, primaryType: "Permit", message }),
    });
    assert.equal(ok.state, "signed", JSON.stringify(ok));
    assert.ok((ok.warnings as string[]).includes("unlimited_permit"));
    assert.ok((ok.warnings as string[]).some((w) => w.startsWith("permit_spender_not_allowlisted")));
    assert.equal(verifyTypedData(local, types, message, String(ok.signature)), TEST_ADDR_0);
});

test("chain gates: typed data without a chainId and switching to an unknown chain are refused", async () => {
    const before = bridge.seen.length;
    const noChain = await call(client, "wallet_sign_typed_data", {
        typedData: JSON.stringify({
            domain: { name: "X" },
            types: { Mail: [{ name: "a", type: "string" }] },
            primaryType: "Mail",
            message: { a: "hi" },
        }),
    });
    assert.equal(noChain.state, "denied");
    assert.match(String(noChain.error), /chainId/);
    const unknown = await call(client, "wallet_switch_network", { chainId: 777777 });
    assert.deepEqual(unknown.reasons, ["unknown_chain"]);
    assert.equal(bridge.seen.length, before);
});

test("malformed: bad typed data JSON and non-hex calldata are refused", async () => {
    const bad = await call(client, "wallet_sign_typed_data", { typedData: "{not json" });
    assert.equal(bad.state, "denied");
    const hex = await call(client, "wallet_send_transaction", { to: BOB, data: "0xzz", value: "0" });
    assert.equal(hex.state, "denied");
});

test("send transaction to an allowlisted address: simulated, approved, confirmed, outflow recorded", async () => {
    const startBalance = await provider.getBalance(BOB);
    bridge.decisions.push(true);
    const sent = await call(client, "wallet_send_transaction", { to: BOB, value: "0.01", intent: "pay Bob back" });
    assert.equal(sent.state, "confirmed", JSON.stringify(sent));
    assert.equal((sent.txHashes as string[]).length, 1);
    assert.equal((await provider.getBalance(BOB)) - startBalance, parseEther("0.01"));
    const shown = bridge.seen.at(-1)!;
    assert.ok((shown.actionLines as string[]).some((line) => line.includes("Outflow: $20.00")));

    const mode = await call(client, "wallet_trading_mode");
    assert.equal(mode.mode, "guard");
    assert.equal((mode.outflow as { usedUsd: number }).usedUsd, 20);

    const status = await call(client, "wallet_request_status", { pollingId: sent.pollingId });
    assert.equal(status.state, "confirmed");
    const tx = await call(client, "wallet_tx", { hash: (sent.txHashes as string[])[0] });
    assert.equal(tx.status, "confirmed");
});

test("guard: a non-allowlisted address and an over-limit outflow are refused before any window", async () => {
    const before = bridge.seen.length;
    const carol = await call(client, "wallet_send_transaction", { to: CAROL, value: "0.001" });
    assert.equal(carol.state, "denied");
    assert.ok((carol.reasons as string[]).some((r) => r.startsWith("address_not_allowlisted")));

    const big = await call(client, "wallet_send_transaction", { to: BOB, value: "0.05" }); // $100 + $20 used > $100
    assert.equal(big.state, "denied");
    assert.ok((big.reasons as string[]).some((r) => r.startsWith("outflow_limit")));
    assert.equal(bridge.seen.length, before);
});

test("threat: calldata to an address without code is refused as malicious", async () => {
    const data = new Interface(["function approve(address,uint256)"]).encodeFunctionData("approve", [
        CAROL,
        MaxUint256,
    ]);
    const result = await call(client, "wallet_send_transaction", { to: BOB, data, value: "0" });
    assert.equal(result.state, "denied");
    assert.ok((result.reasons as string[]).some((r) => r.includes("calldata_to_address_without_code")));
});

test("decode flags unlimited approvals", async () => {
    const data = new Interface(["function approve(address,uint256)"]).encodeFunctionData("approve", [
        CAROL,
        MaxUint256,
    ]);
    const decoded = await call(client, "wallet_decode", { payload: data });
    assert.equal(decoded.name, "ERC20.approve");
    assert.deepEqual(decoded.risks, ["token_approval", "unlimited_approval"]);
});

test("beast mode needs approval; then out-of-allowlist sends become warnings; guard needs approval too", async () => {
    bridge.decisions.push(false);
    const refused = await call(client, "wallet_set_trading_mode", { mode: "beast" });
    assert.equal(refused.state, "declined");

    bridge.decisions.push(true);
    const beast = await call(client, "wallet_set_trading_mode", { mode: "beast" });
    assert.equal(beast.state, "applied", JSON.stringify(beast));
    assert.equal((await call(client, "wallet_trading_mode")).mode, "beast");

    bridge.decisions.push(true);
    const carol = await call(client, "wallet_send_transaction", { to: CAROL, value: "0.001" });
    assert.equal(carol.state, "confirmed", JSON.stringify(carol));
    assert.ok((carol.warnings as string[]).some((w) => w.startsWith("beast_mode:address_not_allowlisted")));

    // Switching back also re-signs policy.json, so it needs a human too.
    const policyBefore = readFileSync(env.WALLET_POLICY_FILE!, "utf8");
    bridge.decisions.push(false);
    const notYet = await call(client, "wallet_set_trading_mode", { mode: "guard" });
    assert.equal(notYet.state, "declined");
    assert.equal(
        readFileSync(env.WALLET_POLICY_FILE!, "utf8"),
        policyBefore,
        "a declined switch must not rewrite the policy",
    );
    assert.equal((await call(client, "wallet_trading_mode")).mode, "beast");

    const windows = bridge.seen.length;
    bridge.decisions.push(true);
    const guard = await call(client, "wallet_set_trading_mode", { mode: "guard" });
    assert.equal(guard.state, "applied");
    assert.equal(bridge.seen.length, windows + 1);
    assert.match(String(bridge.seen.at(-1)!.actionTitle), /GUARD/);
});

test("outflow cap: two concurrent sends cannot both fit under the same remaining budget", async () => {
    const mode = await call(client, "wallet_trading_mode");
    assert.equal(mode.mode, "guard");
    const used = (mode.outflow as { usedUsd: number }).usedUsd;
    const remaining = 100 - used;
    // Each send is 60% of what is left: either fits alone, both together do not.
    const value = ((remaining * 0.6) / 2000).toFixed(6);
    bridge.decisions.push(true, true);
    const [a, b] = await Promise.all([
        call(client, "wallet_send_transaction", { to: BOB, value }),
        call(client, "wallet_send_transaction", { to: BOB, value }),
    ]);
    bridge.decisions.length = 0;
    const states = [a.state, b.state].sort();
    assert.deepEqual(states, ["confirmed", "denied"], JSON.stringify([a, b]));
    const denied = a.state === "denied" ? a : b;
    assert.ok(
        (denied.reasons as string[]).some((r) => r.startsWith("outflow_limit:")),
        JSON.stringify(denied),
    );
});

test("blind signing: binary messages are shown in full; typed data too large for the window is refused", async () => {
    const hex = "0x00" + "ab".repeat(1_000);
    bridge.decisions.push(true);
    const signed = await call(client, "wallet_sign_message", { message: hex });
    assert.equal(signed.state, "signed", JSON.stringify(signed));
    assert.ok((bridge.seen.at(-1)!.actionLines as string[]).join("").includes(hex), "every byte is shown");

    const before = bridge.seen.length;
    const typedData = JSON.stringify({
        domain: { name: "Big", version: "1", chainId: SEPOLIA, verifyingContract: "0x" + "11".repeat(20) },
        types: { Note: [{ name: "text", type: "string" }] },
        primaryType: "Note",
        message: { text: "z".repeat(7_500) },
    });
    const refused = await call(client, "wallet_sign_typed_data", { typedData });
    assert.equal(refused.state, "denied");
    assert.match(String(refused.error), /refused rather than signed unseen/);
    assert.equal(bridge.seen.length, before, "no truncated window was shown");
});

test("account switch: a transaction prepared for one account is never signed by another", async () => {
    const { NormalWallet, SignedFieldMismatchError } = await import("../../src/mcp/wallet.ts");
    const keys: Record<string, string> = { [TEST_ADDR_0]: TEST_KEY_0, [new Wallet(TEST_KEY_1).address]: TEST_KEY_1 };
    const unlocked: string[] = [];
    const unlock = async (address: string) => {
        unlocked.push(address);
        return keys[address]!;
    };
    const wallet = await NormalWallet.connect(loadConfig(env as NodeJS.ProcessEnv), { address: TEST_ADDR_0, unlock });
    try {
        const prepared = await wallet.prepare({
            kind: "transfer_eth",
            to: CAROL,
            amount: "0.001",
            tokenSymbol: "ETH",
            tokenDecimals: 18,
        });
        assert.equal(prepared.from, TEST_ADDR_0);
        wallet.useAccount(new Wallet(TEST_KEY_1).address);
        await assert.rejects(
            wallet.sendApproved(prepared),
            (error: unknown) => error instanceof SignedFieldMismatchError && error.field === "from",
        );
        // Relabelling the draft does not help: the signer is bound into the approved hash.
        await assert.rejects(
            wallet.sendApproved({ ...prepared, from: wallet.address }),
            (error: unknown) => error instanceof SignedFieldMismatchError && error.field === "payloadHash",
        );
        assert.deepEqual(unlocked, [], "a refused transaction never asks for the password or decrypts a key");
    } finally {
        wallet.readProvider().destroy();
    }
});

test("request queue lists persisted agent requests", async () => {
    const listed = await call(client, "wallet_requests", { limit: 50 });
    const kinds = (listed.requests as Array<{ kind: string }>).map((r) => r.kind);
    assert.ok(kinds.includes("sign_message"));
    assert.ok(kinds.includes("send_transaction"));
    assert.ok(kinds.includes("mode_change"));
    const missing = await call(client, "wallet_request_status", { pollingId: "f".repeat(24) });
    assert.equal(missing.__isError, true);
});

test("history shows this wallet's requests with tx hashes", async () => {
    const history = await call(client, "wallet_tx_history", { blocks: 100 });
    assert.ok((history.requests as unknown[]).length >= 2);
});

test("accounts: the user's own password is asked at create and at every signature; nothing is stored", async () => {
    const PASSWORD = "correct horse battery staple";
    const walletDir = env.WALLET_DIR!;
    // Cancelled password card: nothing created.
    bridge.decisions.push(true);
    const cancelled = await call(client, "wallet_account_create", { label: "trading" });
    assert.equal(cancelled.state, "failed");
    assert.match(String(cancelled.error), /cancelled/);
    assert.equal(existsSync(join(walletDir, "keystore.json")), false);

    // Nothing encrypted yet: the password the user types becomes the wallet password.
    bridge.decisions.push(true);
    bridge.passwords.push(PASSWORD);
    const created = await call(client, "wallet_account_create", { label: "trading" });
    assert.equal(created.state, "applied", JSON.stringify(created));
    const address = (created.result as { address: string }).address;
    assert.notEqual(address, TEST_ADDR_0);
    assert.equal((await call(client, "wallet_accounts")).accounts instanceof Array, true);
    for (const name of readdirSync(walletDir)) {
        assert.ok(!/password|passphrase/i.test(name), `no password file is written (found ${name})`);
        if (statSync(join(walletDir, name)).isFile()) {
            assert.ok(
                !readFileSync(join(walletDir, name), "utf8").includes(PASSWORD),
                `${name} does not hold the password`,
            );
        }
    }

    // Wrong three times: refused.
    bridge.decisions.push(true);
    bridge.passwords.push("wrong password 1", "wrong password 2", "wrong password 3");
    const wrong = await call(client, "wallet_account_create", { label: "third" });
    assert.equal(wrong.state, "failed");
    assert.match(String(wrong.error), /Wrong wallet password 3 times/);

    // Selecting changes only the address: no password card.
    const promptsBefore = bridge.passwordPrompts.length;
    bridge.decisions.push(true);
    const selected = await call(client, "wallet_account_select", { address });
    assert.equal(selected.state, "applied", JSON.stringify(selected));
    assert.equal((await call(client, "wallet_address")).address, address);
    assert.equal(bridge.passwordPrompts.length, promptsBefore);

    // Signing as the HD account: Accept, then the password card says what is signed; a wrong try is retried.
    bridge.decisions.push(true);
    bridge.passwords.push("not my password", PASSWORD);
    const signed = await call(client, "wallet_sign_message", { message: "with my password" });
    assert.equal(signed.state, "signed", JSON.stringify(signed));
    assert.equal(verifyMessage("with my password", String(signed.signature)), address);
    const cards = bridge.passwordPrompts.slice(promptsBefore);
    assert.equal(cards.length, 2);
    assert.ok((cards[0]!.lines as string[]).some((line) => line.includes("Sign a message")));
    assert.ok((cards[0]!.lines as string[]).some((line) => line.includes(address)));
    assert.match(String(cards[1]!.error), /Wrong password/);

    // Accept without the password: nothing is signed.
    bridge.decisions.push(true);
    const unsigned = await call(client, "wallet_sign_message", { message: "no password" });
    assert.equal(unsigned.state, "failed");
    assert.equal(unsigned.signature, undefined);
    assert.match(String(unsigned.error), /Nothing was signed/);

    const unknown = await call(client, "wallet_account_select", { address: Wallet.createRandom().address });
    assert.equal(unknown.state, "denied");
});
