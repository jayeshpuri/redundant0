/**
 * REAL backend: Railgun Wallet SDK + ethers. Type-checked against the pinned
 * @railgun-community/wallet 10.4.0 and shared-models 7.6.1 packages.
 *
 * Docs: https://docs.railgun.org/developer-guide/wallet/getting-started
 *
 * Modes (see config.ts):
 * - broadcast: `public_wallet` (library default, self-sign; links your 0x) or
 *   `waku` (a Railgun broadcaster signs; `make demo` default).
 * - POI: `real` (default; public POI nodes) or `off`.
 */
import { join } from "node:path";
import * as fs from "node:fs";
import { mkdirSync } from "node:fs";
import LevelDOWN from "leveldown"; // the engine expects the abstract-leveldown API (as in Railgun's docs)
import { Contract, HDNodeWallet, Mnemonic, JsonRpcProvider, keccak256, type ContractTransaction } from "ethers";
import {
    startRailgunEngine,
    stopRailgunEngine,
    loadProvider,
    unloadProvider,
    createRailgunWallet,
    loadWalletByID,
    gasEstimateForUnprovenTransfer,
    generateTransferProof,
    populateProvedTransfer,
    gasEstimateForUnprovenUnshield,
    generateUnshieldProof,
    populateProvedUnshield,
    gasEstimateForUnprovenUnshieldBaseToken,
    generateUnshieldBaseTokenProof,
    populateProvedUnshieldBaseToken,
    gasEstimateForShield,
    populateShield,
    gasEstimateForShieldBaseToken,
    populateShieldBaseToken,
    gasEstimateForUnprovenCrossContractCalls,
    generateCrossContractCallsProof,
    populateProvedCrossContractCalls,
    getShieldPrivateKeySignatureMessage,
    calculateBroadcasterFeeERC20Amount,
    getProver,
    refreshBalances,
    rescanFullUTXOMerkletreesAndWallets,
    walletForID,
    ArtifactStore,
    ArtifactDownloader,
    generatePOIsForWallet,
    refreshReceivePOIsForWallet,
    getChainTxidsStillPendingSpentPOIs,
    POIValidator,
    getWalletMnemonic,
    setLoggers,
    setOnUTXOMerkletreeScanCallback,
    setOnTXIDMerkletreeScanCallback,
} from "@railgun-community/wallet";
import {
    NetworkName,
    NETWORK_CONFIG,
    TXIDVersion,
    EVMGasType,
    ChainType,
    getEVMGasTypeForTransaction,
    calculateGasPrice,
    type RailgunERC20AmountRecipient,
    type RailgunNFTAmountRecipient,
    type RailgunPopulateTransactionResponse,
    type TransactionGasDetails,
} from "@railgun-community/shared-models";
import { WalletBalanceBucket } from "@railgun-community/engine";

import type { BroadcastMode, PoiMode } from "../config.ts";
import type { ResolvedDraft } from "../intent.ts";
import { formatAmount, listShieldedPools, listTokens } from "../tokens.ts";
import { Interface } from "ethers";
import type {
    Balance,
    Estimate,
    PoiSummary,
    PopulatedTx,
    PreTransaction,
    ProgressCallback,
    ReceiptResult,
    WalletBackend,
    WalletInfo,
} from "./backend.ts";
import { PoiInvalidError } from "./backend.ts";
import { WakuBroadcaster, type BroadcasterPayload, type BroadcasterQuote } from "./broadcaster.ts";
import { decodeRailgunEffect, type RailgunContracts } from "./effect.ts";
import { assertTestnetChain } from "../../testnet.ts";
import { describeHost, nowIso, recordWalletEgress } from "../../mcp/egress.ts";
import { assertRpcChainId } from "../../rpc-chain.ts";

const TXID = TXIDVersion.V2_PoseidonMerkle;
/** One cross-contract call, in the SDK's own ethers typing (see swapCalls). */
type SdkContractCall = Parameters<typeof generateCrossContractCallsProof>[8][number];
const SWAP_IFACE = new Interface([
    "function approve(address spender, uint256 amount) returns (bool)",
    "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
    "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
]);
const ERC20_ABI = [
    "function allowance(address owner, address spender) view returns (uint256)",
    "function approve(address spender, uint256 amount) returns (bool)",
    "function balanceOf(address owner) view returns (uint256)",
];
const PENDING_BUCKETS = [
    WalletBalanceBucket.ShieldPending,
    WalletBalanceBucket.ShieldBlocked,
    WalletBalanceBucket.ProofSubmitted,
    WalletBalanceBucket.MissingInternalPOI,
    WalletBalanceBucket.MissingExternalPOI,
];

/** Refuses chains Railgun has no config for, instead of silently using Sepolia. */
export function networkNameForChain(chainId: number): NetworkName {
    for (const [name, cfg] of Object.entries(NETWORK_CONFIG)) {
        if (cfg && cfg.chain?.id === chainId && cfg.proxyContract) return name as NetworkName;
    }
    throw new Error(
        `Railgun has no deployment for chain ${chainId}. Use a supported network such as ` +
            `Sepolia (chain 11155111).`,
    );
}

export interface RailgunBackendOptions {
    dir: string;
    chainId: number;
    rpcUrls: string[];
    poiNodes: string[];
    poiMode: PoiMode;
    broadcastMode: BroadcastMode;
    /** Optional trusted broadcaster fee signer(s) (WALLET_SIGNER_WAKU_FEE_SIGNER) for "waku". */
    wakuFeeSigners?: string[];
    /** WALLET_SIGNER_WAKU_DIRECT=1: allow Waku while Tor routes RPC (peers see your IP). */
    wakuDirect?: boolean;
    debug: boolean;
}

/**
 * snarkjs proves on a multi-threaded bn128 curve that ffjavascript caches on
 * globalThis.curve_bn128 (one worker thread per CPU) and never terminates.
 * Those workers are not unref'd, so after the first proof the process can
 * never exit by itself (#20). Terminating the cached curve is safe once no
 * proof is in flight; the next proof simply builds a fresh one.
 */
export async function releaseProverThreads(): Promise<void> {
    const holder = globalThis as { curve_bn128?: { terminate?: () => Promise<void> } | null };
    const curve = holder.curve_bn128;
    if (curve && typeof curve.terminate === "function") await curve.terminate().catch(() => undefined);
}

const FEE_HISTORY_BLOCKS = 10;
const FEE_HISTORY_PERCENTILE = 50;

export interface FeeHistory {
    baseFeePerGas?: string[];
    reward?: string[][];
}
export interface MarketFees {
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    gasPrice: bigint;
}

