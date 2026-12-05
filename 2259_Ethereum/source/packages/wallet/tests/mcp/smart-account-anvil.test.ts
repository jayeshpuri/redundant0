/**
 * EIP-7702 smart account, atomic batching and MetaMask Delegation Framework
 * end to end: real Anvil (prague), the framework deployed from
 * @metamask/delegation-abis, two MCP servers (owner and delegate).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Contract, JsonRpcProvider, Wallet, NonceManager, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import * as abis from "@metamask/delegation-abis";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
import { parseDelegation } from "../../src/mcp/agent/delegation.ts";
import {
    ANVIL_ADDR_0,
    ANVIL_ADDR_1,
    ANVIL_KEY_0,
    call,
    connect,
    startAnvil,
    startFakeBridge,
    stopAnvil,
    type FakeBridge,
} from "./helpers/local-anvil.ts";

const BOB_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // anvil #1
const DEPLOYER_KEY = "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e"; // anvil #6
const CONTRACTS = new URL("../../contracts", import.meta.url).pathname;
/** Allowlisted payee for redemptions (guard mode checks the inner call's target). */
const PAYEE = Wallet.createRandom().address;

const temp = mkdtempSync(join(tmpdir(), "agent-smart-"));
let anvil: Awaited<ReturnType<typeof startAnvil>>;
let bridge: FakeBridge;
let owner: Client;
let bob: Client;
let provider: JsonRpcProvider;
let fw: { delegationManager: string; statelessDeleGator: string; enforcers: Record<string, string> };
const addr: Record<string, string> = {};
const policies: Record<string, { config: ReturnType<typeof loadConfig>; policy: Parameters<typeof savePolicy>[1] }> =
    {};

