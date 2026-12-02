import type { ResolvedDraft } from "../intent.ts";

/**
 * Everything that touches the Railgun SDK sits behind this interface, so the safety logic
 * (policy, approval binding, audit) can be tested without a chain. `railgun.ts` is the real one,
 * `mock.ts` is for tests and demos without a chain.
 */
/**
 * No Railgun broadcaster accepts the fee token. The signer marks the draft
 * failed and sends nothing: it never falls back to self-signing, which would
 * link the user's 0x to the private transaction.
 */
export class NoBroadcasterError extends Error {
    readonly code = "no_broadcaster";
    constructor(message: string) {
        super(message);
        this.name = "NoBroadcasterError";
    }
}

/**
 * A broadcaster answered the transaction with an explicit refusal, so it did
 * not send it. Another broadcaster may accept it (each runs its own POI node).
 */
export class BroadcasterRefusedError extends Error {
    readonly code = "broadcaster_refused";
    readonly broadcaster: string;
    readonly reason: string;
    // Plain fields, not parameter properties: Node's type stripping (the MCP server) rejects those.
    constructor(message: string, broadcaster: string, reason: string) {
        super(message);
        this.name = "BroadcasterRefusedError";
        this.broadcaster = broadcaster;
        this.reason = reason;
    }
}

/**
 * Our own Proof of Innocence for this transaction does not validate (checked
 * locally, the same way a broadcaster checks it). No broadcaster would accept
 * it, so nothing is sent.
 */
export class PoiInvalidError extends Error {
    readonly code = "poi_invalid";
    constructor(message: string) {
        super(message);
        this.name = "PoiInvalidError";
    }
}

export interface WalletInfo {
    walletId: string;
    railgunAddress: string; // 0zk...
    publicAddress: string; // 0x..., same mnemonic, path m/44'/60'/0'/0/0
}

export interface Estimate {
    gas: bigint;
    /** Broadcaster fee in the sent token; zero while self-signing. */
    feeBase: bigint;
    /** Native gas cost (gasLimit * maxFeePerGas). */
    gasWei: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    /** private_swap: on-chain quote taken by the backend. */
    swap?: { expectedOutBase: bigint; minOutBase: bigint; path: string[] };
}

export interface Balance {
    symbol: string;
    address: string;
    decimals: number;
    public: string;
    shielded: string;
    spendable: string;
    clearing: string;
}

export interface PreTransaction {
    raw: unknown;
    description: string;
}

/**
 * What the populated transaction does. The real backend DECODES this from the
 * calldata it is about to send (see effect.ts). Fields Railgun encrypts
 * on-chain cannot be decoded; `verified` says which ones were.
 */
export interface TxEffect {
    action: ResolvedDraft["action"];
    chainId: number;
    tokenAddress: string;
    amountBase: bigint;
    recipientAddress: string;
    feeBase: bigint;
    gasWei: bigint;
    contractsTouched: string[];
    /** Native ETH in (shield) or out (unshield). */
    native: boolean;
    /** `value` of the outer transaction in wei. */
    nativeValueWei: bigint;
    verified: { target: boolean; token: boolean; amount: boolean; recipient: boolean };
    /** private_swap: decoded from the RelayAdapt calls. */
    swap?: {
        router: string;
        path: string[];
        /** Amount the router call swaps (after the unshield fee). */
        amountIn: bigint;
        minOut: bigint;
        /** Who receives the swap output (must be RelayAdapt so it can reshield). */
        recipient: string;
        approveSpender?: string;
        approveAmount?: bigint;
        reshieldTokens: string[];
    };
}

/** Opaque, ready-to-send transaction plus what the backend says it does. */
export interface PopulatedTx {
    raw: unknown;
    /** Optional prerequisite transactions that run before `raw` (e.g. exact allowance). */
    pre?: PreTransaction[];
    effect: TxEffect;
    /** Broadcaster path only: data the broadcaster needs (nullifiers, POIs, fee id). */
    broadcaster?: unknown;
}

export type ReceiptResult =
    { status: "confirmed"; blockNumber: number } | { status: "reverted"; blockNumber: number } | { status: "timeout" };

export interface PoiSummary {
    mode: "real" | "off";
    nodes: string[];
    /** Base units per token still waiting on POI or shield clearing. */
    pendingByToken: Record<string, string>;
    /** Railgun txids whose spent POIs are still being generated (real mode only). */
    pendingSpentProofs: number;
    note?: string;
}

export type ProgressCallback = (fraction: number) => void;

export interface WalletBackend {
    /** Only a fully offline backend may omit the signing transport check. */
    readonly offline?: boolean;
    /** How a proved transaction leaves the process. `public_wallet` links the 0x address. */
    readonly broadcastMode: "broadcaster" | "public_wallet";
    start(): Promise<void>;
    /** Generates a new mnemonic ON THIS DEVICE. The mnemonic is returned once, to be shown in the signer window only. */
    createWallet(encKeyHex: string): Promise<WalletInfo & { mnemonic: string }>;
    /**
     * creationBlock: the wallet cannot have notes before this block, so scanning
     * may start there. Pass it only for a phrase generated after that block.
     */
    importWallet(encKeyHex: string, mnemonic: string, creationBlock?: number): Promise<WalletInfo>;
    loadWallet(encKeyHex: string, walletId: string): Promise<WalletInfo>;
    balances(walletId: string, encKeyHex: string): Promise<Balance[]>;
    exportMnemonic(walletId: string, encKeyHex: string): Promise<string>;
    resolveEns(name: string): Promise<string | null>;
    estimate(d: ResolvedDraft, w: WalletInfo, encKeyHex: string): Promise<Estimate>;
    /** Generates the ZK proof and populates the transaction. Runs only after the user approved. */
    proveAndPopulate(
        d: ResolvedDraft,
        w: WalletInfo,
        encKeyHex: string,
        onProgress?: ProgressCallback,
    ): Promise<PopulatedTx>;
    /** Local simulation (the configured sim RPC, else the chain RPC). Never a remote simulation service. */
    simulate(tx: PopulatedTx): Promise<{ ok: boolean; reason?: string }>;
    broadcast(
        tx: PopulatedTx,
        w: WalletInfo,
        encKeyHex: string,
    ): Promise<{ txHash: string; via: "broadcaster" | "public_wallet" }>;
    /** Waits for the main transaction's receipt. */
    waitForReceipt(txHash: string, confirmations: number, timeoutMs: number): Promise<ReceiptResult>;
    /** Called after a confirmed send (real POI mode generates spent POIs here). */
    afterSend(walletId: string, txHash: string): Promise<void>;
    poiSummary(walletId: string): Promise<PoiSummary>;
    /** Full UTXO merkletree rescan for this wallet. Slow. */
    rescan(walletId: string): Promise<void>;
    stop(): Promise<void>;
}