/**
 * Gas prices that get a transaction mined and that a broadcaster accepts as its
 * minGasPrice. Some RPCs (Alchemy on a quiet Sepolia) answer eth_gasPrice and
 * eth_maxPriorityFeePerGas with base fee + 2 wei, while blocks actually pay a
 * ~1 gwei tip; a broadcaster rejects that price ("Received response error from
 * broadcaster."). The tip is the median reward of recent blocks, never below
 * the node's own suggestion; the type 1 gasPrice leaves room for the base fee
 * to rise 25% before the broadcaster sends.
 */
export function marketFeesFrom(
    history: FeeHistory | undefined,
    feeData: { gasPrice: bigint | null; maxFeePerGas: bigint | null; maxPriorityFeePerGas: bigint | null },
): MarketFees {
    const nodeTip = feeData.maxPriorityFeePerGas ?? 0n;
    const bases = (history?.baseFeePerGas ?? []).map((v) => BigInt(v));
    const rewards = (history?.reward ?? [])
        .map((r) => (r[0] === undefined ? 0n : BigInt(r[0])))
        .filter((v) => v > 0n)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (!bases.length) {
        const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n;
        return { maxFeePerGas, maxPriorityFeePerGas: nodeTip, gasPrice: feeData.gasPrice ?? maxFeePerGas };
    }
    // The last entry is the next block's base fee.
    const nextBase = bases[bases.length - 1]!;
    const historyTip = rewards.length ? rewards[Math.floor(rewards.length / 2)]! : 0n;
    const tip = historyTip > nodeTip ? historyTip : nodeTip;
    const maxFeePerGas = nextBase * 2n + tip;
    let gasPrice = (nextBase * 5n) / 4n + tip;
    if (feeData.gasPrice && feeData.gasPrice > gasPrice) gasPrice = feeData.gasPrice;
    return { maxFeePerGas, maxPriorityFeePerGas: tip, gasPrice };
}

/** Gas details for a Railgun transaction: broadcaster sends are type 1 (gasPrice), self-signed use the network default. */
export function buildGasDetails(
    network: NetworkName,
    viaBroadcaster: boolean,
    gasEstimate: bigint,
    maxFeePerGas: bigint,
    maxPriorityFeePerGas: bigint,
    gasPrice: bigint,
): TransactionGasDetails {
    const type = getEVMGasTypeForTransaction(network, !viaBroadcaster);
    // Type 4 (EIP-7702, shared-models 8) carries EIP-1559 fees like type 2.
    if (type === EVMGasType.Type2 || type === EVMGasType.Type4) {
        return { evmGasType: type, gasEstimate, maxFeePerGas, maxPriorityFeePerGas };
    }
    return { evmGasType: type, gasEstimate, gasPrice };
}

/**
 * The gas fields an estimate stores in the draft. proveAndPopulate rebuilds the
 * gas details from `maxFeePerGas` alone (it is also the type 1 gasPrice), so it
 * must be the price the fee was estimated at. A type 1 broadcaster fee priced at
 * eth_gasPrice and then re-priced at maxFeePerGas (about 2x base fee) lands far
 * above the approved fee cap and fails as built_tx_mismatch:fee_above_cap.
 */
export function draftGasFields(
    details: TransactionGasDetails,
    maxPriorityFeePerGas: bigint,
): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
    return { maxFeePerGas: calculateGasPrice(details), maxPriorityFeePerGas };
}

export class RailgunBackend implements WalletBackend {
    readonly broadcastMode: "broadcaster" | "public_wallet";
    private readonly network: NetworkName;
    private readonly opts: RailgunBackendOptions;
    private readonly contracts: RailgunContracts;
    private broadcaster: WakuBroadcaster | undefined;
    private started = false;

    constructor(opts: RailgunBackendOptions) {
        assertTestnetChain(opts.chainId, "Railgun engine");
        this.opts = opts;
        this.network = networkNameForChain(opts.chainId);
        const cfg = NETWORK_CONFIG[this.network];
        this.contracts = {
            chainId: opts.chainId,
            proxy: cfg.proxyContract,
            relayAdapt: cfg.relayAdaptContract,
            wrappedBase: cfg.baseToken.wrappedAddress,
        };
        this.broadcastMode = opts.broadcastMode === "waku" ? "broadcaster" : "public_wallet";
    }

    private provider() {
        return new JsonRpcProvider(this.opts.rpcUrls[0], this.opts.chainId, { staticNetwork: true });
    }

    /** Gas prices from what recent blocks actually paid; see marketFeesFrom. */
    private async marketFees(): Promise<MarketFees> {
        const provider = this.provider();
        const feeData = await provider.getFeeData();
        let history: FeeHistory | undefined;
        try {
            history = (await provider.send("eth_feeHistory", [
                FEE_HISTORY_BLOCKS,
                "latest",
                [FEE_HISTORY_PERCENTILE],
            ])) as FeeHistory;
        } catch {
            history = undefined; // node without eth_feeHistory: fall back to its own suggestion
        }
        return marketFeesFrom(history, feeData);
    }

    /** Every distinct RPC this backend trusts: the SDK's fallback list. */
    private trustedRpcUrls(): string[] {
        return [...new Set(this.opts.rpcUrls.filter((url) => url))];
    }

    /**
     * Fail closed before the engine starts: every RPC must actually report the
     * configured chain. Every provider below is pinned with staticNetwork, and
     * the SDK gets the whole rpcUrls list as fallbacks, so nothing else would
     * ever notice a mismatched RPC (a wrong URL, a proxy fronting a different
     * chain): the signer would sign and send under the configured chain ID while
     * talking to another network, or trust a simulation run elsewhere (#30).
     * Errors name the endpoint by host only (#29).
     */
    private async assertRpcChainMatchesConfig(): Promise<void> {
        for (const url of this.trustedRpcUrls()) await this.assertRpcChain(url);
    }

    private readonly verifiedRpcs = new Set<string>();

    private async assertRpcChain(url: string): Promise<void> {
        if (this.verifiedRpcs.has(url)) return;
        await assertRpcChainId(url, this.opts.chainId, "the signer");
        this.verifiedRpcs.add(url);
    }

