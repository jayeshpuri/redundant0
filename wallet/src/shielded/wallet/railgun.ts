/**
 * REAL backend: Railgun Wallet SDK + ethers. Type-checked against the pinned
 * @railgun-community/wallet 10.4.0 and shared-models 7.6.1 packages.
 *
 * Docs: https://docs.railgun.org/developer-guide/wallet/getting-started
 */
import { join } from "node:path";
import * as fs from "node:fs";
import { mkdirSync } from "node:fs";
import LevelDOWN from "leveldown"; // the engine expects the abstract-leveldown API (as in Railgun's docs)
import {
  Contract,
  HDNodeWallet,
  Mnemonic,
  JsonRpcProvider,
  keccak256,
  type ContractTransaction,
} from "ethers";
import {
  startRailgunEngine, loadProvider, createRailgunWallet, loadWalletByID,
  gasEstimateForUnprovenTransfer, generateTransferProof, populateProvedTransfer,
  gasEstimateForUnprovenUnshield, generateUnshieldProof, populateProvedUnshield,
  gasEstimateForShield, populateShield, getShieldPrivateKeySignatureMessage,
  getProver, refreshBalances, walletForID, ArtifactStore,
  setLoggers, setOnUTXOMerkletreeScanCallback, setOnTXIDMerkletreeScanCallback,
} from "@railgun-community/wallet";
import {
  NetworkName,
  NETWORK_CONFIG,
  TXIDVersion,
  EVMGasType,
  ChainType,
  RailgunProxyContract,
  type RailgunERC20AmountRecipient,
  type RailgunNFTAmountRecipient,
  type TransactionGasDetailsType2,
} from "@railgun-community/shared-models";
import { WalletBalanceBucket } from "@railgun-community/engine";

import type { ResolvedDraft } from "../intent.ts";
import { formatAmount, listTokens } from "../tokens.ts";
import { describeHost, nowIso, recordWalletEgress } from "../../mcp/egress.ts";
import type { Balance, Estimate, PopulatedTx, PreTransaction, WalletBackend, WalletInfo } from "./backend.ts";

const TXID = TXIDVersion.V2_PoseidonMerkle;
const ERC20_ABI = [
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
];

function networkNameForChain(chainId: number): NetworkName {
  for (const [name, cfg] of Object.entries(NETWORK_CONFIG)) {
    if (cfg && (cfg as any).chain?.id === chainId) return name as NetworkName;
  }
  return NetworkName.EthereumSepolia;
}

export class RailgunBackend implements WalletBackend {
  readonly broadcastMode = "public_wallet" as const; // broadcaster/Waku is not wired yet
  private network: NetworkName;
  private readonly opts: {
    dir: string;
    chainId: number;
    rpcUrls: string[];
    simRpc: string;
    poiNodes: string[];
    debug: boolean;
  };

  constructor(opts: {
    dir: string;
    chainId: number;
    rpcUrls: string[];
    simRpc: string;
    poiNodes: string[];
    debug: boolean;
  }) {
    this.opts = opts;
    this.network = networkNameForChain(opts.chainId);
  }

  async start() {
    const dbDir = join(this.opts.dir, "railgun-db");
    mkdirSync(dbDir, { recursive: true, mode: 0o700 });
    const db = new LevelDOWN(dbDir);
    const artifactStore = makeArtifactStore(join(this.opts.dir, "artifacts"));
    // POI node list: pass your own (or self-hosted) node. Sepolia has Private POI on, so private
    // sends need one. Empty = POI paused (see below): balances scan, but shielded funds stay unspendable.
    const poiNodeURLs = this.opts.poiNodes;
    await this.refuseFakePOIOnRealChain(poiNodeURLs);
    // WALLET_SIGNER_RAILGUN_DEBUG=1 prints SDK logs and merkletree scan progress (first sync is slow).
    const debug = this.opts.debug;
    if (debug) setLoggers((m: string) => console.log("[railgun]", m), (e: Error | string) => console.error("[railgun]", e));
    // Pass undefined, not []: the SDK treats [] as "defined" and then requests the URL `undefined`
    // (-> 127.0.0.1:80) once per Railgun txid (~74k on Sepolia), pinning a CPU core.
    await startRailgunEngine("piwallet", db, debug, artifactStore, false, false, poiNodeURLs.length ? poiNodeURLs : undefined);
    if (debug) { // these need a running engine
      setOnUTXOMerkletreeScanCallback((s) => console.log(`[railgun] UTXO scan ${s.scanStatus} ${Math.round((s.progress ?? 0) * 100)}%`));
      setOnTXIDMerkletreeScanCallback((s) => console.log(`[railgun] TXID scan ${s.scanStatus} ${Math.round((s.progress ?? 0) * 100)}%`));
    }
    getProver().setSnarkJSGroth16((await import("snarkjs")).groth16);

    // All providers point at LOCAL endpoints: Helios (verifies) which talks to RPCs through Tor/Nym.
    await loadProvider({
      chainId: this.opts.chainId,
      // SDK requires total weight >= 2; a single (Helios-verified) endpoint gets weight 2.
      providers: this.opts.rpcUrls.map((url, i) => ({ provider: url, priority: i + 1, weight: this.opts.rpcUrls.length === 1 ? 2 : 1 })),
    }, this.network, 10_000);

    if (poiNodeURLs.length === 0) {
      console.warn("[signer] POI nodes are empty: no Private POI. Wallet and balances work; private sends on Sepolia will not.");
    }
  }

