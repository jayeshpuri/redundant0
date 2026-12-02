import { randomBytes } from "node:crypto";
import type { ResolvedDraft } from "../intent.ts";
import type {
    Balance,
    Estimate,
    PoiSummary,
    PopulatedTx,
    ProgressCallback,
    ReceiptResult,
    TxEffect,
    WalletBackend,
    WalletInfo,
} from "./backend.ts";
import { BroadcasterRefusedError, NoBroadcasterError, PoiInvalidError } from "./backend.ts";

/**
 * Test double. It behaves like the real backend's default mode
 * (`public_wallet`: no broadcaster fee, your 0x pays gas) unless built with
 * `{ broadcastMode: "broadcaster" }`. `tamper` lets tests simulate a
 * backend/SDK/RPC that builds something different from what was approved.
 */
export class MockBackend implements WalletBackend {
    readonly offline = true;
    readonly broadcastMode: "broadcaster" | "public_wallet";
    tamper: Partial<TxEffect> | null = null;
    simulateResult: { ok: boolean; reason?: string } = { ok: true };
    receiptResult: ReceiptResult = { status: "confirmed", blockNumber: 1 };
    broadcasts: PopulatedTx[] = [];
    progress: number[] = [];
    afterSends: string[] = [];
    rescans = 0;
    stopped = false;
    /**
     * Broadcaster mode only: pretend no broadcaster on Waku takes the fee
     * token, at the first quote ("estimate") or at the re-quote just before
     * proving ("requote").
     */
    noBroadcasterAt: "estimate" | "requote" | null = null;
    /** Broadcaster mode: the next N broadcasts are refused by a broadcaster (nothing sent). */
    refuseBroadcasts = 0;
    refusalReason = "Could not validate Proof of Innocence - Broadcaster cannot process this transaction.";
    /** Broadcaster mode: our own POI does not validate at proving time. */
    poiInvalid: string | null = null;
    proofs = 0;
    private wallets = new Map<string, WalletInfo>();

    constructor(opts: { broadcastMode?: "broadcaster" | "public_wallet" } = {}) {
        this.broadcastMode = opts.broadcastMode ?? "public_wallet";
    }

    async start() {}
    async stop() {
        this.stopped = true;
    }