    async start() {
        await this.assertRpcChainMatchesConfig();
        this.useClassicRelayAdapt();
        await this.requireRailgunContracts();
        const dbDir = join(this.opts.dir, "railgun-db");
        mkdirSync(dbDir, { recursive: true, mode: 0o700 });
        const db = new LevelDOWN(dbDir);
        const artifactStore = makeArtifactStore(join(this.opts.dir, "artifacts"));
        const poiNodeURLs = this.opts.poiMode === "off" ? [] : this.opts.poiNodes;
        await this.refuseFakePOI(poiNodeURLs);
        if (this.opts.poiMode === "real") console.warn(`[signer] POI: real mode, nodes ${poiNodeURLs.join(", ")}`);
        // WALLET_SIGNER_RAILGUN_DEBUG=1 prints SDK logs and merkletree scan progress (first sync is slow).
        const debug = this.opts.debug;
        if (debug)
            setLoggers(
                (m: string) => console.log("[railgun]", m),
                (e: Error | string) => console.error("[railgun]", e),
            );
        // Pass undefined, not []: the SDK treats [] as "defined" and then requests the URL `undefined`
        // (-> 127.0.0.1:80) once per Railgun txid (~74k on Sepolia), pinning a CPU core.
        await startRailgunEngine(
            "piwallet",
            db,
            debug,
            artifactStore,
            false,
            false,
            poiNodeURLs.length ? poiNodeURLs : undefined,
        );
        this.started = true;
        if (debug) {
            // these need a running engine
            setOnUTXOMerkletreeScanCallback((s) =>
                console.log(`[railgun] UTXO scan ${s.scanStatus} ${Math.round((s.progress ?? 0) * 100)}%`),
            );
            setOnTXIDMerkletreeScanCallback((s) =>
                console.log(`[railgun] TXID scan ${s.scanStatus} ${Math.round((s.progress ?? 0) * 100)}%`),
            );
        }
        getProver().setSnarkJSGroth16((await import("snarkjs")).groth16);

        await loadProvider(
            {
                chainId: this.opts.chainId,
                // SDK requires total weight >= 2; a single endpoint gets weight 2.
                providers: this.opts.rpcUrls.map((url, i) => ({
                    provider: url,
                    priority: i + 1,
                    weight: this.opts.rpcUrls.length === 1 ? 2 : 1,
                })),
            },
            this.network,
            10_000,
        );

        if (poiNodeURLs.length === 0) {
            console.warn(
                "[signer] POI nodes are empty: no Private POI. Wallet and balances work; private sends on POI networks will not.",
            );
        }
        if (this.opts.broadcastMode === "waku") {
            // WALLET_SIGNER_BROADCAST=waku (the `make demo` default). No fallback to self-signing.
            this.broadcaster = new WakuBroadcaster(this.opts.chainId, {
                debug,
                trustedFeeSigners: this.opts.wakuFeeSigners ?? [],
                wakuDirect: this.opts.wakuDirect ?? false,
            });
            await this.broadcaster.start();
        }
    }

    /**
     * Release everything start() and the proofs created, so a process that only
     * used this backend can exit on its own (#20):
     * - the SDK's fallback and polling providers for this network. Engine
     *   unload does not destroy them (its unloadNetwork even returns early for
     *   a loaded chain), and the polling provider's timer keeps the loop alive;
     * - the engine itself (merkletrees, wallets, LevelDB);
     * - the prover's worker threads (releaseProverThreads).
     */
    async stop() {
        await this.broadcaster?.stop().catch(() => undefined);
        if (this.started) {
            this.started = false;
            await unloadProvider(this.network).catch(() => undefined);
            await stopRailgunEngine().catch(() => undefined);
        }
        await releaseProverThreads();
    }

    async createWallet(encKeyHex: string) {
        const mnemonic = Mnemonic.fromEntropy(crypto.getRandomValues(new Uint8Array(16))).phrase; // 12 words, on device
        // A brand-new wallet has no history, so the SDK can skip scanning blocks before now.
        const block = await this.provider().getBlockNumber();
        return { ...(await this.importWallet(encKeyHex, mnemonic, block)), mnemonic };
    }

    async importWallet(encKeyHex: string, mnemonic: string, creationBlock?: number): Promise<WalletInfo> {
        // Imported wallets may have old notes, so they get no creation block (full scan)
        // unless the caller knows the phrase was generated after that block.
        const creationBlockNumbers = creationBlock === undefined ? undefined : { [this.network]: creationBlock };
        const info = await createRailgunWallet(encKeyHex, mnemonic, creationBlockNumbers);
        const pub = HDNodeWallet.fromPhrase(mnemonic, undefined, "m/44'/60'/0'/0/0");
        // We keep only the address. The public key is re-derived at signing time from the
        // SDK-encrypted mnemonic and dropped right after.
        return { walletId: info.id, railgunAddress: info.railgunAddress, publicAddress: pub.address };
    }

    async loadWallet(encKeyHex: string, walletId: string): Promise<WalletInfo> {
        const info = await loadWalletByID(encKeyHex, walletId, false);
        const pub = await this.publicWallet(encKeyHex, walletId);
        await refreshBalances({ type: ChainType.EVM, id: this.opts.chainId }, [walletId]);
        return { walletId, railgunAddress: info.railgunAddress, publicAddress: pub.address };
    }

    async resolveEns(name: string): Promise<string | null> {
        return this.provider().resolveName(name);
    }

    async exportMnemonic(walletId: string, encKeyHex: string): Promise<string> {
        // getWalletMnemonic(encryptionKey, railgunWalletID): checked against wallet 10.4.0 typings.
        return getWalletMnemonic(encKeyHex, walletId);
    }

    async balances(walletId: string, encKeyHex: string): Promise<Balance[]> {
        const chain = { type: ChainType.EVM, id: this.opts.chainId };
        if (this.opts.poiMode !== "off" && this.opts.poiNodes.length) {
            await refreshReceivePOIsForWallet(TXID, this.network, walletId).catch((error: Error) => {
                console.warn(`[signer] POI refresh failed: ${error.message}`);
            });
        }
        await refreshBalances(chain, [walletId]);
        const wallet = walletForID(walletId);
        const pub = await this.publicWallet(encKeyHex, walletId);
        const provider = this.provider();
        const out: Balance[] = [];
        const shieldedFor = async (tokenAddress: string) => {
            const spendable =
                (await wallet.getBalanceERC20(TXID, chain, tokenAddress, [WalletBalanceBucket.Spendable])) ?? 0n;
            const clearing = (await wallet.getBalanceERC20(TXID, chain, tokenAddress, PENDING_BUCKETS)) ?? 0n;
            return { spendable, clearing };
        };
        for (const token of listTokens(this.opts.chainId)) {
            // Native ETH: public = ETH balance; shielded = the wrapped base token pool.
            const publicBalance = token.native
                ? await provider.getBalance(pub.address)
                : ((await new Contract(token.address, ERC20_ABI, provider).balanceOf(pub.address)) as bigint);
            const { spendable, clearing } = await shieldedFor(token.address);
            out.push({
                symbol: token.symbol,
                address: token.native ? "native" : token.address,
                decimals: token.decimals,
                public: formatAmount(publicBalance, token.decimals),
                shielded: formatAmount(spendable + clearing, token.decimals),
                spendable: formatAmount(spendable, token.decimals),
                clearing: formatAmount(clearing, token.decimals),
            });
        }
        return out;
    }