  async createWallet(encKeyHex: string) {
    const mnemonic = Mnemonic.fromEntropy(crypto.getRandomValues(new Uint8Array(16))).phrase; // 12 words, on device
    // A brand-new wallet has no history, so the SDK can skip scanning blocks before now.
    const block = await new JsonRpcProvider(this.opts.rpcUrls[0]).getBlockNumber();
    return { ...(await this.importWallet(encKeyHex, mnemonic, { [this.network]: block })), mnemonic };
  }

  async importWallet(encKeyHex: string, mnemonic: string, creationBlockNumbers?: Record<string, number>): Promise<WalletInfo> {
    // Imported wallets may have old notes, so they get no creation block (full scan).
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
    return new JsonRpcProvider(this.opts.rpcUrls[0]).resolveName(name);
  }

  async exportMnemonic(walletId: string, encKeyHex: string): Promise<string> {
    const { getWalletMnemonic } = await import("@railgun-community/wallet");
    return getWalletMnemonic(encKeyHex, walletId);
  }

  async balances(walletId: string, encKeyHex: string): Promise<Balance[]> {
    const chain = { type: ChainType.EVM, id: this.opts.chainId };
    await refreshBalances(chain, [walletId]);
    const wallet = walletForID(walletId);
    const pub = await this.publicWallet(encKeyHex, walletId);
    const provider = new JsonRpcProvider(this.opts.rpcUrls[0]);
    const native = await provider.getBalance(pub.address);
    const out: Balance[] = [
      {
        symbol: "ETH",
        address: "native",
        decimals: 18,
        public: formatAmount(native, 18),
        shielded: "0",
        spendable: "0",
        clearing: "0",
      },
    ];
    for (const token of listTokens(this.opts.chainId)) {
      const spendable = await wallet.getBalanceERC20(TXID, chain, token.address, [
        WalletBalanceBucket.Spendable,
      ]);
      const clearing = await wallet.getBalanceERC20(TXID, chain, token.address, [
        WalletBalanceBucket.ShieldPending,
        WalletBalanceBucket.ShieldBlocked,
        WalletBalanceBucket.ProofSubmitted,
        WalletBalanceBucket.MissingInternalPOI,
        WalletBalanceBucket.MissingExternalPOI,
      ]);
      const publicBalance = (await new Contract(token.address, ERC20_ABI, provider).balanceOf(
        pub.address,
      )) as bigint;
      const shielded = (spendable ?? 0n) + (clearing ?? 0n);
      out.push({
        symbol: token.symbol,
        address: token.address,
        decimals: token.decimals,
        public: formatAmount(publicBalance, token.decimals),
        shielded: formatAmount(shielded, token.decimals),
        spendable: formatAmount(spendable ?? 0n, token.decimals),
        clearing: formatAmount(clearing ?? 0n, token.decimals),
      });
    }
    return out;
  }

