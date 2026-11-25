/**
 * Devnet shielded backend for `make demo` (local Anvil only, no internet).
 *
 * Railgun is not deployed on the local chain, so this backend SIMULATES the
 * privacy pool while keeping every public-chain effect real:
 * - shield:   your public 0x really sends the tokens (or ETH) to a local
 *             "pool" account on Anvil; your shielded balance is credited.
 * - unshield: the pool account really pays the recipient on Anvil.
 * - private transfer: moves balance between 0zk addresses in the pool ledger.
 * - private swap: the pool account really swaps on the devnet AMM, and the
 *             output is credited to your shielded balance.
 * There are NO zero-knowledge proofs and no privacy: it exists so the whole
 * wallet (signer, policy, approval windows, receipts, MCP tools, CLI) can be
 * exercised end to end without money or network services. It refuses any
 * chain other than local Anvil (31337).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Contract, HDNodeWallet, Interface, JsonRpcProvider, Mnemonic, Wallet, getAddress, keccak256, toUtf8Bytes, type ContractTransaction } from "ethers";

import type { ResolvedDraft } from "../intent.ts";
import { formatAmount, listShieldedPools, listTokens, registerChainTokens, registerSwapRouter } from "../tokens.ts";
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

const ERC20 = new Interface([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function deposit() payable",
]);
const ROUTER = new Interface([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
  "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
]);
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GAS = 150_000n;

/** A format-valid, deterministic simulated 0zk address (not a real Railgun key). */
export function simulatedRailgunAddress(seed: string): string {
  let out = "0zk1";
  let block = createHash("sha256").update(`devnet-0zk:${seed}`).digest();
  while (out.length < 124) {
    for (const byte of block) {
      if (out.length >= 124) break;
      out += BECH32[byte & 31];
    }
    block = createHash("sha256").update(block).digest();
  }
  return out;
}

export interface DevnetContracts {
  usdc: string;
  weth: string;
  router?: string;
}

export interface DevnetBackendOptions {
  dir: string;
  chainId: number;
  rpcUrl: string;
  escrowKey: string;
  contracts: DevnetContracts;
}

interface StoredWallet {
  railgunAddress: string;
  publicAddress: string;
  iv: string;
  tag: string;
  data: string;
}

interface PoolLedger {
  /** railgunAddress -> token address (lowercase) -> base units */
  balances: Record<string, Record<string, string>>;
}

interface SimRecord {
  kind: "ledger";
  blockNumber: number;
}

/** Make the devnet tokens and router known to the signer (call before creating a Signer). */
export function registerDevnetAssets(chainId: number, contracts: DevnetContracts): void {
  registerChainTokens(chainId, [
    { symbol: "USDC", address: getAddress(contracts.usdc), decimals: 6 },
    { symbol: "WETH", address: getAddress(contracts.weth), decimals: 18 },
    { symbol: "ETH", address: getAddress(contracts.weth), decimals: 18, native: true, policySymbol: "WETH" },
  ]);
  if (contracts.router) registerSwapRouter(chainId, { name: "LocalSwap (devnet)", address: getAddress(contracts.router) });
}

export class DevnetShieldedBackend implements WalletBackend {
  readonly broadcastMode = "public_wallet" as const;
  private readonly opts: DevnetBackendOptions;
  private readonly provider: JsonRpcProvider;
  private readonly escrow: Wallet;
  private readonly simulated = new Map<string, SimRecord>();

  constructor(opts: DevnetBackendOptions) {
    if (opts.chainId !== 31337) {
      throw new Error(`the devnet shielded backend only runs on local Anvil (31337), not chain ${opts.chainId}`);
    }
    this.opts = opts;
    // cacheTimeout -1: back-to-back pool transactions must each read a fresh nonce.
    this.provider = new JsonRpcProvider(opts.rpcUrl, opts.chainId, { staticNetwork: true, cacheTimeout: -1 });
    this.escrow = new Wallet(opts.escrowKey, this.provider);
    registerDevnetAssets(opts.chainId, opts.contracts);
  }

  /** The local account that holds pooled funds (simulated Railgun contract). */
  get poolAddress(): string {
    return this.escrow.address;
  }