    async estimate(d: ResolvedDraft, w: WalletInfo, encKeyHex: string): Promise<Estimate> {
        const recipients = this.recipients(d);
        const nftRecipients: RailgunNFTAmountRecipient[] = [];
        const fees = await this.marketFees();
        const { maxFeePerGas, maxPriorityFeePerGas } = fees;

        if (d.action === "shield") {
            // Shielding always comes from your public 0x, so it is self-signed in every mode.
            return this.estimateShield(d, w, encKeyHex, { maxFeePerGas, maxPriorityFeePerGas });
        }
        if (d.action === "private_swap") {
            return this.estimateSwap(d, w, encKeyHex, fees);
        }

        const viaBroadcaster = this.broadcastMode === "broadcaster";
        const gasDetails = this.gasDetails(viaBroadcaster, 0n, maxFeePerGas, maxPriorityFeePerGas, fees.gasPrice);
        let quote: BroadcasterQuote | undefined;
        if (viaBroadcaster) quote = await this.broadcaster!.quote(d.tokenAddress, Boolean(d.native));
        const feeTokenDetails = quote
            ? { tokenAddress: quote.tokenAddress, feePerUnitGas: quote.feePerUnitGas }
            : undefined;
        const sendWithPublicWallet = !viaBroadcaster;

        let gasEstimate: bigint;
        if (d.action === "unshield" && d.native) {
            const est = await gasEstimateForUnprovenUnshieldBaseToken(
                TXID,
                this.network,
                d.recipientAddress,
                w.walletId,
                encKeyHex,
                { tokenAddress: d.tokenAddress, amount: BigInt(d.amountBase) },
                gasDetails,
                feeTokenDetails,
                sendWithPublicWallet,
            );
            gasEstimate = est.gasEstimate;
        } else if (d.action === "unshield") {
            const est = await gasEstimateForUnprovenUnshield(
                TXID,
                this.network,
                w.walletId,
                encKeyHex,
                recipients,
                nftRecipients,
                gasDetails,
                feeTokenDetails,
                sendWithPublicWallet,
            );
            gasEstimate = est.gasEstimate;
        } else {
            const est = await gasEstimateForUnprovenTransfer(
                TXID,
                this.network,
                w.walletId,
                encKeyHex,
                undefined,
                recipients,
                nftRecipients,
                gasDetails,
                feeTokenDetails,
                sendWithPublicWallet,
            );
            gasEstimate = est.gasEstimate;
        }
        let feeBase = 0n;
        if (feeTokenDetails) {
            feeBase = calculateBroadcasterFeeERC20Amount(feeTokenDetails, { ...gasDetails, gasEstimate }).amount;
        }
        return {
            gas: gasEstimate,
            feeBase,
            // With a broadcaster you pay no native gas; the fee is in the sent token.
            gasWei: viaBroadcaster ? 0n : gasEstimate * maxFeePerGas,
            ...draftGasFields(gasDetails, maxPriorityFeePerGas),
        };
    }

    async proveAndPopulate(
        d: ResolvedDraft,
        w: WalletInfo,
        encKeyHex: string,
        onProgress?: ProgressCallback,
    ): Promise<PopulatedTx> {
        const recipients = this.recipients(d);
        const nftRecipients: RailgunNFTAmountRecipient[] = [];
        const gasLimit = BigInt(d.gasLimit || "0");
        const maxFeePerGas = BigInt(d.maxFeePerGas || "0");
        const maxPriorityFeePerGas = BigInt(d.maxPriorityFeePerGas || "0");
        const progress = (value: number) => onProgress?.(Math.max(0, Math.min(1, value > 1 ? value / 100 : value)));
        const bound = {
            action: d.action,
            tokenAddress: d.tokenAddress,
            amountBase: BigInt(d.amountBase),
            recipientAddress: d.recipientAddress,
            native: Boolean(d.native),
        };

        if (d.action === "shield") {
            const gasDetails = this.gasDetails(false, gasLimit, maxFeePerGas, maxPriorityFeePerGas, maxFeePerGas);
            const shieldPrivateKey = await this.shieldPrivateKey(encKeyHex, w.walletId);
            const populated = d.native
                ? await populateShieldBaseToken(
                      TXID,
                      this.network,
                      d.recipientAddress,
                      shieldPrivateKey,
                      { tokenAddress: d.tokenAddress, amount: BigInt(d.amountBase) },
                      gasDetails,
                  )
                : await populateShield(TXID, this.network, shieldPrivateKey, recipients, nftRecipients, gasDetails);
            // Simulation needs the real sender: shield pulls tokens / ETH from it.
            const raw = { ...populated.transaction, from: w.publicAddress };
            return {
                raw,
                pre: d.native ? undefined : await this.allowancePre(d, w, encKeyHex),
                effect: decodeRailgunEffect(populated.transaction, this.contracts, bound, 0n),
            };
        }

        if (d.action === "private_swap") {
            return this.proveSwap(d, w, encKeyHex, bound, gasLimit, maxFeePerGas, maxPriorityFeePerGas, progress);
        }

        const viaBroadcaster = this.broadcastMode === "broadcaster";
        const sendWithPublicWallet = !viaBroadcaster;
        const gasDetails = this.gasDetails(viaBroadcaster, gasLimit, maxFeePerGas, maxPriorityFeePerGas, maxFeePerGas);
        let quote: BroadcasterQuote | undefined;
        let feeRecipient: RailgunERC20AmountRecipient | undefined;
        let overallBatchMinGasPrice: bigint | undefined;
        if (viaBroadcaster) {
            // Re-quote right before proving; the signer rejects a fee above the approved cap.
            quote = await this.broadcaster!.quote(d.tokenAddress, Boolean(d.native));
            const fee = calculateBroadcasterFeeERC20Amount(
                { tokenAddress: quote.tokenAddress, feePerUnitGas: quote.feePerUnitGas },
                gasDetails,
            );
            feeRecipient = { ...fee, recipientAddress: quote.railgunAddress };
            overallBatchMinGasPrice = calculateGasPrice(gasDetails);
        }

        let populated: RailgunPopulateTransactionResponse;
        if (d.action === "unshield" && d.native) {
            const amount = { tokenAddress: d.tokenAddress, amount: BigInt(d.amountBase) };
            await generateUnshieldBaseTokenProof(
                TXID,
                this.network,
                d.recipientAddress,
                w.walletId,
                encKeyHex,
                amount,
                feeRecipient,
                sendWithPublicWallet,
                overallBatchMinGasPrice,
                progress,
            );
            populated = await populateProvedUnshieldBaseToken(
                TXID,
                this.network,
                d.recipientAddress,
                w.walletId,
                amount,
                feeRecipient,
                sendWithPublicWallet,
                overallBatchMinGasPrice,
                gasDetails,
            );
        } else if (d.action === "unshield") {
            await generateUnshieldProof(
                TXID,
                this.network,
                w.walletId,
                encKeyHex,
                recipients,
                nftRecipients,
                feeRecipient,
                sendWithPublicWallet,
                overallBatchMinGasPrice,
                progress,
            );
            populated = await populateProvedUnshield(
                TXID,
                this.network,
                w.walletId,
                recipients,
                nftRecipients,
                feeRecipient,
                sendWithPublicWallet,
                overallBatchMinGasPrice,
                gasDetails,
            );
        } else {
            await generateTransferProof(
                TXID,
                this.network,
                w.walletId,
                encKeyHex,
                false,
                undefined,
                recipients,
                nftRecipients,
                feeRecipient,
                sendWithPublicWallet,
                overallBatchMinGasPrice,
                progress,
            );
            populated = await populateProvedTransfer(
                TXID,
                this.network,
                w.walletId,
                false,
                undefined,
                recipients,
                nftRecipients,
                feeRecipient,
                sendWithPublicWallet,
                overallBatchMinGasPrice,
                gasDetails,
            );
        }
        progress(1);

        // A private 0zk transfer targets the Railgun proxy, so validate it as
        // the broadcaster will: with the quote's relay-adapt flag (false here).
        if (viaBroadcaster && quote) await this.assertPoiValid(w, populated, quote.useRelayAdapt);
        const effect = decodeRailgunEffect(populated.transaction, this.contracts, bound, feeRecipient?.amount ?? 0n);
        if (viaBroadcaster) effect.gasWei = 0n; // the broadcaster pays gas
        const broadcaster: BroadcasterPayload | undefined =
            viaBroadcaster && quote && overallBatchMinGasPrice !== undefined
                ? {
                      to: populated.transaction.to as string,
                      data: populated.transaction.data as string,
                      nullifiers: populated.nullifiers ?? [],
                      preTransactionPOIsPerTxidLeafPerList: populated.preTransactionPOIsPerTxidLeafPerList,
                      overallBatchMinGasPrice,
                      quote,
                  }
                : undefined;
        const raw = viaBroadcaster ? populated.transaction : { ...populated.transaction, from: w.publicAddress };
        return { raw, effect, broadcaster };
    }

