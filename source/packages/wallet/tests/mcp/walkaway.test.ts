/**
 * Walkaway test (docs/README.md): if the team and every server it runs
 * disappeared, a user who points the wallet at their own RPC still completes
 * the core flow: prepare → policy → human card → signature → broadcast.
 *
 * The wallet runs under loopback-only.cjs, which refuses (and records) every
 * non-loopback socket and DNS lookup, so the team's hosts (the Alchemy key in
 * the default RPC, the zkAPI gateway and the hosts in its deployment profile)
 * are unreachable by construction, not by convention.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { getAddress, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { DEFAULT_SEPOLIA_RPC_URL } from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
import { viaZkapi } from "../../../decision-hook/src/zkapi-route.ts";
import { TEST_KEY_0, call, connect, startFakeBridge, type FakeBridge } from "./helpers/harness.ts";
import { SEPOLIA, startFundedChain, type FakeChain } from "./helpers/fake-chain.ts";

const RECIPIENT = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
const temp = mkdtempSync(join(tmpdir(), "wallet-walkaway-"));
const marker = join(temp, "blocked-hosts");
let chain: FakeChain;
let bridge: FakeBridge;
let client: Client;
let egressFile = "";

/** Every host the team runs or pays for, from the shipped defaults and the zkAPI deployment profile. */
function teamHosts(): string[] {
    const profile = readFileSync(new URL("../../../zkapi/deployments/sepolia-pi.json", import.meta.url), "utf8");
    const urls = [DEFAULT_SEPOLIA_RPC_URL, ...(profile.match(/https:\/\/[^"\s]+/g) ?? [])];
    return [...new Set(urls.map((url) => new URL(url).hostname))];
}

before(async () => {
    chain = await startFundedChain(); // stands in for the user's own node / any RPC they choose
    bridge = await startFakeBridge(temp);
    const walletDir = join(temp, "wallet");
    mkdirSync(walletDir, { recursive: true, mode: 0o700 });
    egressFile = join(walletDir, "egress.jsonl");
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
        WALLET_TOR: "0",
        EGRESS_ENABLED: "1",
        EGRESS_LOG_FILE: egressFile,
        EVM_RPC_URL: chain.url,
        EVM_CHAIN_ID: String(SEPOLIA),
        NODE_OPTIONS: `--require ${new URL("./loopback-only.cjs", import.meta.url).pathname}`,
        LOOPBACK_ONLY_MARKER: marker,
    };
    const config = loadConfig(env as NodeJS.ProcessEnv);
    writeFileSync(config.keyFile, `${TEST_KEY_0}\n`, { mode: 0o600 });
    writeFileSync(
        config.networksFile,
        JSON.stringify({ networks: [{ name: "Sepolia", chainId: SEPOLIA, rpcUrl: chain.url, nativeSymbol: "ETH" }] }),
    );
    writeFileSync(env.CONTACTBOOK_FILE, "[]");
    savePolicy(config, initPolicy(config, { force: true }).policy);
    client = await connect(env);
});

after(async () => {
    await client?.close().catch(() => undefined);
    await bridge?.close();
    await chain?.close();
    rmSync(temp, { recursive: true, force: true });
});

test("walkaway: with every team host unreachable, a human-approved payment completes on the user's own RPC", async () => {
    const hosts = teamHosts();
    assert.ok(
        hosts.some((host) => host.endsWith("alchemy.com")),
        "the team's default RPC is in the blocked set",
    );
    assert.ok(
        hosts.includes(
            new URL(
                JSON.parse(readFileSync(new URL("../../../zkapi/deployments/sepolia-pi.json", import.meta.url), "utf8"))
                    .protocol_server_url,
            ).hostname,
        ),
        "the team's zkAPI gateway is in the blocked set",
    );

    const before = chain.balance(RECIPIENT);
    bridge.decisions.push(true); // the human accepts the card
    const sent = await call(client, "prepare_payment", { to: RECIPIENT, amount: "0.01 ETH" });
    assert.equal(sent.status, "sent", JSON.stringify(sent));
    assert.equal(chain.balance(RECIPIENT) - before, parseEther("0.01"));
    assert.equal(bridge.seen.length, 1, "the human card was shown");

    const blocked = existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n") : [];
    assert.deepEqual(blocked, [], `the wallet tried to reach: ${blocked.join(", ")}`);
    const egress = existsSync(egressFile) ? readFileSync(egressFile, "utf8") : "";
    for (const host of hosts) assert.equal(egress.includes(host), false, `egress log mentions ${host}`);
});

test("walkaway: with ZKAPI=0, Decision Hook does not route through the team's zkAPI operator", () => {
    assert.equal(
        viaZkapi({}),
        false,
        "off unless DECISION_HOOK_VIA_ZKAPI is set (make demo sets it only with zkAPI on)",
    );
    assert.equal(viaZkapi({ DECISION_HOOK_VIA_ZKAPI: "0" }), false);
});
