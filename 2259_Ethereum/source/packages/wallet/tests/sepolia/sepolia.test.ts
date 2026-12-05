/**
 * Live Sepolia (11155111) suite: `npm run test:sepolia`. Not part of `npm
 * test`, which stays offline (fake chain, no network).
 *
 * Read-only checks run whenever the RPC answers: the default RPC, every
 * contract the wallet pins (Railgun, Uniswap V2/V3, Chainlink, Circle USDC,
 * WETH), and the real wallet MCP server reading prices and quotes from them.
 * Steps that spend test funds need SEPOLIA_TEST_KEY_FILE (a 0600 file with a
 * funded Sepolia key; ~0.001 ETH is plenty) and are skipped without it.
 *
 *   SEPOLIA_TEST_RPC=<url>          default: the wallet's built-in Sepolia RPC
 *   SEPOLIA_TEST_KEY_FILE=<file>    enables the spending steps
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Contract, JsonRpcProvider, TypedDataEncoder, Wallet, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { NETWORK_CONFIG, NetworkName } from "@railgun-community/shared-models";

import { DEFAULT_SEPOLIA_RPC_URL, SEPOLIA_CHAIN_ID } from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
import { readRpcChainId } from "../../src/rpc-chain.ts";
import { call, connect, startFakeBridge, type FakeBridge } from "../mcp/helpers/harness.ts";

const RPC = process.env.SEPOLIA_TEST_RPC?.trim() || DEFAULT_SEPOLIA_RPC_URL;
const KEY_FILE = process.env.SEPOLIA_TEST_KEY_FILE?.trim();
const LIVE = new URL("../../scripts/live", import.meta.url).pathname;

function readKey(): string | undefined {
    if (!KEY_FILE) return undefined;
    if (!existsSync(KEY_FILE)) throw new Error(`SEPOLIA_TEST_KEY_FILE ${KEY_FILE} does not exist`);
    if ((statSync(KEY_FILE).mode & 0o077) !== 0)
        throw new Error(`SEPOLIA_TEST_KEY_FILE ${KEY_FILE} is group/world-readable; chmod 600 it`);
    return readFileSync(KEY_FILE, "utf8").trim();
}

/** The constants and the generated policy live.py signs for `make demo`, so this suite tests exactly those. */
function livePolicy(): { constants: Record<string, string>; policy: Record<string, any> } {
    const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(LIVE)})