    /**
     * Run the broadcaster's own Proof of Innocence check on our transaction before
     * handing it over: the pre-transaction POIs must cover every active list, their
     * POI merkleroots must be known to our POI node, and the snark must verify.
     * A failure here is ours (no broadcaster would accept it), so say exactly why.
     */
    private async assertPoiValid(w: WalletInfo, populated: RailgunPopulateTransactionResponse, useRelayAdapt: boolean) {
        const pois = populated.preTransactionPOIsPerTxidLeafPerList ?? {};
        let result: { isValid: boolean; error?: string };
        try {
            result = await POIValidator.isValidSpendableTransaction(
                w.walletId,
                TXID,
                { type: ChainType.EVM, id: this.opts.chainId },
                populated.transaction,
                useRelayAdapt,
                pois,
            );
        } catch (error) {
            result = { isValid: false, error: (error as Error).message };
        }
        if (result.isValid) return;
        const lists = Object.keys(pois);
        throw new PoiInvalidError(
            `Proof of Innocence for this transaction does not validate locally: ${result.error ?? "unknown reason"}. ` +
                `Proofs were made for ${lists.length ? lists.map((k) => k.slice(0, 8)).join(", ") : "no POI list"} using ${this.opts.poiNodes.join(", ") || "no POI node"}. ` +
                "Nothing was sent. Run privacy_status to see whether funds are still waiting on POI, then retry.",
        );
    }

    async simulate(tx: PopulatedTx) {
        const url = this.opts.rpcUrls[0];
        const provider = new JsonRpcProvider(url, this.opts.chainId, { staticNetwork: true });
        const host = describeHost(url);
        const raw = tx.raw as ContractTransaction & { from?: string };
        try {
            // A result from another chain proves nothing (#30); start() checks this
            // too, but simulate() must not depend on having been called after it.
            await this.assertRpcChain(url);
            if (tx.pre?.length) {
                // The main tx depends on the prerequisite approvals, which a stateless
                // eth_call cannot see; the signer simulates the approval itself.
                return { ok: true, reason: "not simulated: needs the prior exact approval" };
            }
            await provider.call(raw);
            recordWalletEgress({ ts: nowIso(), dest: host, purpose: "shielded:simulate", status: "ok" });
            return { ok: true };
        } catch (e) {
            const err = e as { shortMessage?: string; message?: string };
            const reason = err.shortMessage ?? err.message ?? "revert";
            recordWalletEgress({
                ts: nowIso(),
                dest: host,
                purpose: "shielded:simulate",
                status: "error",
                detail: reason.replace(/\s+/g, " ").slice(0, 120),
            });
            return { ok: false, reason };
        }
    }

    async broadcast(tx: PopulatedTx, w: WalletInfo, encKeyHex: string) {
        if (tx.broadcaster) {
            // BROADCASTER path (WALLET_SIGNER_BROADCAST=waku): your 0x is not involved.
            const txHash = await this.broadcaster!.send(TXID, tx.broadcaster as BroadcasterPayload);
            return { txHash, via: "broadcaster" as const };
        }
        // Default path: self-sign with the public wallet (reveals your 0x address; the signer asks first).
        const provider = this.provider();
        const pub = (await this.publicWallet(encKeyHex, w.walletId)).connect(provider); // key lives only for this call
        const host = describeHost(this.opts.rpcUrls[0]);
        for (const pre of tx.pre ?? []) {
            const approval = await pub.sendTransaction(pre.raw as ContractTransaction);
            recordWalletEgress({ ts: nowIso(), dest: host, purpose: "shielded:allowance", status: "ok" });
            const receipt = await approval.wait();
            if (!receipt || receipt.status !== 1) throw new Error(`prerequisite approval ${approval.hash} reverted`);
        }
        const sent = await pub.sendTransaction(tx.raw as ContractTransaction);
        recordWalletEgress({ ts: nowIso(), dest: host, purpose: "shielded:broadcast", status: "ok" });
        return { txHash: sent.hash, via: "public_wallet" as const };
    }

