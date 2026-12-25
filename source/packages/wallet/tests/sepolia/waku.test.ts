/**
 * Live Railgun broadcaster over Waku on Sepolia (11155111): part of
 * `npm run test:sepolia`, never of the offline `npm test`.
 *
 * - Discovery (no spend, always runs): start the real Waku client on Sepolia
 *   and expect at least one broadcaster quoting a WETH fee within 90 s. Skipped
 *   with a reason when Waku peers cannot be reached (offline).
 * - Spend (needs SEPOLIA_TEST_KEY_FILE): a real Railgun wallet (signer data in
 *   SEPOLIA_TEST_SIGNER_DIR, default <tmp>/safesign-sepolia-waku-signer, kept so the
 *   merkletree scan and shielded funds are reused) is funded from the test key,
 *   shields a little ETH as WETH if needed, then makes a private transfer to
 *   itself through a broadcaster. The mined transaction's `from` must be the
 *   broadcaster, never the test key's or the wallet's own 0x. Shielded funds
 *   must clear Private POI before they can be spent: if they are still
 *   clearing, the test says so and skips; rerun later with the same signer dir.
 *
 *   SEPOLIA_TEST_RPC=<url>          default: the wallet's built-in Sepolia RPC
 *   SEPOLIA_TEST_KEY_FILE=<file>    enables the spend (0600, funded Sepolia key)
 *   SEPOLIA_TEST_SIGNER_DIR=<dir>   Railgun signer data for the spend
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BroadcasterConnectionStatus } from "@railgun-community/shared-models";
import { JsonRpcProvider, Wallet, formatEther, parseEther } from "ethers";

import { DEFAULT_SEPOLIA_RPC_URL, SEPOLIA_CHAIN_ID } from "../../src/chains.ts";
import { loadConfig } from "../../src/shielded/config.ts";
import { Keystore } from "../../src/shielded/keystore.ts";
import { DEFAULT_POLICY, PolicyEngine } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { NoBroadcasterError } from "../../src/shielded/wallet/backend.ts";
import { WakuBroadcaster } from "../../src/shielded/wallet/broadcaster.ts";

const RPC = process.env.SEPOLIA_TEST_RPC?.trim() || DEFAULT_SEPOLIA_RPC_URL;
const KEY_FILE = process.env.SEPOLIA_TEST_KEY_FILE?.trim();
const SIGNER_DIR = process.env.SEPOLIA_TEST_SIGNER_DIR?.trim() || join(tmpdir(), "safesign-sepolia-waku-signer");
const SEPOLIA_WETH = "0xfff9976782d46cc05630d1f6ebab18b2324d6b14";
// Test funds only; the signer data stays on this machine.
const SIGNER_PASSPHRASE = "safesign sepolia waku live test";

function readKey(): string | undefined {
    if (!KEY_FILE) return undefined;
    if (!existsSync(KEY_FILE)) throw new Error(`SEPOLIA_TEST_KEY_FILE ${KEY_FILE} does not exist`);
    if ((statSync(KEY_FILE).mode & 0o077) !== 0)
        throw new Error(`SEPOLIA_TEST_KEY_FILE ${KEY_FILE} is group/world-readable; chmod 600 it`);
    return readFileSync(KEY_FILE, "utf8").trim();
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test(
    "discovery: a Railgun broadcaster on Sepolia quotes a WETH fee over Waku within 90 s",
    { timeout: 240_000 },
    async (t) => {
        // No trusted fee signer (none is published for Sepolia): quotes are checked
        // against each broadcaster's own key; the signer's fee cap bounds the fee.
        const waku = new WakuBroadcaster(SEPOLIA_CHAIN_ID, { torActive: () => false, peerDiscoveryTimeoutMs: 60_000 });
        try {
            try {
                await waku.start();
            } catch (error) {
                t.skip(
                    `Waku did not start (offline?): ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`,
                );
                return;
            }
            let quote;
            try {
                quote = await waku.quote(SEPOLIA_WETH, false, 90_000);
            } catch (error) {
                if (
                    error instanceof NoBroadcasterError &&
                    waku.connectionStatus() !== BroadcasterConnectionStatus.Connected
                ) {
                    t.skip(`no Waku peers reached (offline?): status ${waku.connectionStatus()}`);
                    return;
                }
                throw error;
            }
            assert.equal(quote.tokenAddress.toLowerCase(), SEPOLIA_WETH);
            assert.match(quote.railgunAddress, /^0zk1/);
            assert.ok(quote.feePerUnitGas > 0n);
            assert.ok(quote.expiration > Date.now());
            // Context for the fee cap: fee = gas * gasPrice * feePerUnitGas / 1e18, and a
            // private transfer is roughly 1-1.5M gas.
            const gasPrice =
                (await new JsonRpcProvider(RPC, SEPOLIA_CHAIN_ID, { staticNetwork: true }).getFeeData()).gasPrice ?? 0n;
            const fee = (1_200_000n * gasPrice * quote.feePerUnitGas) / 10n ** 18n;
            t.diagnostic(
                `WETH feePerUnitGas ${quote.feePerUnitGas}; at ${gasPrice} wei gas, ~${formatEther(fee)} WETH for 1.2M gas`,
            );
        } finally {
            await waku.stop();
        }
    },
);

const key = readKey();

test(
    "spend: a private transfer goes out through a broadcaster, so the chain never sees our 0x",
    {
        skip: key ? false : "set SEPOLIA_TEST_KEY_FILE (a funded Sepolia test key) to run the spend",
        timeout: 60 * 60_000,
    },
    async (t) => {
        const funder = new Wallet(key!, new JsonRpcProvider(RPC, SEPOLIA_CHAIN_ID, { staticNetwork: true }));
        const provider = funder.provider as JsonRpcProvider;
        mkdirSync(SIGNER_DIR, { recursive: true, mode: 0o700 });
        const cfg = loadConfig({
            WALLET_SIGNER_DIR: SIGNER_DIR,
            WALLET_SIGNER_CHAIN_ID: String(SEPOLIA_CHAIN_ID),
            WALLET_SIGNER_RPC_URLS: RPC,
            WALLET_SIGNER_BROADCAST: "waku",
            WALLET_SIGNER_POI: "real",
            WALLET_SIGNER_TOR_BREAKGLASS: "1",
            WALLET_SIGNER_RECEIPT_TIMEOUT_MS: String(5 * 60_000),
            WALLET_SIGNER_IDLE_LOCK_MS: "0",
        });
        const store = new Store(cfg.dir);
        const keys = new Keystore(store, 0);
        const policy = new PolicyEngine(store, keys);
        const { createRailgunBackend } = await import("../../src/shielded/wallet/factory.ts");
        const backend = await createRailgunBackend(cfg);
        try {
            await backend.start();
            const signer = new Signer(cfg, store, keys, policy, backend);
            if (signer.hasWallet()) await signer.unlock(SIGNER_PASSPHRASE);
            else await signer.createWallet(SIGNER_PASSPHRASE);
            const me = signer.walletInfo()!;
            // The broadcaster's gas fee is a fixed cost, so the default 3% fee-to-amount
            // cap would refuse a test-sized send; the approved fee cap still applies.
            signer.setPolicy({ ...DEFAULT_POLICY, maxFeeBps: 10_000 });

            const spendable = async () => {
                const weth = (await signer.balances()).find((b) => b.symbol === "WETH");
                return { spendable: parseEther(weth?.spendable ?? "0"), shielded: parseEther(weth?.shielded ?? "0") };
            };
            const amount = "0.001";
            const need = parseEther("0.004"); // amount + broadcaster fee headroom
            let bal = await spendable();
            if (bal.shielded < need) {
                // Fund the wallet's public 0x for the shield (shield is always self-signed).
                const shieldEth = parseEther("0.006");
                const gasBuffer = parseEther("0.002");
                const have = await provider.getBalance(me.publicAddress);
                if (have < shieldEth + gasBuffer) {
                    const tx = await funder.sendTransaction({
                        to: me.publicAddress,
                        value: shieldEth + gasBuffer - have,
                    });
                    await tx.wait();
                }
                const shield = await signer.submit({
                    action: "shield",
                    token: "ETH",
                    amount: "0.006",
                    recipient: "self",
                    chainId: SEPOLIA_CHAIN_ID,
                });
                assert.equal(shield.status, "pending_approval", JSON.stringify(shield));
                const shielded = await signer.approve(shield.id!, signer.describe(shield.id!)!.hash);
                assert.equal(shielded.status, "confirmed", JSON.stringify(shielded));
                assert.equal(shielded.via, "public_wallet", "shield spends from the public 0x");
            }
            // Wait (up to 20 min) for the shielded WETH to clear Private POI.
            const deadline = Date.now() + 20 * 60_000;
            while ((bal = await spendable()).spendable < need && Date.now() < deadline) await sleep(30_000);
            if (bal.spendable < need) {
                t.skip(
                    `shielded WETH is still clearing Private POI (spendable ${bal.spendable} wei); rerun later with SEPOLIA_TEST_SIGNER_DIR=${SIGNER_DIR}`,
                );
                return;
            }

            const sent = await signer.submit({
                action: "private_transfer",
                token: "WETH",
                amount,
                recipient: me.railgunAddress,
                chainId: SEPOLIA_CHAIN_ID,
            });
            assert.equal(sent.status, "pending_approval", JSON.stringify(sent));
            const described = signer.describe(sent.id!)!;
            assert.equal(described.broadcastMode, "broadcaster");
            assert.equal(described.linksPublicAddress, false);
            assert.ok(described.becomesPublic.includes("Waku peers: your IP address (not your 0x)"));
            const done = await signer.approve(sent.id!, described.hash);
            assert.ok(done.status === "confirmed" || done.status === "submitted", JSON.stringify(done));
            assert.equal(done.via, "broadcaster");
            const tx = await provider.getTransaction(done.txHash!);
            assert.ok(tx, `transaction ${done.txHash} not found`);
            const from = tx.from.toLowerCase();
            assert.notEqual(from, funder.address.toLowerCase(), "the test key's 0x must not send it");
            assert.notEqual(from, me.publicAddress.toLowerCase(), "the wallet's own 0x must not send it");
            t.diagnostic(`private transfer ${done.txHash} sent by broadcaster ${tx.from}`);
        } finally {
            await backend.stop();
        }
    },
);