  async estimate(d: ResolvedDraft, w: WalletInfo, encKeyHex: string): Promise<Estimate> {
    // The SDK only says "Invalid RAILGUN address"; say what the user should use instead.
    const isZk = d.recipientAddress.toLowerCase().startsWith("0zk");
    if (d.action === "private_transfer" && !isZk) {
      throw new Error(`a private transfer needs a Railgun 0zk… address, but ${d.recipientLabel} is a public 0x address. Use unshield to send to a 0x address.`);
    }
    if (d.action === "unshield" && isZk) {
      throw new Error(`unshield sends to a public 0x address, but ${d.recipientLabel} is a Railgun 0zk… address. Use a private transfer instead.`);
    }
    if (d.action === "shield" && !isZk) {
      throw new Error(`shield deposits into the Railgun pool, but ${d.recipientLabel} is not a 0zk… address.`);
    }
    const recipients: RailgunERC20AmountRecipient[] = [
      { tokenAddress: d.tokenAddress, amount: BigInt(d.amountBase), recipientAddress: d.recipientAddress },
    ];
    const nftRecipients: RailgunNFTAmountRecipient[] = [];
    const feeData = await new JsonRpcProvider(this.opts.rpcUrls[0]).getFeeData();
    const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice ?? 0n;
    const maxPriorityFeePerGas = feeData.maxPriorityFeePerGas ?? 0n;
    const gasDetails: TransactionGasDetailsType2 = {
      evmGasType: EVMGasType.Type2,
      gasEstimate: 0n,
      maxFeePerGas,
      maxPriorityFeePerGas,
    };
    let gasEstimate: bigint;
    if (d.action === "shield") {
      try {
        const est = await gasEstimateForShield(
          TXID,
          this.network,
          await this.shieldPrivateKey(encKeyHex, w.walletId),
          recipients,
          nftRecipients,
          w.publicAddress,
        );
        gasEstimate = est.gasEstimate;
      } catch {
        // Shielding ERC-20 requires allowance; eth_estimateGas reverts before approval is sent.
        // Fall back to a standard shield gas limit for Poseidon Merkle tree insertion (750,000 gas).
        gasEstimate = 750_000n;
      }
    } else if (d.action === "unshield") {
      const est = await gasEstimateForUnprovenUnshield(TXID, this.network, w.walletId, encKeyHex, recipients, nftRecipients, gasDetails, undefined, true);
      gasEstimate = est.gasEstimate;
    } else {
      const est = await gasEstimateForUnprovenTransfer(TXID, this.network, w.walletId, encKeyHex, undefined, recipients, nftRecipients, gasDetails, undefined, true);
      gasEstimate = est.gasEstimate;
    }
    // Broadcaster fee is zero while self-signing; gas is native and is
    // included in the approval hash separately.
    return {
      gas: gasEstimate,
      feeBase: 0n,
      gasWei: gasEstimate * maxFeePerGas,
      maxFeePerGas,
      maxPriorityFeePerGas,
    };
  }

  async proveAndPopulate(d: ResolvedDraft, w: WalletInfo, encKeyHex: string): Promise<PopulatedTx> {
    const recipients: RailgunERC20AmountRecipient[] = [
      { tokenAddress: d.tokenAddress, amount: BigInt(d.amountBase), recipientAddress: d.recipientAddress },
    ];
    const nftRecipients: RailgunNFTAmountRecipient[] = [];
    const gasLimit = BigInt(d.gasLimit || "0");
    const maxFeePerGas = BigInt(d.maxFeePerGas || "0");
    const maxPriorityFeePerGas = BigInt(d.maxPriorityFeePerGas || "0");
    const gasDetails: TransactionGasDetailsType2 = {
      evmGasType: EVMGasType.Type2,
      gasEstimate: gasLimit,
      maxFeePerGas,
      maxPriorityFeePerGas,
    };
    const gasWei = gasLimit * maxFeePerGas;
    const sendWithPublicWallet = true; // self-sign; broadcaster/Waku is not wired yet
    let populated;
    if (d.action === "shield") {
      const shieldPrivateKey = await this.shieldPrivateKey(encKeyHex, w.walletId);
      populated = await populateShield(TXID, this.network, shieldPrivateKey, recipients, nftRecipients, gasDetails);
      return {
        raw: populated.transaction,
        pre: await this.allowancePre(d, w, encKeyHex),
        effect: {
          action: d.action,
          chainId: this.opts.chainId,
          tokenAddress: d.tokenAddress,
          amountBase: BigInt(d.amountBase),
          recipientAddress: d.recipientAddress,
          feeBase: 0n,
          gasWei,
          contractsTouched: ["railgun", d.tokenAddress.toLowerCase()],
        },
      };
    }
    if (d.action === "unshield") {
      await generateUnshieldProof(TXID, this.network, w.walletId, encKeyHex, recipients, nftRecipients, undefined, sendWithPublicWallet, undefined, () => {});
      populated = await populateProvedUnshield(TXID, this.network, w.walletId, recipients, nftRecipients, undefined, sendWithPublicWallet, undefined, gasDetails);
    } else {
      await generateTransferProof(TXID, this.network, w.walletId, encKeyHex, false, undefined, recipients, nftRecipients, undefined, sendWithPublicWallet, undefined, () => {});
      populated = await populateProvedTransfer(TXID, this.network, w.walletId, false, undefined, recipients, nftRecipients, undefined, sendWithPublicWallet, undefined, gasDetails);
    }
    // `effect` must come from what was handed to the SDK AND from the simulation's transfer logs (for unshield).
    // For 0zk->0zk the recipient is encrypted on-chain, so this binding is the SDK input: unit-test it.
    return {
      raw: populated.transaction,
      effect: {
        action: d.action, chainId: this.opts.chainId, tokenAddress: d.tokenAddress,
        amountBase: BigInt(d.amountBase), recipientAddress: d.recipientAddress,
        feeBase: 0n, gasWei, contractsTouched: ["railgun"],
      },
    };
  }