    async waitForReceipt(txHash: string, confirmations: number, timeoutMs: number): Promise<ReceiptResult> {
        try {
            const receipt = await this.provider().waitForTransaction(txHash, Math.max(1, confirmations), timeoutMs);
            if (!receipt) return { status: "timeout" };
            return receipt.status === 1
                ? { status: "confirmed", blockNumber: receipt.blockNumber }
                : { status: "reverted", blockNumber: receipt.blockNumber };
        } catch (error) {
            if ((error as { code?: string }).code === "TIMEOUT") return { status: "timeout" };
            throw error;
        }
    }

    async afterSend(walletId: string) {
        if (this.opts.poiMode === "off" || !this.opts.poiNodes.length) return;
        await refreshBalances({ type: ChainType.EVM, id: this.opts.chainId }, [walletId]);
        // Spent POIs make your change and the recipient's note spendable on POI networks.
        await generatePOIsForWallet(this.network, walletId);
    }

    async poiSummary(walletId: string): Promise<PoiSummary> {
        const chain = { type: ChainType.EVM, id: this.opts.chainId };
        const wallet = walletForID(walletId);
        const pendingByToken: Record<string, string> = {};
        for (const token of listShieldedPools(this.opts.chainId)) {
            const pending = (await wallet.getBalanceERC20(TXID, chain, token.address, PENDING_BUCKETS)) ?? 0n;
            if (pending > 0n) pendingByToken[token.symbol] = pending.toString();
        }
        let pendingSpentProofs = 0;
        if (this.opts.poiMode !== "off" && this.opts.poiNodes.length) {
            pendingSpentProofs = (
                await getChainTxidsStillPendingSpentPOIs(TXID, this.network, walletId).catch(() => [])
            ).length;
        }
        return {
            mode: this.opts.poiMode,
            nodes: this.opts.poiNodes,
            pendingByToken,
            pendingSpentProofs,
            note: this.opts.poiMode === "off" ? "POI is off: notes that need POI stay unspendable." : undefined,
        };
    }

    async rescan(walletId: string) {
        await rescanFullUTXOMerkletreesAndWallets({ type: ChainType.EVM, id: this.opts.chainId }, [walletId]);
    }

    // ---------- helpers ----------

    // ---------- private swaps (RelayAdapt cross-contract calls) ----------

    /** Railgun's unshield fee in basis points, read from the proxy (25 = 0.25%). */
    private async unshieldFeeBps(): Promise<bigint> {
        const proxy = new Contract(
            this.contracts.proxy,
            ["function unshieldFee() view returns (uint120)"],
            this.provider(),
        );
        return BigInt(await proxy.unshieldFee());
    }

    /** What RelayAdapt actually receives (and so swaps) after the unshield fee. */
    private async swapAmountIn(amountIn: bigint): Promise<bigint> {
        const fee = await this.unshieldFeeBps();
        return amountIn - (amountIn * fee) / 10_000n;
    }

    // Plain call objects, typed as the SDK's own (CommonJS) ethers ContractTransaction:
    // since wallet 11 the SDK's typings and our ESM ethers import resolve to
    // different declaration files, and the class-private Signature field makes
    // them nominally incompatible even though the objects are identical.
    private swapCalls(d: ResolvedDraft, swapIn: bigint, minOut: bigint, path: string[]): SdkContractCall[] {
        const router = d.swap!.router;
        const deadline = BigInt(Math.floor(Date.now() / 1000) + 30 * 60);
        return [
            { to: d.tokenAddress, data: SWAP_IFACE.encodeFunctionData("approve", [router, swapIn]), value: 0n },
            {
                to: router,
                data: SWAP_IFACE.encodeFunctionData("swapExactTokensForTokens", [
                    swapIn,
                    minOut,
                    path,
                    this.contracts.relayAdapt,
                    deadline,
                ]),
                value: 0n,
            },
        ];
    }

    private swapAmounts(d: ResolvedDraft, w: WalletInfo) {
        return {
            unshield: [{ tokenAddress: d.tokenAddress, amount: BigInt(d.amountBase) }],
            reshield: [{ tokenAddress: d.swap!.tokenOutAddress, recipientAddress: w.railgunAddress }],
        };
    }

