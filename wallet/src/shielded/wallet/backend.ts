import type { ResolvedDraft } from "../intent.ts";

/**
 * Everything that touches the Railgun SDK sits behind this interface, so the safety logic
 * (policy, approval binding, audit) can be tested without a chain. `railgun.ts` is the real one,
 * `mock.ts` is for tests and demos without a chain.
 */
export interface WalletInfo {
  walletId: string;
  railgunAddress: string; // 0zk...
  publicAddress: string;  // 0x..., same mnemonic, path m/44'/60'/0'/0/0
}

export interface Estimate {
  gas: bigint;
  /** Broadcaster fee in the sent token; zero while self-signing. */
  feeBase: bigint;
  /** Native gas cost (gasLimit * maxFeePerGas). */
  gasWei: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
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

/** Opaque, ready-to-send transaction plus what the backend says it does. */
export interface PopulatedTx {
  raw: unknown;
  /** Optional prerequisite transactions that run before `raw` (e.g. exact allowance). */
  pre?: PreTransaction[];
  effect: {
    action: ResolvedDraft["action"];
    chainId: number;
    tokenAddress: string;
    amountBase: bigint;
    recipientAddress: string;
    feeBase: bigint;
    gasWei: bigint;
    contractsTouched: string[];
  };
}

export interface WalletBackend {
  /** How a proved transaction leaves the process. `public_wallet` links the 0x address. */
  readonly broadcastMode: "broadcaster" | "public_wallet";
  start(): Promise<void>;
  /** Generates a new mnemonic ON THIS DEVICE. The mnemonic is returned once, to be shown in the signer window only. */
  createWallet(encKeyHex: string): Promise<WalletInfo & { mnemonic: string }>;
  importWallet(encKeyHex: string, mnemonic: string): Promise<WalletInfo>;
  loadWallet(encKeyHex: string, walletId: string): Promise<WalletInfo>;
  balances(walletId: string, encKeyHex: string): Promise<Balance[]>;
  exportMnemonic(walletId: string, encKeyHex: string): Promise<string>;
  resolveEns(name: string): Promise<string | null>;
  estimate(d: ResolvedDraft, w: WalletInfo, encKeyHex: string): Promise<Estimate>;
  /** Generates the ZK proof and populates the transaction. Runs only after the user approved. */
  proveAndPopulate(d: ResolvedDraft, w: WalletInfo, encKeyHex: string): Promise<PopulatedTx>;
  /** Local simulation (Anvil fork through Helios + Tor). Never a remote simulation service. */
  simulate(tx: PopulatedTx): Promise<{ ok: boolean; reason?: string }>;
  broadcast(tx: PopulatedTx, w: WalletInfo, encKeyHex: string): Promise<{ txHash: string; via: "broadcaster" | "public_wallet" }>;
}