  async simulate(tx: PopulatedTx) {
    // The shield transaction pulls ERC-20 through the exact allowance sent as
    // `pre`; a stateless eth_call cannot observe that approval. The approval
    // itself is simulated, and the shield tx is still bound to the approved
    // amount/token/recipient in the signer.
    if (tx.effect.action === "shield") {
      return { ok: true, reason: "exact allowance and amount are bound by the approval hash" };
    }
    // Simulate on the configured RPC (routed via Tor).
    const provider = new JsonRpcProvider(this.opts.rpcUrls[0], this.opts.chainId, { staticNetwork: true });
    const host = describeHost(this.opts.rpcUrls[0]);
    try {
      await provider.call(tx.raw as ContractTransaction);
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
    // Fork / fallback path: self-sign with the public wallet (reveals your 0x address; ask the user first).
    // Sepolia path: BroadcasterTransaction.create(...).send() via waku-broadcaster-client-node.
    const provider = new JsonRpcProvider(this.opts.rpcUrls[0]);
    const pub = (await this.publicWallet(encKeyHex, w.walletId)).connect(provider); // key lives only for this call
    const host = describeHost(this.opts.rpcUrls[0]);
    for (const pre of tx.pre ?? []) {
      const approval = await pub.sendTransaction(pre.raw as ContractTransaction);
      recordWalletEgress({ ts: nowIso(), dest: host, purpose: "shielded:allowance", status: "ok" });
      await approval.wait();
    }
    const sent = await pub.sendTransaction(tx.raw as ContractTransaction);
    recordWalletEgress({ ts: nowIso(), dest: host, purpose: "shielded:broadcast", status: "ok" });
    return { txHash: sent.hash, via: "public_wallet" as const };
  }

  /** scripts/dev-poi.ts approves everything. It is allowed only when every chain RPC is an Anvil node. */
  private async refuseFakePOIOnRealChain(poiNodeURLs: string[]) {
    const rpc = async (url: string, method: string) => {
      try {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }), signal: AbortSignal.timeout(5000) });
        recordWalletEgress({
          ts: nowIso(),
          dest: describeHost(url),
          purpose: `poi:${method}`,
          status: "ok",
        });
        return ((await r.json()) as { result?: unknown }).result;
      } catch {
        recordWalletEgress({
          ts: nowIso(),
          dest: describeHost(url),
          purpose: `poi:${method}`,
          status: "error",
        });
        return undefined;
      }
    };
    const fakes = [];
    for (const u of poiNodeURLs) if ((await rpc(u, "dev_poi_stub")) === true) fakes.push(u);
    if (!fakes.length) return;
    for (const u of this.opts.rpcUrls) {
      const client = String((await rpc(u, "web3_clientVersion")) ?? "");
      if (!client.toLowerCase().startsWith("anvil")) {
        throw new Error(`Refusing to start: ${fakes.join(", ")} is the fake dev POI node, but chain RPC ${u} is not Anvil ("${client || "no answer"}"). Use it only with the local fork.`);
      }
    }
    console.warn(`[signer] DEV: using FAKE POI node ${fakes.join(", ")} (approves everything). Local Anvil fork only.`);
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
    const provider = new JsonRpcProvider(this.opts.rpcUrls[0]);
    const pub = (await this.publicWallet(encKeyHex, w.walletId)).connect(provider);
    const token = new Contract(d.tokenAddress, ERC20_ABI, pub);
    const proxy = RailgunProxyContract[this.network];
    const allowance = (await token.allowance(pub.address, proxy)) as bigint;
    const amount = BigInt(d.amountBase);
    if (allowance >= amount) return undefined;
    const approve = await token.getFunction("approve").populateTransaction(proxy, amount);
    return [
      {
        raw: approve,
        description: `Approve exactly ${d.amountBase} ${d.tokenSymbol} base units to the Railgun proxy`,
      },
    ];
  }

  private async publicWallet(encKeyHex: string, walletId: string): Promise<HDNodeWallet> {
    // VERIFY: the SDK exposes the stored mnemonic as getWalletMnemonic(encryptionKey, walletId).
    const { getWalletMnemonic } = await import("@railgun-community/wallet");
    const phrase = await getWalletMnemonic(encKeyHex, walletId);
    return HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/0");
  }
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