    private async estimateSwap(
        d: ResolvedDraft,
        w: WalletInfo,
        encKeyHex: string,
        fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; gasPrice: bigint },
    ): Promise<Estimate> {
        if (!d.swap) throw new Error("private swap without swap terms");
        const router = new Contract(d.swap.router, SWAP_IFACE, this.provider());
        const swapIn = await this.swapAmountIn(BigInt(d.amountBase));
        // Direct pair first, then a route through the wrapped base token.
        let path = [d.tokenAddress, d.swap.tokenOutAddress];
        let amounts: bigint[];
        try {
            amounts = (await router.getAmountsOut(swapIn, path)) as bigint[];
        } catch {
            const wrapped = this.contracts.wrappedBase;
            if ([d.tokenAddress, d.swap.tokenOutAddress].some((t) => t.toLowerCase() === wrapped.toLowerCase()))
                throw new Error("no pool for this pair on the router");
            path = [d.tokenAddress, wrapped, d.swap.tokenOutAddress];
            amounts = (await router.getAmountsOut(swapIn, path)) as bigint[];
        }
        const expectedOut = amounts[amounts.length - 1]!;
        if (expectedOut <= 0n) throw new Error("router quotes zero output");
        const minOut = (expectedOut * BigInt(10_000 - d.swap.slippageBps)) / 10_000n;

        const viaBroadcaster = this.broadcastMode === "broadcaster";
        const gasDetails = this.gasDetails(
            viaBroadcaster,
            0n,
            fees.maxFeePerGas,
            fees.maxPriorityFeePerGas,
            fees.gasPrice,
        );
        let quote: BroadcasterQuote | undefined;
        if (viaBroadcaster) quote = await this.broadcaster!.quote(d.tokenAddress, true);
        const feeTokenDetails = quote
            ? { tokenAddress: quote.tokenAddress, feePerUnitGas: quote.feePerUnitGas }
            : undefined;
        const { unshield, reshield } = this.swapAmounts(d, w);
        const est = await gasEstimateForUnprovenCrossContractCalls(
            TXID,
            this.network,
            w.walletId,
            encKeyHex,
            unshield,
            [],
            reshield,
            [],
            this.swapCalls(d, swapIn, minOut, path),
            gasDetails,
            feeTokenDetails,
            !viaBroadcaster,
            undefined,
        );
        const feeBase = feeTokenDetails
            ? calculateBroadcasterFeeERC20Amount(feeTokenDetails, { ...gasDetails, gasEstimate: est.gasEstimate })
                  .amount
            : 0n;
        return {
            gas: est.gasEstimate,
            feeBase,
            gasWei: viaBroadcaster ? 0n : est.gasEstimate * fees.maxFeePerGas,
            ...draftGasFields(gasDetails, fees.maxPriorityFeePerGas),
            swap: { expectedOutBase: expectedOut, minOutBase: minOut, path },
        };
    }

    private async proveSwap(
        d: ResolvedDraft,
        w: WalletInfo,
        encKeyHex: string,
        bound: {
            action: ResolvedDraft["action"];
            tokenAddress: string;
            amountBase: bigint;
            recipientAddress: string;
            native: boolean;
        },
        gasLimit: bigint,
        maxFeePerGas: bigint,
        maxPriorityFeePerGas: bigint,
        progress: (value: number) => void,
    ): Promise<PopulatedTx> {
        if (!d.swap) throw new Error("private swap without swap terms");
        const viaBroadcaster = this.broadcastMode === "broadcaster";
        const gasDetails = this.gasDetails(viaBroadcaster, gasLimit, maxFeePerGas, maxPriorityFeePerGas, maxFeePerGas);
        let quote: BroadcasterQuote | undefined;
        let feeRecipient: RailgunERC20AmountRecipient | undefined;
        let overallBatchMinGasPrice: bigint | undefined;
        if (viaBroadcaster) {
            quote = await this.broadcaster!.quote(d.tokenAddress, true);
            const fee = calculateBroadcasterFeeERC20Amount(
                { tokenAddress: quote.tokenAddress, feePerUnitGas: quote.feePerUnitGas },
                gasDetails,
            );
            feeRecipient = { ...fee, recipientAddress: quote.railgunAddress };
            overallBatchMinGasPrice = calculateGasPrice(gasDetails);
        }
        const swapIn = await this.swapAmountIn(BigInt(d.amountBase));
        // The approved minimum output is what goes on-chain; the router enforces it.
        const calls = this.swapCalls(d, swapIn, BigInt(d.swap.minOutBase), d.swap.path);
        const { unshield, reshield } = this.swapAmounts(d, w);
        await generateCrossContractCallsProof(
            TXID,
            this.network,
            w.walletId,
            encKeyHex,
            unshield,
            [],
            reshield,
            [],
            calls,
            feeRecipient,
            !viaBroadcaster,
            overallBatchMinGasPrice,
            undefined,
            progress,
        );
        const populated = await populateProvedCrossContractCalls(
            TXID,
            this.network,
            w.walletId,
            unshield,
            [],
            reshield,
            [],
            calls,
            feeRecipient,
            !viaBroadcaster,
            overallBatchMinGasPrice,
            gasDetails,
        );
        progress(1);
        if (viaBroadcaster && quote) await this.assertPoiValid(w, populated, true);
        const effect = decodeRailgunEffect(populated.transaction, this.contracts, bound, feeRecipient?.amount ?? 0n);
        if (viaBroadcaster) effect.gasWei = 0n;
        const broadcaster: BroadcasterPayload | undefined =
            viaBroadcaster && quote && overallBatchMinGasPrice !== undefined
                ? {
                      to: populated.transaction.to as string,
                      data: populated.transaction.data as string,
                      nullifiers: populated.nullifiers ?? [],
                      preTransactionPOIsPerTxidLeafPerList: populated.preTransactionPOIsPerTxidLeafPerList,
                      overallBatchMinGasPrice,
                      quote,
                  }
                : undefined;
        const raw = viaBroadcaster ? populated.transaction : { ...populated.transaction, from: w.publicAddress };
        return { raw, effect, broadcaster };
    }

    private recipients(d: ResolvedDraft): RailgunERC20AmountRecipient[] {
        return [{ tokenAddress: d.tokenAddress, amount: BigInt(d.amountBase), recipientAddress: d.recipientAddress }];
    }

    private gasDetails(
        viaBroadcaster: boolean,
        gasEstimate: bigint,
        maxFeePerGas: bigint,
        maxPriorityFeePerGas: bigint,
        gasPrice: bigint,
    ): TransactionGasDetails {
        return buildGasDetails(this.network, viaBroadcaster, gasEstimate, maxFeePerGas, maxPriorityFeePerGas, gasPrice);
    }

    private async estimateShield(
        d: ResolvedDraft,
        w: WalletInfo,
        encKeyHex: string,
        fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint },
    ): Promise<Estimate> {
        const shieldPrivateKey = await this.shieldPrivateKey(encKeyHex, w.walletId);
        const amount = BigInt(d.amountBase);
        const provider = this.provider();
        let gasEstimate: bigint;
        if (d.native) {
            const balance = await provider.getBalance(w.publicAddress);
            if (balance < amount)
                throw new Error(`public ETH balance ${formatAmount(balance, 18)} is below ${formatAmount(amount, 18)}`);
            gasEstimate = (
                await gasEstimateForShieldBaseToken(
                    TXID,
                    this.network,
                    d.recipientAddress,
                    shieldPrivateKey,
                    { tokenAddress: d.tokenAddress, amount },
                    w.publicAddress,
                )
            ).gasEstimate;
        } else {
            const token = new Contract(d.tokenAddress, ERC20_ABI, provider);
            const balance = (await token.balanceOf(w.publicAddress)) as bigint;
            if (balance < amount) {
                throw new Error(
                    `public ${d.tokenSymbol} balance ${formatAmount(balance, d.decimals)} is below ${formatAmount(amount, d.decimals)}`,
                );
            }
            const allowance = (await token.allowance(w.publicAddress, this.contracts.proxy)) as bigint;
            if (allowance >= amount) {
                // Allowance is in place, so the estimate must succeed; errors are real.
                gasEstimate = (
                    await gasEstimateForShield(
                        TXID,
                        this.network,
                        shieldPrivateKey,
                        this.recipients(d),
                        [],
                        w.publicAddress,
                    )
                ).gasEstimate;
            } else {
                // eth_estimateGas reverts until the exact approval is mined, so use a
                // fixed cap (see simulate()). On live Sepolia an ERC-20 shield used
                // 947k gas, and the old 750k cap (900k after the SDK's 1.2x buffer)
                // reverted out of gas. Unused gas is refunded, so a generous cap
                // costs nothing beyond the up-front balance check.
                gasEstimate = 1_200_000n;
            }
        }
        return {
            gas: gasEstimate,
            feeBase: 0n,
            gasWei: gasEstimate * fees.maxFeePerGas,
            maxFeePerGas: fees.maxFeePerGas,
            maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
        };
    }

    private async requireRailgunContracts() {
        const code = await this.provider()
            .getCode(this.contracts.proxy)
            .catch((error: Error) => {
                throw new Error(`cannot reach chain RPC ${this.opts.rpcUrls[0]}: ${error.message}`);
            });
        if (!code || code === "0x") {
            throw new Error(
                `No Railgun contracts at ${this.contracts.proxy} on chain ${this.opts.chainId} (${this.network}). ` +
                    "Check WALLET_SIGNER_RPC_URLS points at the right network.",
            );
        }
    }

    /**
     * Wallet SDK 11 routes native-ETH unshields through RelayAdapt7702 on
     * networks flagged `supports7702`: a type-4 transaction to a per-wallet
     * ephemeral account carrying an EIP-7702 authorization. This wallet keeps
     * the classic RelayAdapt path it was built and tested on, for two reasons:
     * the signer's calldata check (effect.ts) only accepts the Railgun proxy or
     * RelayAdapt as the target, so a 7702 transaction would be refused as
     * `target_not_railgun`; and the 7702 path needs ethers >= 6.14, which reuses
     * nonces on instantly-mining chains (ethers is pinned to 6.13.1). The flag is
     * the SDK's own switch: networks without it already take the classic path.
     */
    private useClassicRelayAdapt() {
        const cfg = NETWORK_CONFIG[this.network] as { supports7702?: boolean; relayAdaptContract?: string };
        if (!cfg.relayAdaptContract) {
            throw new Error(
                `Railgun on ${this.network} has only RelayAdapt7702, which this wallet does not support yet.`,
            );
        }
        cfg.supports7702 = false;
    }

    /**
     * A POI node that answers `dev_poi_stub` approves every proof: it is a fake
     * test node and never acceptable for a real network, so refuse to start.
     */
    private async refuseFakePOI(poiNodeURLs: string[]) {
        for (const url of poiNodeURLs) {
            let fake = false;
            try {
                const r = await fetch(url, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "dev_poi_stub", params: [] }),
                    signal: AbortSignal.timeout(5000),
                });
                fake = ((await r.json()) as { result?: unknown }).result === true;
                recordWalletEgress({
                    ts: nowIso(),
                    dest: describeHost(url),
                    purpose: "poi:dev_poi_stub",
                    status: "ok",
                });
            } catch {
                recordWalletEgress({
                    ts: nowIso(),
                    dest: describeHost(url),
                    purpose: "poi:dev_poi_stub",
                    status: "error",
                });
            }
            if (fake)
                throw new Error(`Refusing to start: ${describeHost(url)} is a fake POI node that approves everything.`);
        }
    }

    private async shieldPrivateKey(encKeyHex: string, walletId: string): Promise<string> {
        const pub = await this.publicWallet(encKeyHex, walletId);
        const signature = await pub.signMessage(getShieldPrivateKeySignatureMessage());
        return keccak256(signature);
    }

    /** Exact-amount allowance, never unlimited. Returns nothing if it is already enough. */
    private async allowancePre(
        d: ResolvedDraft,
        w: WalletInfo,
        encKeyHex: string,
    ): Promise<PreTransaction[] | undefined> {
        const provider = this.provider();
        const pub = (await this.publicWallet(encKeyHex, w.walletId)).connect(provider);
        const token = new Contract(d.tokenAddress, ERC20_ABI, pub);
        const proxy = this.contracts.proxy;
        const allowance = (await token.allowance(pub.address, proxy)) as bigint;
        const amount = BigInt(d.amountBase);
        if (allowance >= amount) return undefined;
        const approve = await token.getFunction("approve").populateTransaction(proxy, amount);
        return [
            {
                raw: { ...approve, from: pub.address },
                description: `Approve exactly ${d.amountBase} ${d.tokenSymbol} base units to the Railgun proxy`,
            },
        ];
    }

    private async publicWallet(encKeyHex: string, walletId: string): Promise<HDNodeWallet> {
        const phrase = await getWalletMnemonic(encKeyHex, walletId);
        return HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/0");
    }
}