import live
print(json.dumps({"constants": {k: getattr(live, k) for k in ("UNISWAP_V2_ROUTER", "UNISWAP_V3_ROUTER", "UNISWAP_V3_QUOTER", "CHAINLINK_ETH_USD", "SEPOLIA_USDC", "SEPOLIA_WETH")}, "policy": live.live_policy({}, {})}))
`;
    const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`live.py failed:\n${run.stderr}`);
    return JSON.parse(run.stdout.trim().split("\n").at(-1)!);
}

const temp = mkdtempSync(join(tmpdir(), "sepolia-live-"));
const key = readKey();
const funded = key ? false : "set SEPOLIA_TEST_KEY_FILE (a funded Sepolia test key) to run the spending steps";
const { constants, policy: generatedPolicy } = livePolicy();
let provider: JsonRpcProvider;
let reachable: true | string = true;
let bridge: FakeBridge | undefined;
let client: Client | undefined;
let address = "";

before(async () => {
    provider = new JsonRpcProvider(RPC, SEPOLIA_CHAIN_ID, { staticNetwork: true });
    try {
        await provider.getBlockNumber();
    } catch (error) {
        reachable = `Sepolia RPC unreachable: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`;
        return;
    }
    bridge = await startFakeBridge(temp);
    const walletDir = join(temp, "wallet");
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
        WALLET_APPROVAL_TIMEOUT_MS: "60000",
        WALLET_SIGNER_ENABLED: "0",
        EVM_RPC_URL: RPC,
        EVM_CHAIN_ID: String(SEPOLIA_CHAIN_ID),
    };
    const config = loadConfig(env as NodeJS.ProcessEnv);
    const wallet = key ? new Wallet(key) : Wallet.createRandom();
    address = wallet.address;
    writeFileSync(config.keyFile, `${wallet.privateKey}\n`, { mode: 0o600 });
    writeFileSync(
        config.networksFile,
        JSON.stringify({
            activeChainId: SEPOLIA_CHAIN_ID,
            networks: [{ name: "Sepolia", chainId: SEPOLIA_CHAIN_ID, rpcUrl: RPC, nativeSymbol: "ETH" }],
        }),
    );
    writeFileSync(env.CONTACTBOOK_FILE, "[]");
    const base = initPolicy(config, { force: true }).policy;
    savePolicy(config, {
        ...base,
        ...generatedPolicy,
        // The spending step pays the wallet's own address back.
        agent: { ...generatedPolicy.agent, allowlists: { addresses: [address], tokenRecipients: [] } },
    } as never);
    client = await connect(env);
});

after(async () => {
    await client?.close().catch(() => undefined);
    await bridge?.close();
    provider?.destroy();
    rmSync(temp, { recursive: true, force: true });
});

const online = () => (reachable === true ? false : reachable);

test("the built-in default RPC serves Sepolia", { skip: online() }, async () => {
    assert.equal(await readRpcChainId(RPC), SEPOLIA_CHAIN_ID);
});

test(
    "every contract the wallet pins exists on Sepolia (Railgun, Uniswap V2/V3, Chainlink, USDC, WETH)",
    { skip: online() },
    async () => {
        const railgun = NETWORK_CONFIG[NetworkName.EthereumSepolia];
        const pinned: Record<string, string> = {
            "Railgun proxy": railgun.proxyContract,
            "Railgun RelayAdapt": railgun.relayAdaptContract,
            "Uniswap V2 Router02": constants.UNISWAP_V2_ROUTER!,
            "Uniswap V3 SwapRouter02": constants.UNISWAP_V3_ROUTER!,
            "Uniswap V3 QuoterV2": constants.UNISWAP_V3_QUOTER!,
            "Chainlink ETH/USD": constants.CHAINLINK_ETH_USD!,
            "Circle USDC": constants.SEPOLIA_USDC!,
            WETH: constants.SEPOLIA_WETH!,
        };
        assert.equal(
            railgun.baseToken.wrappedAddress.toLowerCase(),
            constants.SEPOLIA_WETH!.toLowerCase(),
            "Railgun's wrapped base token is the WETH the wallet pins",
        );
        for (const [name, at] of Object.entries(pinned)) {
            assert.notEqual(await provider.getCode(at), "0x", `${name} (${at}) has no code on Sepolia`);
        }
    },
);

test("Chainlink ETH/USD answers a positive price", { skip: online() }, async () => {
    const feed = new Contract(
        constants.CHAINLINK_ETH_USD!,
        [
            "function latestRoundData() view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80)",
            "function decimals() view returns (uint8)",
        ],
        provider,
    );
    const [, answer, , updatedAt] = (await feed.getFunction("latestRoundData")()) as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
    ];
    assert.ok(answer > 0n, "positive price");
    assert.ok(updatedAt > 0n, "has been updated");
    assert.equal(Number(await feed.getFunction("decimals")()), 8);
});

test("Circle USDC's EIP-712 domain is what x402 payments sign", { skip: online() }, async () => {
    const usdc = new Contract(
        constants.SEPOLIA_USDC!,
        [
            "function name() view returns (string)",
            "function version() view returns (string)",
            "function decimals() view returns (uint8)",
            "function DOMAIN_SEPARATOR() view returns (bytes32)",
        ],
        provider,
    );
    const [name, version, decimals, separator] = await Promise.all([
        usdc.getFunction("name")(),
        usdc.getFunction("version")(),
        usdc.getFunction("decimals")(),
        usdc.getFunction("DOMAIN_SEPARATOR")(),
    ]);
    assert.equal(Number(decimals), 6);
    assert.equal(
        separator,
        TypedDataEncoder.hashDomain({
            name,
            version,
            chainId: SEPOLIA_CHAIN_ID,
            verifyingContract: constants.SEPOLIA_USDC!,
        }),
    );
});

test(
    "wallet server on Sepolia: doctor is healthy, prices come from the Chainlink feed",
    { skip: online() },
    async () => {
        const doctor = await call(client!, "wallet_doctor");
        const rpc = (doctor.checks as Array<{ check: string; ok: boolean; detail?: string }>).find(
            (c) => c.check === "rpc",
        );
        assert.equal(rpc?.ok, true, JSON.stringify(doctor));
        assert.match(String(rpc?.detail), /chain 11155111 via Sepolia/);
        const eth = await call(client!, "wallet_token_price", { token: "ETH" });
        assert.equal(eth.__isError, false, JSON.stringify(eth));
        assert.ok(Number(eth.priceUsd) > 0, JSON.stringify(eth));
        // The feed is preferred; a stale testnet feed falls back to the signed price with a warning.
        assert.ok(
            eth.usdSource === "chainlink" || (eth.warnings as string[]).some((w) => /stale|signed/.test(w)),
            JSON.stringify(eth),
        );
    },
);

test(
    "wallet server on Sepolia: a USDC buy quote is read from the official Uniswap deployment",
    { skip: online() },
    async () => {
        const quote = await call(client!, "wallet_buy_quote", { token: constants.SEPOLIA_USDC!, spend: "0.0001" });
        // Testnet pools are not priced like the feed, so the guard may refuse; either
        // way the answer is a structured quote from the real venue, not an RPC error.
        assert.ok(quote.quoteId || (Array.isArray(quote.reasons) && quote.reasons.length), JSON.stringify(quote));
        assert.doesNotMatch(JSON.stringify(quote), /could not detect network|ECONNREFUSED|missing revert data/);
    },
);

test(
    "spend: the wallet sends 0.00001 ETH back to itself on Sepolia, approved once, confirmed on-chain",
    { skip: online() || funded, timeout: 300_000 },
    async () => {
        const balance = await provider.getBalance(address);
        assert.ok(balance > parseEther("0.0002"), `fund ${address} with a little Sepolia ETH (has ${balance} wei)`);
        bridge!.decisions.push(true);
        const sent = await call(client!, "wallet_send_transaction", {
            to: address,
            value: "0.00001",
            intent: "sepolia live test",
        });
        assert.equal(sent.state, "confirmed", JSON.stringify(sent));
        const hash = (sent.txHashes as string[])[0]!;
        const receipt = await provider.getTransactionReceipt(hash);
        assert.equal(receipt?.status, 1);
        assert.equal(bridge!.seen.length >= 1, true, "the human approval window was shown");
    },
);