function forgeCreate(contract: string, ...args: string[]): string {
    const output = execFileSync(
        "forge",
        [
            "create",
            contract,
            "--root",
            CONTRACTS,
            "--broadcast",
            "--rpc-url",
            anvil.url,
            "--private-key",
            DEPLOYER_KEY,
            ...(args.length ? ["--constructor-args", ...args] : []),
        ],
        { cwd: CONTRACTS, encoding: "utf8", timeout: 300_000 },
    );
    return /Deployed to:\s*(0x[0-9a-fA-F]{40})/.exec(output.replace(/\x1b\[[0-9;]*m/g, ""))![1]!;
}

function walletEnv(name: string, key: string): Record<string, string | undefined> {
    const walletDir = join(temp, name);
    mkdirSync(walletDir, { recursive: true, mode: 0o700 });
    const env = {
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
        WALLET_APPROVAL_TIMEOUT_MS: "20000",
        WALLET_SIGNER_ENABLED: "0",
        EVM_RPC_URL: anvil.url,
        EVM_CHAIN_ID: "31337",
    };
    const config = loadConfig(env as NodeJS.ProcessEnv);
    writeFileSync(config.keyFile, `${key}\n`, { mode: 0o600 });
    writeFileSync(
        config.networksFile,
        JSON.stringify({ networks: [{ name: "Local Anvil", chainId: 31337, rpcUrl: anvil.url, nativeSymbol: "ETH" }] }),
    );
    const base = initPolicy(config, { force: true }).policy;
    const policy: Parameters<typeof savePolicy>[1] = {
        ...base,
        perTxCapWei: parseEther("1").toString(),
        tokens: [
            {
                chainId: 31337,
                address: addr.usdc!,
                symbol: "USDC",
                decimals: 6,
                maxPerTx: "1000000000",
                maxDaily: "10000000000",
            },
        ],
        agent: {
            mode: "guard",
            allowlists: { addresses: [ANVIL_ADDR_1, PAYEE], tokenRecipients: [] },
            outflow: { windowHours: 24, limitUsd: "1000" },
            prices: { ETH: "2000", USDC: "1" },
            venues: [{ chainId: 31337, kind: "erc4626", name: "Vault", address: addr.vault! }],
            delegation: { chainId: 31337, ...fw },
        },
    };
    savePolicy(config, policy);
    policies[name] = { config, policy };
    return env;
}

before(async () => {
    anvil = await startAnvil(31337, ["--hardfork", "prague"]);
    provider = new JsonRpcProvider(anvil.url, 31337, { cacheTimeout: -1, pollingInterval: 100 });
    // @ts-expect-error -- production deployment module is JavaScript.
    const { deployDelegation } = await import("../../scripts/live/deploy-delegation.mjs");
    const parsed = await deployDelegation(new NonceManager(new Wallet(DEPLOYER_KEY, provider)), { log: () => {} });
    fw = {
        delegationManager: parsed.delegationManager,
        statelessDeleGator: parsed.statelessDeleGator,
        enforcers: parsed.enforcers,
    };
    addr.usdc = forgeCreate("src/MockUSDC.sol:MockUSDC", "1000000");
    addr.vault = forgeCreate("src/MockVault.sol:MockVault", addr.usdc, "Vault", "vUSDC");
    await (
        await new Contract(addr.usdc, ["function mint(address,uint256)"], new Wallet(DEPLOYER_KEY, provider)).mint(
            ANVIL_ADDR_0,
            1_000n * 10n ** 6n,
        )
    ).wait();

    bridge = await startFakeBridge(temp);
    writeFileSync(join(temp, "contacts.json"), "[]");
    owner = await connect(walletEnv("owner", ANVIL_KEY_0));
    bob = await connect(walletEnv("bob", BOB_KEY));
});

after(async () => {
    await owner?.close().catch(() => undefined);
    await bob?.close().catch(() => undefined);
    await bridge?.close();
    provider?.destroy();
    if (anvil) await stopAnvil(anvil.child);
    rmSync(temp, { recursive: true, force: true });
});

let delegationJson = "";
let delegationHashValue = "";

test("before upgrade: plain EOA, delegations refused, multi-call actions are sequential", async () => {
    const status = await call(owner, "wallet_smart_account_status");
    assert.equal(status.smartAccount, false);
    const refused = await call(owner, "wallet_delegation_create", {
        delegate: ANVIL_ADDR_1,
        permission: { type: "native-token-periodic", amount: "0.05" },
    });
    assert.match(String(refused.error), /not a smart account/);

    bridge.decisions.push(true);
    const supply = await call(owner, "wallet_earn_supply", { vault: "Vault", amount: "10" });
    assert.equal(supply.state, "confirmed", JSON.stringify(supply));
    assert.equal((supply.txHashes as string[]).length, 2); // approve, then deposit
});

test("upgrade: declined changes nothing; approved makes the EOA a smart account", async () => {
    bridge.decisions.push(false);
    const declined = await call(owner, "wallet_smart_account_upgrade", {});
    assert.equal(declined.state, "declined");
    assert.equal(await provider.getCode(ANVIL_ADDR_0), "0x");

    bridge.decisions.push(true);
    const upgraded = await call(owner, "wallet_smart_account_upgrade", { intent: "enable batching and delegations" });
    assert.equal(upgraded.state, "confirmed", JSON.stringify(upgraded));
    const status = await call(owner, "wallet_smart_account_status");
    assert.equal(status.smartAccount, true);
    assert.equal(status.delegatedTo, fw.statelessDeleGator);
});

test("smart account: approve + deposit go out as ONE atomic transaction", async () => {
    bridge.decisions.push(true);
    const supply = await call(owner, "wallet_earn_supply", { vault: "Vault", amount: "10" });
    assert.equal(supply.state, "confirmed", JSON.stringify(supply));
    assert.equal((supply.txHashes as string[]).length, 1);
    assert.equal((supply.result as { batched?: boolean }).batched, true);
    assert.ok((bridge.seen.at(-1)!.actionLines as string[]).some((line) => line.includes("ONE atomic transaction")));
});

test("delegation: guard refuses unknown delegates; an allowlisted one gets a signed periodic cap", async () => {
    const stranger = Wallet.createRandom().address;
    const refused = await call(owner, "wallet_delegation_create", {
        delegate: stranger,
        permission: { type: "native-token-periodic", amount: "0.05" },
    });
    assert.equal(refused.state, "denied");
    assert.ok((refused.reasons as string[]).some((r) => r.startsWith("delegate_not_allowlisted")));

    bridge.decisions.push(true);
    const created = await call(owner, "wallet_delegation_create", {
        delegate: ANVIL_ADDR_1,
        permission: { type: "native-token-periodic", amount: "0.05", periodHours: 24 },
        maxCalls: 5,
        expiresInHours: 1,
        intent: "pocket money for the research sub-agent",
    });
    assert.equal(created.state, "signed", JSON.stringify(created));
    delegationJson = JSON.stringify(created.delegation);
    delegationHashValue = String(created.delegationHash);
    const manager = new Contract(fw.delegationManager, abis.DelegationManager as never, provider);
    const d = parseDelegation(created.delegation);
    const onChainHash = await manager.getDelegationHash([
        d.delegate,
        d.delegator,
        d.authority,
        d.caveats.map((c) => [c.enforcer, c.terms, c.args]),
        d.salt,
        d.signature,
    ]);
    assert.equal(onChainHash, delegationHashValue);
    const list = await call(owner, "wallet_delegations");
    assert.equal((list.delegations as Array<{ revoked: boolean }>)[0]!.revoked, false);
});

test("delegation create: guard refuses a grant with no expiry or above the remaining outflow budget", async () => {
    const noExpiry = await call(owner, "wallet_delegation_create", {
        delegate: ANVIL_ADDR_1,
        permission: { type: "native-token-periodic", amount: "0.01" },
    });
    assert.equal(noExpiry.state, "denied");
    assert.ok((noExpiry.reasons as string[]).includes("no_expiry"), JSON.stringify(noExpiry));

    // 0.05 ETH per 1h for 24h = 24 periods x $100 = $2,400 worst case, over the $1,000 window.
    const periodic = await call(owner, "wallet_delegation_create", {
        delegate: ANVIL_ADDR_1,
        permission: { type: "native-token-periodic", amount: "0.05", periodHours: 1 },
        expiresInHours: 24,
    });
    assert.equal(periodic.state, "denied");
    assert.ok(
        (periodic.reasons as string[]).some((r) => r.startsWith("grant_above_remaining_outflow:2400.00")),
        JSON.stringify(periodic),
    );
});

test("delegation create: beast mode still refuses a grant that never expires", async () => {
    const { config, policy } = policies.owner!;
    savePolicy(config, { ...policy, agent: { ...policy.agent!, mode: "beast" } });
    try {
        const noExpiry = await call(owner, "wallet_delegation_create", {
            delegate: Wallet.createRandom().address,
            permission: { type: "native-token-periodic", amount: "0.01" },
        });
        assert.equal(noExpiry.state, "denied", JSON.stringify(noExpiry));
        assert.deepEqual(noExpiry.reasons, ["no_expiry"]);
    } finally {
        savePolicy(config, policy);
    }
});

test("delegation create: a policy tightened while the approval window is open is enforced before signing", async () => {
    const { config, policy } = policies.owner!;
    bridge.beforeDecision = () => {
        savePolicy(config, {
            ...policy,
            agent: { ...policy.agent!, allowlists: { addresses: [PAYEE], tokenRecipients: [] } },
        });
    };
    bridge.decisions.push(true);
    try {
        const created = await call(owner, "wallet_delegation_create", {
            delegate: ANVIL_ADDR_1,
            permission: { type: "native-token-periodic", amount: "0.01" },
            expiresInHours: 1,
        });
        assert.equal(created.state, "denied", JSON.stringify(created));
        assert.ok(
            (created.reasons as string[]).some((r) => r.startsWith("delegate_not_allowlisted")),
            JSON.stringify(created),
        );
        assert.match(String(created.error), /re-check after approval; nothing was signed/);
    } finally {
        savePolicy(config, policy);
    }
});

test("redeem refuses forged or tampered delegations and non-allowlisted inner targets", async () => {
    const parsed = JSON.parse(delegationJson) as Record<string, unknown>;
    const before = bridge.seen.length;
    // Same JSON, different salt: the delegator never signed this one.
    const tampered = await call(bob, "wallet_delegation_redeem", {
        delegation: JSON.stringify({ ...parsed, salt: "1" }),
        to: PAYEE,
        value: "0.001",
    });
    assert.equal(tampered.state, "denied");
    assert.match(String(tampered.error), /not signed by its delegator|does not verify/);
    // A delegation Bob signed himself, claiming the owner as delegator.
    const forged = await call(bob, "wallet_delegation_redeem", {
        delegation: JSON.stringify({ ...parsed, signature: "0x" + "11".repeat(65) }),
        to: PAYEE,
        value: "0.001",
    });
    assert.equal(forged.state, "denied");
    // Genuine delegation, but the inner call goes to an address outside Bob's allowlist.
    const stranger = await call(bob, "wallet_delegation_redeem", {
        delegation: delegationJson,
        to: Wallet.createRandom().address,
        value: "0.001",
    });
    assert.equal(stranger.state, "denied");
    assert.ok(
        (stranger.reasons as string[]).some((r) => r.startsWith("address_not_allowlisted")),
        JSON.stringify(stranger),
    );
    assert.equal(bridge.seen.length, before, "no approval window for a refused redemption");
});

test("delegate redeems within the cap; over the cap the on-chain caveat refuses it", async () => {
    const payee = PAYEE;
    bridge.decisions.push(true);
    const ok = await call(bob, "wallet_delegation_redeem", {
        delegation: delegationJson,
        to: payee,
        value: "0.04",
        intent: "buy a dataset",
    });
    assert.equal(ok.state, "confirmed", JSON.stringify(ok));
    assert.ok((bridge.seen.at(-1)!.actionLines as string[]).some((line) => line.includes("Inner call to")));
    assert.equal(await provider.getBalance(payee), parseEther("0.04"));

    const over = await call(bob, "wallet_delegation_redeem", { delegation: delegationJson, to: payee, value: "0.02" });
    assert.equal(over.state, "failed");
    assert.ok(
        (over.reasons as string[]).some((r) => r.startsWith("simulation_failed")),
        JSON.stringify(over),
    );
    assert.equal(await provider.getBalance(payee), parseEther("0.04"));

    const notMine = await call(owner, "wallet_delegation_redeem", {
        delegation: delegationJson,
        to: payee,
        value: "0.001",
    });
    assert.match(String(notMine.error), /is for 0x7099/);
    const malformed = await call(bob, "wallet_delegation_redeem", { delegation: "{bad", to: payee });
    assert.match(String(malformed.error), /malformed delegation/);
});

test("redeem shows unsigned caveat args byte-for-byte and flags them", async () => {
    const parsed = JSON.parse(delegationJson) as { caveats: Array<{ args: string }> };
    parsed.caveats[0]!.args = "0xdeadbeef";
    bridge.decisions.push(false);
    const declined = await call(bob, "wallet_delegation_redeem", {
        delegation: JSON.stringify(parsed),
        to: PAYEE,
        value: "0.001",
    });
    assert.equal(declined.state, "declined", JSON.stringify(declined));
    const seen = bridge.seen.at(-1)!;
    const lines = seen.actionLines as string[];
    assert.ok(
        lines.some((line) => line.includes("args, NOT signed by the delegator")),
        lines.join("\n"),
    );
    assert.ok(
        lines.some((line) => line.includes("0xdeadbeef")),
        lines.join("\n"),
    );
    assert.ok((seen.warnings as string[]).includes("unsigned_caveat_args:1"), JSON.stringify(seen.warnings));

    parsed.caveats[0]!.args = "0xnothex";
    const bad = await call(bob, "wallet_delegation_redeem", {
        delegation: JSON.stringify(parsed),
        to: PAYEE,
        value: "0.001",
    });
    assert.equal(bad.state, "denied");
    assert.match(String(bad.error), /caveat args must be/);
});

test("revoke disables the delegation on-chain; reset returns a plain EOA", async () => {
    bridge.decisions.push(true);
    const revoked = await call(owner, "wallet_delegation_revoke", { hash: delegationHashValue });
    assert.equal(revoked.state, "confirmed", JSON.stringify(revoked));
    const list = await call(owner, "wallet_delegations");
    assert.equal((list.delegations as Array<{ revoked: boolean }>)[0]!.revoked, true);
    const after = await call(bob, "wallet_delegation_redeem", {
        delegation: delegationJson,
        to: PAYEE,
        value: "0.001",
    });
    assert.equal(after.state, "denied");
    assert.match(String(after.error), /revoked on-chain/);

    bridge.decisions.push(true);
    const reset = await call(owner, "wallet_smart_account_upgrade", { action: "reset" });
    assert.equal(reset.state, "confirmed", JSON.stringify(reset));
    assert.equal((await call(owner, "wallet_smart_account_status")).smartAccount, false);
});