  async start() {
    const network = await this.provider.getNetwork();
    if (Number(network.chainId) !== 31337) throw new Error(`devnet RPC ${this.opts.rpcUrl} is chain ${network.chainId}, not 31337`);
    const client = String(await this.provider.send("web3_clientVersion", []).catch(() => ""));
    if (!client.toLowerCase().startsWith("anvil")) throw new Error(`devnet RPC ${this.opts.rpcUrl} is not Anvil ("${client}")`);
    mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 });
  }

  async stop() {
    this.provider.destroy();
  }

  // ---------- files ----------

  private file(name: string) {
    return join(this.opts.dir, name);
  }

  private readJson<T>(name: string, fallback: T): T {
    const path = this.file(name);
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, "utf8")) as T;
  }

  private writeJson(name: string, value: unknown) {
    mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 });
    const path = this.file(name);
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, path);
  }

  private ledger(): PoolLedger {
    return this.readJson<PoolLedger>("devnet-pool.json", { balances: {} });
  }

  private shielded(railgunAddress: string, token: string): bigint {
    return BigInt(this.ledger().balances[railgunAddress]?.[token.toLowerCase()] ?? "0");
  }

  private credit(railgunAddress: string, token: string, amount: bigint) {
    const ledger = this.ledger();
    const account = (ledger.balances[railgunAddress] ??= {});
    const key = token.toLowerCase();
    const next = BigInt(account[key] ?? "0") + amount;
    if (next < 0n) throw new Error("shielded balance would go negative");
    account[key] = next.toString();
    this.writeJson("devnet-pool.json", ledger);
  }

  // ---------- wallets ----------

  private wallets(): Record<string, StoredWallet> {
    return this.readJson<Record<string, StoredWallet>>("devnet-wallets.json", {});
  }

  private encrypt(encKeyHex: string, text: string) {
    const key = createHash("sha256").update(encKeyHex).digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return { iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: data.toString("hex") };
  }

  private mnemonic(encKeyHex: string, walletId: string): string {
    const stored = this.wallets()[walletId];
    if (!stored) throw new Error(`unknown devnet wallet ${walletId}`);
    const key = createHash("sha256").update(encKeyHex).digest();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(stored.iv, "hex"));
    decipher.setAuthTag(Buffer.from(stored.tag, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(stored.data, "hex")), decipher.final()]).toString("utf8");
  }

  private publicSigner(encKeyHex: string, walletId: string): HDNodeWallet {
    return HDNodeWallet.fromPhrase(this.mnemonic(encKeyHex, walletId), undefined, "m/44'/60'/0'/0/0").connect(this.provider);
  }

  async createWallet(encKeyHex: string) {
    const mnemonic = Mnemonic.fromEntropy(randomBytes(16)).phrase;
    return { ...(await this.importWallet(encKeyHex, mnemonic)), mnemonic };
  }

  async importWallet(encKeyHex: string, mnemonic: string): Promise<WalletInfo> {
    const phrase = Mnemonic.fromPhrase(mnemonic.trim()).phrase;
    const walletId = createHash("sha256").update(`devnet-wallet:${phrase}`).digest("hex").slice(0, 32);
    const publicAddress = HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/0").address;
    const railgunAddress = simulatedRailgunAddress(phrase);
    const all = this.wallets();
    all[walletId] = { railgunAddress, publicAddress, ...this.encrypt(encKeyHex, phrase) };
    this.writeJson("devnet-wallets.json", all);
    return { walletId, railgunAddress, publicAddress };
  }

  async loadWallet(encKeyHex: string, walletId: string): Promise<WalletInfo> {
    const stored = this.wallets()[walletId];
    if (!stored) throw new Error(`unknown devnet wallet ${walletId}`);
    this.mnemonic(encKeyHex, walletId); // proves the passphrase
    return { walletId, railgunAddress: stored.railgunAddress, publicAddress: stored.publicAddress };
  }

  async exportMnemonic(walletId: string, encKeyHex: string): Promise<string> {
    return this.mnemonic(encKeyHex, walletId);
  }

  async resolveEns(): Promise<string | null> {
    return null; // no ENS on a local chain
  }

  // ---------- balances ----------

  async balances(walletId: string): Promise<Balance[]> {
    const stored = this.wallets()[walletId];
    if (!stored) throw new Error(`unknown devnet wallet ${walletId}`);
    const out: Balance[] = [];
    for (const token of listTokens(this.opts.chainId)) {
      const publicBalance = token.native
        ? await this.provider.getBalance(stored.publicAddress)
        : ((await new Contract(token.address, ERC20, this.provider).balanceOf(stored.publicAddress)) as bigint);
      const shielded = this.shielded(stored.railgunAddress, token.address);
      out.push({
        symbol: token.symbol,
        address: token.native ? "native" : token.address,
        decimals: token.decimals,
        public: formatAmount(publicBalance, token.decimals),
        shielded: formatAmount(shielded, token.decimals),
        spendable: formatAmount(shielded, token.decimals),
        clearing: "0",
      });
    }
    return out;
  }

  // ---------- drafts ----------

  async estimate(d: ResolvedDraft, w: WalletInfo): Promise<Estimate> {
    const fee = await this.provider.getFeeData();
    const maxFeePerGas = fee.maxFeePerGas ?? fee.gasPrice ?? 1n;
    const maxPriorityFeePerGas = fee.maxPriorityFeePerGas ?? 0n;
    const amount = BigInt(d.amountBase);
    if (d.action === "shield") {
      const have = d.native
        ? await this.provider.getBalance(w.publicAddress)
        : ((await new Contract(d.tokenAddress, ERC20, this.provider).balanceOf(w.publicAddress)) as bigint);
      if (have < amount) throw new Error(`public ${d.tokenSymbol} balance ${formatAmount(have, d.decimals)} is below ${formatAmount(amount, d.decimals)}`);
    } else {
      const have = this.shielded(w.railgunAddress, d.tokenAddress);
      if (have < amount) throw new Error(`shielded ${d.tokenSymbol} balance ${formatAmount(have, d.decimals)} is below ${formatAmount(amount, d.decimals)}`);
    }
    let swap: Estimate["swap"];
    if (d.action === "private_swap") {
      if (!d.swap) throw new Error("private swap without swap terms");
      const path = [d.tokenAddress, d.swap.tokenOutAddress];
      const amounts = (await new Contract(d.swap.router, ROUTER, this.provider).getAmountsOut(amount, path)) as bigint[];
      const expected = amounts[amounts.length - 1]!;
      swap = { expectedOutBase: expected, minOutBase: (expected * BigInt(10_000 - d.swap.slippageBps)) / 10_000n, path };
    }
    // The public wallet pays gas only for shields; pool-side actions are paid by the pool account.
    const gasWei = d.action === "shield" ? GAS * maxFeePerGas : 0n;
    return { gas: GAS, feeBase: 0n, gasWei, maxFeePerGas, maxPriorityFeePerGas, ...(swap ? { swap } : {}) };
  }

  async proveAndPopulate(d: ResolvedDraft, w: WalletInfo, _enc: string, onProgress?: ProgressCallback): Promise<PopulatedTx> {
    onProgress?.(1); // no proof to generate in the simulation
    const amount = BigInt(d.amountBase);
    const native = Boolean(d.native);
    const gasWei = d.action === "shield" ? BigInt(d.gasLimit || "0") * BigInt(d.maxFeePerGas || "0") : 0n;
    const base: Omit<TxEffect, "contractsTouched" | "nativeValueWei"> = {
      action: d.action,
      chainId: this.opts.chainId,
      tokenAddress: d.tokenAddress,
      amountBase: amount,
      recipientAddress: d.recipientAddress,
      feeBase: 0n,
      gasWei,
      native,
      verified: { target: true, token: true, amount: true, recipient: true },
    };
    if (d.action === "shield") {
      // Real public transaction into the local pool account.
      const raw: ContractTransaction = native
        ? { to: this.poolAddress, value: amount, data: "0x" }
        : { to: d.tokenAddress, value: 0n, data: ERC20.encodeFunctionData("transfer", [this.poolAddress, amount]) };
      return {
        raw: { ...raw, from: w.publicAddress, kind: "shield" },
        effect: { ...base, contractsTouched: ["railgun", d.tokenAddress.toLowerCase()], nativeValueWei: native ? amount : 0n },
      };
    }
    if (d.action === "private_swap") {
      const router = d.swap!.router.toLowerCase();
      return {
        raw: { kind: "private_swap" },
        effect: {
          ...base,
          contractsTouched: ["railgun", d.tokenAddress.toLowerCase(), router],
          nativeValueWei: 0n,
          swap: {
            router,
            path: d.swap!.path.map((p) => p.toLowerCase()),
            amountIn: amount,
            minOut: BigInt(d.swap!.minOutBase),
            recipient: this.poolAddress.toLowerCase(),
            approveSpender: router,
            approveAmount: amount,
            reshieldTokens: [d.swap!.tokenOutAddress.toLowerCase()],
          },
        },
      };
    }
    return {
      raw: { kind: d.action },
      effect: { ...base, contractsTouched: ["railgun"], nativeValueWei: 0n },
    };
  }

  async simulate(tx: PopulatedTx) {
    const raw = tx.raw as { kind?: string; from?: string; to?: string; data?: string; value?: bigint };
    if (raw.kind !== "shield") return { ok: true, reason: "simulated pool (devnet): checked against the pool ledger" };
    try {
      await this.provider.call({ from: raw.from, to: raw.to, data: raw.data, value: raw.value });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: (error as { shortMessage?: string }).shortMessage ?? String(error) };
    }
  }

  private async ensureWeth(amount: bigint) {
    const weth = new Contract(this.opts.contracts.weth, ERC20, this.escrow);
    const have = (await weth.balanceOf(this.escrow.address)) as bigint;
    if (have < amount) await (await weth.deposit({ value: amount - have })).wait();
  }

  async broadcast(tx: PopulatedTx, w: WalletInfo, encKeyHex: string) {
    const raw = tx.raw as { kind: string; from?: string; to?: string; data?: string; value?: bigint };
    const e = tx.effect;
    const weth = this.opts.contracts.weth.toLowerCase();
    if (raw.kind === "shield") {
      const signer = this.publicSigner(encKeyHex, w.walletId);
      const sent = await signer.sendTransaction({ to: raw.to, data: raw.data, value: raw.value });
      const receipt = await sent.wait();
      if (!receipt || receipt.status !== 1) throw new Error(`shield transfer ${sent.hash} reverted`);
      this.credit(e.recipientAddress, e.tokenAddress, e.amountBase);
      return { txHash: sent.hash, via: "public_wallet" as const };
    }
    if (raw.kind === "unshield") {
      this.credit(w.railgunAddress, e.tokenAddress, -e.amountBase);
      try {
        let sent;
        if (e.native) {
          sent = await this.escrow.sendTransaction({ to: e.recipientAddress, value: e.amountBase });
        } else {
          if (e.tokenAddress.toLowerCase() === weth) await this.ensureWeth(e.amountBase);
          sent = await new Contract(e.tokenAddress, ERC20, this.escrow).transfer(e.recipientAddress, e.amountBase);
        }
        const receipt = await sent.wait();
        if (!receipt || receipt.status !== 1) throw new Error(`unshield payment ${sent.hash} reverted`);
        return { txHash: sent.hash as string, via: "public_wallet" as const };
      } catch (error) {
        this.credit(w.railgunAddress, e.tokenAddress, e.amountBase); // refund the ledger
        throw error;
      }
    }
    if (raw.kind === "private_transfer") {
      this.credit(w.railgunAddress, e.tokenAddress, -e.amountBase);
      this.credit(e.recipientAddress, e.tokenAddress, e.amountBase);
      return { txHash: await this.recordSimulated(`transfer:${w.railgunAddress}:${e.recipientAddress}:${e.amountBase}`), via: "public_wallet" as const };
    }
    if (raw.kind === "private_swap") {
      const swap = e.swap!;
      const tokenOut = swap.path[swap.path.length - 1]!;
      this.credit(w.railgunAddress, e.tokenAddress, -e.amountBase);
      try {
        if (e.tokenAddress.toLowerCase() === weth) await this.ensureWeth(e.amountBase);
        await (await new Contract(e.tokenAddress, ERC20, this.escrow).approve(swap.router, e.amountBase)).wait();
        const out = new Contract(tokenOut, ERC20, this.provider);
        const before = (await out.balanceOf(this.escrow.address)) as bigint;
        const router = new Contract(swap.router, ROUTER, this.escrow);
        const sent = await router.swapExactTokensForTokens(e.amountBase, swap.minOut, swap.path, this.escrow.address, BigInt(Math.floor(Date.now() / 1000) + 1800));
        const receipt = await sent.wait();
        if (!receipt || receipt.status !== 1) throw new Error(`swap ${sent.hash} reverted`);
        const received = ((await out.balanceOf(this.escrow.address)) as bigint) - before;
        this.credit(w.railgunAddress, tokenOut, received); // reshield the output
        return { txHash: sent.hash as string, via: "public_wallet" as const };
      } catch (error) {
        this.credit(w.railgunAddress, e.tokenAddress, e.amountBase);
        throw error;
      }
    }
    throw new Error(`unknown devnet action ${raw.kind}`);
  }

  private async recordSimulated(seed: string): Promise<string> {
    const hash = keccak256(toUtf8Bytes(`${seed}:${Date.now()}:${randomBytes(8).toString("hex")}`));
    this.simulated.set(hash, { kind: "ledger", blockNumber: await this.provider.getBlockNumber() });
    return hash;
  }

  async waitForReceipt(txHash: string, confirmations: number, timeoutMs: number): Promise<ReceiptResult> {
    const simulated = this.simulated.get(txHash);
    if (simulated) return { status: "confirmed", blockNumber: simulated.blockNumber };
    const receipt = await this.provider.waitForTransaction(txHash, Math.max(1, confirmations), timeoutMs).catch(() => null);
    if (!receipt) return { status: "timeout" };
    return receipt.status === 1 ? { status: "confirmed", blockNumber: receipt.blockNumber } : { status: "reverted", blockNumber: receipt.blockNumber };
  }

  async afterSend() {}

  async poiSummary(): Promise<PoiSummary> {
    return {
      mode: "off",
      nodes: [],
      pendingByToken: {},
      pendingSpentProofs: 0,
      note: `DEVNET SIMULATION: no Railgun, no ZK proofs, no privacy. Pool account ${this.poolAddress}.`,
    };
  }

  async rescan() {}

  /** Pools the simulation keeps (for docs/debugging). */
  pools() {
    return listShieldedPools(this.opts.chainId).map((t) => t.symbol);
  }
}