/**
 * Circuit variants the wallet uses most: `NxM` = spent notes x new notes.
 * 1x2/2x2: send with change; 1x3/2x3: plus a broadcaster fee note.
 */
export const COMMON_ARTIFACT_VARIANTS = ["1x2", "2x2", "1x3", "2x3"];

/**
 * Downloads proving artifacts ahead of the first proof (the SDK otherwise
 * fetches them just in time, which makes the first send slow). The SDK uses
 * axios on the default https agent, so the hosts are reached through Tor when
 * this process has Tor routing on (WALLET_TOR=1 or the signer started Tor);
 * otherwise they are reached directly and see your IP.
 */
export async function prefetchArtifacts(
    dir: string,
    variants: string[] = COMMON_ARTIFACT_VARIANTS,
    onVariant: (variant: string) => void = () => {},
): Promise<string[]> {
    const downloader = new ArtifactDownloader(makeArtifactStore(join(dir, "artifacts")), false);
    for (const variant of variants) {
        const sdkVariant = sdkArtifactVariant(variant);
        onVariant(variant);
        await downloader.downloadArtifacts(sdkVariant);
    }
    return variants;
}

/**
 * `1x2` (what users type) -> `01x02` (the SDK's name since wallet 11, which
 * keys its pinned artifact hashes by the zero-padded form).
 */
export function sdkArtifactVariant(variant: string): string {
    const match = /^(\d{1,2})x(\d{1,2})$/.exec(variant);
    if (!match) throw new Error(`bad artifact variant "${variant}" (expected NxM, e.g. 1x2)`);
    return `${match[1]!.padStart(2, "0")}x${match[2]!.padStart(2, "0")}`;
}

function makeArtifactStore(dir: string) {
    // See "Persistent store for circuit artifact downloads" in the getting-started guide.
    mkdirSync(dir, { recursive: true });
    const p = (path: string) => join(dir, path);
    // SDK calls store(dir, path, item): dir is the containing folder, path the full file path.
    return new ArtifactStore(
        async (path: string) => (fs.existsSync(p(path)) ? fs.readFileSync(p(path)) : null),
        async (subdir: string, path: string, item: string | Uint8Array) => {
            fs.mkdirSync(p(subdir), { recursive: true });
            fs.writeFileSync(p(path), item);
        },
        async (path: string) => fs.existsSync(p(path)),
    );
}