    async createWallet(_enc: string) {
        const info = this.fake();
        return { ...info, mnemonic: "test test test test test test test test test test test junk" };
    }
    async importWallet(_enc: string, _mnemonic: string) {
        return this.fake();
    }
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
            {
                symbol: "USDC",
                address: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
                decimals: 6,
                public: "100",
                shielded: "50",
                spendable: "40",
                clearing: "10",
            },
            {
                symbol: "WETH",
                address: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14",
                decimals: 18,
                public: "0",
                shielded: "0.5",
                spendable: "0.4",
                clearing: "0.1",
            },
            {
                symbol: "ETH",
                address: "native",
                decimals: 18,
                public: "1",
                shielded: "0.5",
                spendable: "0.4",
                clearing: "0.1",
            },
        ];
    }

    private fee(d: ResolvedDraft): bigint {
        // Broadcasters charge in the sent token; self-signing pays native gas instead.
        return this.broadcastMode === "broadcaster" && d.action !== "shield" ? BigInt(d.amountBase) / 100n : 0n;
    }

    /** Mock pool price for private swaps: 1 input base unit -> 2 output base units. */
    swapRate = 2n;

    private noBroadcaster(stage: "estimate" | "requote", d: ResolvedDraft): void {
        if (this.broadcastMode !== "broadcaster" || d.action === "shield" || this.noBroadcasterAt !== stage) return;
        throw new NoBroadcasterError(
            `No Railgun broadcaster on Waku accepts ${d.tokenAddress} as fee on chain ${d.chainId} (mock).`,
        );
    }

    async estimate(d: ResolvedDraft): Promise<Estimate> {
        this.noBroadcaster("estimate", d);
        const swap = d.swap
            ? (() => {
                  const expected = BigInt(d.amountBase) * this.swapRate;
                  return {
                      expectedOutBase: expected,
                      minOutBase: (expected * BigInt(10_000 - d.swap.slippageBps)) / 10_000n,
                      path: [d.tokenAddress, d.swap.tokenOutAddress],
                  };
              })()
            : undefined;
        return {
            gas: 900_000n,
            feeBase: this.fee(d),
            gasWei: 900_000n,
            maxFeePerGas: 1n,
            maxPriorityFeePerGas: 1n,
            ...(swap ? { swap } : {}),
        };
    }

    async proveAndPopulate(
        d: ResolvedDraft,
        _w: WalletInfo,
        _enc: string,
        onProgress?: ProgressCallback,
    ): Promise<PopulatedTx> {
        this.noBroadcaster("requote", d);
        this.proofs += 1;
        if (this.poiInvalid && this.broadcastMode === "broadcaster" && d.action !== "shield") {
            throw new PoiInvalidError(
                `Proof of Innocence for this transaction does not validate locally: ${this.poiInvalid}.`,
            );
        }
        for (const step of [0.25, 0.5, 1]) {
            this.progress.push(step);
            onProgress?.(step);
        }
        // Like the real decoder (effect.ts): only a shield or unshield through
        // RelayAdapt moves native ETH. Inside the pool ETH is WETH, so a private
        // transfer or swap is never native, whatever the draft says.
        const native = Boolean(d.native) && (d.action === "shield" || d.action === "unshield");
        const effect: TxEffect = {
            action: d.action,
            chainId: d.chainId,
            tokenAddress: d.tokenAddress,
            amountBase: BigInt(d.amountBase),
            recipientAddress: d.recipientAddress,
            feeBase: this.fee(d),
            gasWei: 900_000n,
            contractsTouched: ["railgun"],
            native,
            nativeValueWei: native && d.action === "shield" ? BigInt(d.amountBase) : 0n,
            verified: { target: true, token: true, amount: true, recipient: d.action === "unshield" },
            ...(d.swap
                ? {
                      contractsTouched: ["railgun", d.tokenAddress.toLowerCase(), d.swap.router.toLowerCase()],
                      swap: {
                          router: d.swap.router.toLowerCase(),
                          path: d.swap.path.map((p) => p.toLowerCase()),
                          amountIn: (BigInt(d.amountBase) * 9975n) / 10_000n,
                          minOut: BigInt(d.swap.minOutBase),
                          recipient: "relay-adapt",
                          approveSpender: d.swap.router.toLowerCase(),
                          approveAmount: (BigInt(d.amountBase) * 9975n) / 10_000n,
                          reshieldTokens: [d.swap.tokenOutAddress.toLowerCase()],
                      },
                  }
                : {}),
            ...(this.tamper ?? {}),
        };
        return { raw: { mock: true }, effect };
    }

    async simulate() {
        return this.simulateResult;
    }

    async broadcast(tx: PopulatedTx) {
        if (this.refuseBroadcasts > 0) {
            this.refuseBroadcasts -= 1;
            throw new BroadcasterRefusedError(
                `Received response error from broadcaster. (${this.refusalReason})`,
                `0zk1mockbroadcaster${this.refuseBroadcasts}`,
                this.refusalReason,
            );
        }
        this.broadcasts.push(tx);
        return { txHash: "0x" + randomBytes(32).toString("hex"), via: this.broadcastMode };
    }

    async waitForReceipt(): Promise<ReceiptResult> {
        return this.receiptResult;
    }

    async afterSend(_walletId: string, txHash: string) {
        this.afterSends.push(txHash);
    }

    async poiSummary(): Promise<PoiSummary> {
        return {
            mode: "off",
            nodes: [],
            pendingByToken: { USDC: "10000000" },
            pendingSpentProofs: 0,
            note: "mock backend",
        };
    }

    async rescan() {
        this.rescans += 1;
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
