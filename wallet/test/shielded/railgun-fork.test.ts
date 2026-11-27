/**
 * Opt-in end-to-end test of the REAL Railgun backend on a local Sepolia fork.
 *
 *   bash wallet/scripts/chain.sh up            # Anvil fork of Sepolia on :8555
 *   npx tsx wallet/scripts/dev-poi.ts &        # fake POI node on :8547
 *   RAILGUN_FORK_TEST=1 RAILGUN_FORK_RPC=http://127.0.0.1:8555 npx tsx --test wallet/test/shielded/railgun-fork.test.ts
 *
 * Covers: engine start, wallet create, shield native ETH, scan until
 * spendable, private transfer to a second wallet (ZK proof), recipient scan,
 * unshield as native ETH to a public address, receipts. Self-signed
 * (`public_wallet`) with the dev POI node: the defaults. Needs network access
 * for Railgun's quick-sync and the proving artifacts on first run.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonRpcProvider, Wallet } from "ethers";

import { loadConfig } from "../../src/shielded/config.ts";
import { Keystore } from "../../src/shielded/keystore.ts";
import { DEFAULT_POLICY, PolicyEngine } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { createRailgunBackend } from "../../src/shielded/wallet/factory.ts";

const enabled = process.env.RAILGUN_FORK_TEST === "1";
const RPC = process.env.RAILGUN_FORK_RPC ?? "http://127.0.0.1:8545";
const POI = process.env.RAILGUN_FORK_POI ?? "http://127.0.0.1:8547";
const PASS = "correct horse battery staple";

async function until<T>(label: string, fn: () => Promise<T | undefined>, timeoutMs = 10 * 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test(
  "real Railgun backend on a Sepolia fork: shield ETH -> private transfer -> unshield ETH",
  { skip: enabled ? false : "set RAILGUN_FORK_TEST=1 (needs wallet/scripts/chain.sh and dev-poi.ts)", timeout: 45 * 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "railgun-fork-"));
    const cfg = loadConfig({
      ...process.env,
      WALLET_SIGNER_DIR: dir,
      WALLET_SIGNER_CHAIN_ID: "11155111",
      WALLET_SIGNER_RPC_URLS: RPC,
      WALLET_SIGNER_SIM_RPC: "",
      WALLET_SIGNER_POI: "dev",
      WALLET_SIGNER_POI_NODES: POI,
      WALLET_SIGNER_BROADCAST: "public_wallet",
      WALLET_SIGNER_APPROVAL_TIMEOUT_MS: String(30 * 60_000),
      WALLET_SIGNER_RECEIPT_TIMEOUT_MS: "60000",
    });
    const backend = await createRailgunBackend(cfg);
    await backend.start();
    const provider = new JsonRpcProvider(RPC);
    const stores: Store[] = [];
    try {
      const makeSigner = async (name: string) => {
        const store = new Store(join(dir, `${name}.db`));
        stores.push(store);
        const keys = new Keystore(store, 0);
        const signer = new Signer(cfg, store, keys, new PolicyEngine(store, keys), backend);
        const { info } = await signer.createWallet(PASS);
        signer.setPolicy({ ...DEFAULT_POLICY, allowedTokens: ["USDC", "WETH"], perTxMax: { USDC: "100", WETH: "1" }, dailyMax: { USDC: "300", WETH: "2" } });
        return { signer, info };
      };
      const alice = await makeSigner("alice");
      const bob = await makeSigner("bob");

      await provider.send("anvil_setBalance", [alice.info.publicAddress, "0x56BC75E2D63100000"]);

      // 1. Shield 0.01 ETH (RelayAdapt wrapBase + shield).
      const shield = await alice.signer.submit({ action: "shield", token: "ETH", amount: "0.01", recipient: "self", chainId: 11155111 });
      assert.equal(shield.status, "pending_approval", JSON.stringify(shield));
      const shielded = await alice.signer.approve(shield.id!, alice.signer.describe(shield.id!)!.hash);
      assert.equal(shielded.status, "confirmed", JSON.stringify(shielded));

      await until("alice spendable ETH", async () => {
        const eth = (await alice.signer.balances()).find((b) => b.symbol === "ETH");
        return eth && Number(eth.spendable) > 0 ? eth : undefined;
      });

      // 2. Private transfer 0.004 ETH (held as WETH) to Bob: real Groth16 proof.
      const send = await alice.signer.submit({ action: "private_transfer", token: "WETH", amount: "0.004", recipient: bob.info.railgunAddress, chainId: 11155111 });
      assert.equal(send.status, "pending_approval", JSON.stringify(send));
      assert.ok(send.rules!.includes("self_sign_links_public_address"));
      const sent = await alice.signer.approve(send.id!, alice.signer.describe(send.id!)!.hash);
      assert.equal(sent.status, "confirmed", JSON.stringify(sent));
      assert.equal(sent.proofProgress, 1);

      await until("bob receives WETH", async () => {
        const weth = (await bob.signer.balances()).find((b) => b.symbol === "WETH");
        return weth && Number(weth.shielded) >= 0.004 ? weth : undefined;
      });

      // 3. Unshield 0.002 ETH as native ETH to a fresh public address.
      const payee = Wallet.createRandom().address;
      const unshield = await alice.signer.submit({ action: "unshield", token: "ETH", amount: "0.002", recipient: payee, chainId: 11155111 });
      assert.equal(unshield.status, "pending_approval", JSON.stringify(unshield));
      const out = await alice.signer.approve(unshield.id!, alice.signer.describe(unshield.id!)!.hash);
      assert.equal(out.status, "confirmed", JSON.stringify(out));
      // Railgun takes its unshield fee from the amount, so the payee gets slightly less.
      const received = await provider.getBalance(payee);
      assert.ok(received > 0n && received <= 2_000_000_000_000_000n, `payee received ${received}`);
    } finally {
      // Release everything so the runner exits by itself and prints its TAP
      // totals (#20): backend.stop() also frees the SDK providers and the
      // prover's worker threads.
      await backend.stop();
      provider.destroy();
      for (const store of stores) store.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
