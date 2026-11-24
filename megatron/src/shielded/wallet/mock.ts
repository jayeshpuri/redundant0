import { randomBytes } from "node:crypto";
import type { ResolvedDraft } from "../intent.ts";
import type { Balance, Estimate, PopulatedTx, WalletBackend, WalletInfo } from "./backend.ts";

/** Test double. `tamper` lets tests simulate a backend/SDK/RPC that builds something different from what was approved. */
export class MockBackend implements WalletBackend {
  readonly broadcastMode = "broadcaster" as const;
  tamper: Partial<PopulatedTx["effect"]> | null = null;
  simulateResult: { ok: boolean; reason?: string } = { ok: true };
  broadcasts: PopulatedTx[] = [];
  private wallets = new Map<string, WalletInfo>();

  async start() {}

  async createWallet(_enc: string) {
    const info = this.fake();
    return { ...info, mnemonic: "test test test test test test test test test test test junk" };
  }
  async importWallet(_enc: string, _mnemonic: string) { return this.fake(); }
  async loadWallet(_enc: string, walletId: string) {
    const w = this.wallets.get(walletId);
    if (w) return w;
    // Mock wallets are process-local; a CLI/test process may only have the ID.
    return {
      walletId,
      railgunAddress: "0zk1" + "q".repeat(120),
      publicAddress: "0x" + "11".repeat(20),
    };
  }

  async resolveEns(name: string): Promise<string | null> {
    return name.toLowerCase().endsWith(".eth") ? "0x" + "22".repeat(20) : null;
  }

  async exportMnemonic(): Promise<string> {
    return "test test test test test test test test test test test junk";
  }

  async balances(): Promise<Balance[]> {
    return [
      { symbol: "ETH", address: "native", decimals: 18, public: "1", shielded: "0.5", spendable: "0.4", clearing: "0.1" },
      { symbol: "USDC", address: "0x5FbDB2315678afecb367f032d93F642f64180aa3", decimals: 6, public: "100", shielded: "50", spendable: "40", clearing: "10" },
    ];
  }

  async estimate(d: ResolvedDraft): Promise<Estimate> {
    return {
      gas: 900_000n,
      feeBase: BigInt(d.amountBase) / 100n, // 1% broadcaster fee
      gasWei: 900_000n,
      maxFeePerGas: 1n,
      maxPriorityFeePerGas: 1n,
    };
  }

  async proveAndPopulate(d: ResolvedDraft): Promise<PopulatedTx> {
    const effect = {
      action: d.action, chainId: d.chainId, tokenAddress: d.tokenAddress,
      amountBase: BigInt(d.amountBase), recipientAddress: d.recipientAddress,
      feeBase: BigInt(d.amountBase) / 100n, gasWei: 900_000n,
      contractsTouched: ["railgun"],
      ...(this.tamper ?? {}),
    };
    return { raw: { mock: true }, effect };
  }

  async simulate() { return this.simulateResult; }

  async broadcast(tx: PopulatedTx) {
    this.broadcasts.push(tx);
    return { txHash: "0x" + randomBytes(32).toString("hex"), via: "broadcaster" as const };
  }

  private fake(): WalletInfo {
    const w = {
      walletId: randomBytes(8).toString("hex"),
      railgunAddress: "0zk1" + "q".repeat(120),
      publicAddress: "0x" + randomBytes(20).toString("hex"),
    };
    this.wallets.set(w.walletId, w);
    return w;
  }
}
