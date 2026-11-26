import {
  Interface,
  JsonRpcProvider,
  Transaction,
  Wallet,
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  parseUnits,
  solidityPacked,
} from "ethers";

import type { WalletMcpConfig } from "./config.ts";
import { describeHost, nowIso, recordWalletEgress } from "./egress.ts";
import {
  loadNetworks,
  NetworksError,
  redactRpcUrl,
  type NetworkConfig,
} from "./networks.ts";

const ERC20 = new Interface([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
]);

export interface PaymentRequest {
  kind: "transfer_eth" | "transfer_erc20";
  to: string;
  amount: string;
  tokenAddress?: string;
  tokenSymbol: string;
  tokenDecimals: number;
}

export interface PreparedPayment {
  kind: "transfer_eth" | "transfer_erc20";
  /** Approved recipient, not necessarily the transaction target for ERC-20. */
  to: string;
  /** Approved amount in token base units. */
  value: bigint;
  /** Actual transaction target: recipient for ETH, token contract for ERC-20. */
  transactionTo: string;
  /** Actual transaction value: amount for ETH, zero for ERC-20. */
  transactionValue: bigint;
  data: string;
  tokenAddress?: string;
  tokenSymbol: string;
  tokenDecimals: number;
  nativeSymbol: string;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint | undefined;
  feeWei: bigint;
  amount: string;
  chainId: number;
  payloadHash: string;
}

export class SignedFieldMismatchError extends Error {
  readonly field: string;

  constructor(field: string) {
    super(`Signed transaction field ${field} does not match the approved draft; aborted.`);
    this.name = "SignedFieldMismatchError";
    this.field = field;
  }
}

/** Return the unit in "20 USDC" / "0.05 eth", or undefined for a bare amount. */
export function amountUnit(input: string): string | undefined {
  const cleaned = input.trim().replace(/,/g, "");
  const match = /^(?:\d+(?:\.\d+)?|\.\d+)\s*([A-Za-z][A-Za-z0-9]*)$/.exec(cleaned);
  return match?.[1];
}

/** Accept "20", "20 ETH", or "20 eth" and return the decimal amount. */
export function normalizeAmount(
  input: string,
  symbol: string,
  nativeSymbol: string,
  kind: "transfer_eth" | "transfer_erc20",
): string {
  const cleaned = input.trim().replace(/,/g, "");
  const match = /^(\d+(?:\.\d+)?|\.\d+)\s*([A-Za-z][A-Za-z0-9]*)?$/.exec(cleaned);
  if (!match) throw new Error(`Invalid ${symbol} amount: ${input}`);
  const numeric = match[1]!;
  const unit = match[2];
  if (unit) {
    const allowed = new Set([symbol.toLowerCase()]);
    if (kind === "transfer_eth") {
      allowed.add("eth");
      allowed.add(nativeSymbol.toLowerCase());
    }
    if (!allowed.has(unit.toLowerCase())) {
      throw new Error(`Amount unit "${unit}" does not match ${symbol}`);
    }
  }
  return numeric;
}

/**
 * The value the user approves: recipient, amount, calldata, chain, gas limit,
 * and fee caps. Nonce is left out here because it is assigned at send time (two
 * concurrent drafts must get distinct pending nonces); it is bound by
 * `signedFieldsMismatch` instead.
 */
export function paymentPayloadHash(
  to: string,
  value: bigint,
  data: string,
  chainId: number,
  gasLimit: bigint,
  maxFeePerGas: bigint,
  maxPriorityFeePerGas?: bigint,
): string {
  return keccak256(
    solidityPacked(
      ["address", "uint256", "bytes", "uint256", "uint256", "uint256", "uint256"],
      [
        getAddress(to),
        value,
        data,
        BigInt(chainId),
        gasLimit,
        maxFeePerGas,
        maxPriorityFeePerGas ?? 0n,
      ],
    ),
  );
}

export class NormalWallet {
  private readonly config: WalletMcpConfig;
  private readonly privateKey: string;
  private readonly addressValue: string;
  private networks: NetworkConfig[];
  private active: NetworkConfig;
  private provider: JsonRpcProvider | undefined;
  private wallet: Wallet | undefined;
  private connectionError: string | undefined;
  private nextNonce: number | undefined;

  private constructor(
    config: WalletMcpConfig,
    privateKey: string,
    networks: NetworkConfig[],
    active: NetworkConfig,
  ) {
    this.config = config;
    this.privateKey = privateKey.startsWith("0x") ? privateKey : `0x${privateKey}`;
    this.networks = networks;
    this.active = active;
    this.addressValue = new Wallet(this.privateKey).address;
  }

  static async connect(config: WalletMcpConfig, privateKey: string): Promise<NormalWallet> {
    const file = loadNetworks(config);
    const active =
      file.networks.find((network) => network.chainId === file.activeChainId) ??
      file.networks[0]!;
    const instance = new NormalWallet(config, privateKey, file.networks, active);
    try {
      await instance.switchNetwork(active.chainId);
    } catch (error) {
      instance.connectionError = error instanceof Error ? error.message : String(error);
    }
    return instance;
  }

  get address(): string {
    return this.addressValue;
  }

  get chainId(): number {
    return this.active.chainId;
  }

  get connected(): boolean {
    return this.provider !== undefined && this.wallet !== undefined;
  }

  get activeNetwork(): NetworkConfig {
    return this.active;
  }

  get error(): string | undefined {
    return this.connectionError;
  }

  listNetworks(): Array<NetworkConfig & { active: boolean }> {
    this.refreshNetworks();
    return this.networks.map((network) => ({
      ...network,
      active: network.chainId === this.active.chainId,
      rpcUrl: redactRpcUrl(network.rpcUrl),
    }));
  }

  async status(): Promise<Record<string, unknown>> {
    const base: Record<string, unknown> = {
      configured: true,
      connected: this.connected,
      address: this.addressValue,
      chainId: this.active.chainId,
      network: {
        name: this.active.name,
        chainId: this.active.chainId,
        nativeSymbol: this.active.nativeSymbol,
        explorer: this.active.explorer,
      },
      rpcUrl: redactRpcUrl(this.active.rpcUrl),
    };
    if (!this.provider) {
      return { ...base, error: this.connectionError ?? "not connected to an RPC" };
    }
    const balance = await this.traceRpc("rpc:getBalance", () =>
      this.provider!.getBalance(this.addressValue),
    );
    const formatted = formatEther(balance);
    return {
      ...base,
      balance: formatted,
      balanceNative: formatted,
      ...(this.active.nativeSymbol === "ETH" ? { balanceEth: formatted } : {}),
    };
  }

  async switchNetwork(chainId: number): Promise<NetworkConfig> {
    this.refreshNetworks();
    const network = this.networks.find((entry) => entry.chainId === chainId);
    if (!network) {
      throw new NetworksError(
        "network_not_found",
        `Chain ${chainId} is not in ${this.config.networksFile}. Add it to networks.json first.`,
      );
    }

    const provider = new JsonRpcProvider(network.rpcUrl, network.chainId);
    try {
      const detected = await this.traceRpcOn(describeHost(network.rpcUrl), "rpc:getNetwork", () =>
        provider.getNetwork(),
      );
      if (Number(detected.chainId) !== network.chainId) {
        throw new Error(
          `RPC chain ID ${detected.chainId} does not match configured chainId ${network.chainId} for ${network.name}`,
        );
      }
    } catch (error) {
      provider.destroy();
      throw error;
    }

    const previous = this.provider;
    this.provider = provider;
    this.wallet = new Wallet(this.privateKey, provider);
    this.active = network;
    this.connectionError = undefined;
    this.nextNonce = undefined;
    previous?.destroy();
    return network;
  }

  async resolveName(name: string): Promise<string | null> {
    const provider = this.requireProvider();
    return this.traceRpc("rpc:resolveName", () => provider.resolveName(name));
  }

  async prepare(request: PaymentRequest): Promise<PreparedPayment> {
    const provider = this.requireProvider();
    if (!isAddress(request.to)) throw new Error("Recipient must be a valid 0x address");
    const to = getAddress(request.to);

    const amount = normalizeAmount(
      request.amount,
      request.tokenSymbol,
      this.active.nativeSymbol,
      request.kind,
    );
    let value: bigint;
    try {
      value = parseUnits(amount, request.tokenDecimals);
    } catch {
      throw new Error(`Invalid ${request.tokenSymbol} amount: ${request.amount}`);
    }
    if (value <= 0n) throw new Error("Amount must be greater than zero");
    if ((amount.split(".")[1]?.length ?? 0) > request.tokenDecimals) {
      throw new Error(`Amount has more than ${request.tokenDecimals} decimals`);
    }

    let transactionTo = to;
    let transactionValue = value;
    let data = "0x";
    if (request.kind === "transfer_erc20") {
      if (!request.tokenAddress || !isAddress(request.tokenAddress)) {
        throw new Error("ERC-20 transfer requires a token address");
      }
      transactionTo = getAddress(request.tokenAddress);
      transactionValue = 0n;
      data = ERC20.encodeFunctionData("transfer", [to, value]);
    }

    const feeData = await this.traceRpc("rpc:getFeeData", () => provider.getFeeData());
    const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice;
    if (!maxFeePerGas || maxFeePerGas <= 0n) throw new Error("RPC returned no usable gas price");

    const estimate = await this.traceRpc("rpc:estimateGas", () =>
      provider.estimateGas({
        from: this.addressValue,
        to: transactionTo,
        value: transactionValue,
        data,
      }),
    );
    const gasLimit = (estimate * 12n) / 10n;
    const feeWei = gasLimit * maxFeePerGas;

    const nativeBalance = await this.traceRpc("rpc:getBalance", () =>
      provider.getBalance(this.addressValue),
    );
    if (nativeBalance < feeWei) {
      throw new Error(
        `Insufficient ${this.active.nativeSymbol} for fees: have ${formatEther(nativeBalance)}, need ${formatEther(feeWei)}`,
      );
    }
    if (request.kind === "transfer_eth") {
      if (nativeBalance < value + feeWei) {
        throw new Error(
          `Insufficient balance: have ${formatEther(nativeBalance)} ${this.active.nativeSymbol}, need ${formatEther(value + feeWei)} including fees`,
        );
      }
    } else {
      const tokenBalance = await this.tokenBalance(transactionTo);
      if (tokenBalance < value) {
        throw new Error(
          `Insufficient ${request.tokenSymbol}: have ${formatUnits(tokenBalance, request.tokenDecimals)}, need ${request.amount}`,
        );
      }
    }

    return {
      kind: request.kind,
      to,
      value,
      transactionTo,
      transactionValue,
      data,
      tokenAddress: request.kind === "transfer_erc20" ? transactionTo : undefined,
      tokenSymbol: request.tokenSymbol,
      tokenDecimals: request.tokenDecimals,
      nativeSymbol: this.active.nativeSymbol,
      gasLimit,
      maxFeePerGas,
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? undefined,
      feeWei,
      amount,
      chainId: this.active.chainId,
      payloadHash: paymentPayloadHash(
        to,
        value,
        data,
        this.active.chainId,
        gasLimit,
        maxFeePerGas,
        feeData.maxPriorityFeePerGas ?? undefined,
      ),
    };
  }

  /**
   * Simulate, sign, prove the signed fields still equal the approved draft,
   * then broadcast. The equality check is the TOCTOU kill: any drift aborts
   * before the transaction can reach the chain.
   */
  async sendApproved(prepared: PreparedPayment): Promise<string> {
    if (prepared.chainId !== this.active.chainId) {
      throw new SignedFieldMismatchError("chainId");
    }
    const provider = this.requireProvider();
    const wallet = this.wallet!;
    const request = {
      to: prepared.transactionTo,
      value: prepared.transactionValue,
      data: prepared.data,
      gasLimit: prepared.gasLimit,
      maxFeePerGas: prepared.maxFeePerGas,
      maxPriorityFeePerGas: prepared.maxPriorityFeePerGas,
      chainId: prepared.chainId,
    };

    await this.traceRpc("rpc:simulate", () =>
      provider.call({
        from: this.addressValue,
        to: request.to,
        value: request.value,
        data: request.data,
        gasLimit: request.gasLimit,
      }),
    );

    const currentHash = paymentPayloadHash(
      prepared.to,
      prepared.value,
      prepared.data,
      prepared.chainId,
      prepared.gasLimit,
      prepared.maxFeePerGas,
      prepared.maxPriorityFeePerGas,
    );
    if (currentHash !== prepared.payloadHash) throw new SignedFieldMismatchError("payloadHash");

    const nonce =
      this.nextNonce ??
      (await this.traceRpc("rpc:getTransactionCount", () =>
        provider.getTransactionCount(this.addressValue, "pending"),
      ));
    try {
      const populated = await wallet.populateTransaction({ ...request, nonce });
      const { from: _from, ...unsigned } = populated;
      const signed = await wallet.signTransaction(unsigned);
      const parsed = Transaction.from(signed);

      const mismatch = signedFieldsMismatch(prepared, parsed, nonce);
      if (mismatch) throw new SignedFieldMismatchError(mismatch);

      const response = await this.traceRpc("rpc:broadcast", () =>
        provider.broadcastTransaction(signed),
      );
      this.nextNonce = nonce + 1;
      return response.hash;
    } catch (error) {
      // A nonce may have been consumed by another writer or a dropped tx.
      // Re-read it on the next send instead of reusing a stale counter.
      this.nextNonce = undefined;
      throw error;
    }
  }

  private refreshNetworks(): void {
    this.networks = loadNetworks(this.config).networks;
  }

  private requireProvider(): JsonRpcProvider {
    if (!this.provider || !this.wallet) {
      throw new Error(
        `Wallet is not connected to ${this.active.name} (chain ${this.active.chainId}): ${
          this.connectionError ?? "RPC unavailable"
        }. Use wallet_switch_network or start the RPC.`,
      );
    }
    return this.provider;
  }

  private async tokenBalance(tokenAddress: string): Promise<bigint> {
    const provider = this.requireProvider();
    const result = await this.traceRpc("rpc:balanceOf", () =>
      provider.call({
        to: tokenAddress,
        data: ERC20.encodeFunctionData("balanceOf", [this.addressValue]),
      }),
    );
    return ERC20.decodeFunctionResult("balanceOf", result)[0] as bigint;
  }

  private async traceRpc<T>(purpose: string, run: () => Promise<T>): Promise<T> {
    return this.traceRpcOn(describeHost(this.active.rpcUrl), purpose, run);
  }

  private async traceRpcOn<T>(
    host: string,
    purpose: string,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await run();
      recordWalletEgress({ ts: nowIso(), dest: host, purpose, status: "ok" });
      return result;
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const detail = raw.split(this.active.rpcUrl).join(host);
      recordWalletEgress({
        ts: nowIso(),
        dest: host,
        purpose,
        status: "error",
        detail: detail.replace(/\s+/g, " ").slice(0, 120),
      });
      throw error;
    }
  }
}

function normalizeAddress(value: string): string {
  try {
    return getAddress(value).toLowerCase();
  } catch {
    return value.toLowerCase();
  }
}

function normalizeData(value: string | null | undefined): string {
  return (value ?? "0x").toLowerCase();
}

/** Return the first signed field that disagrees with the approved transaction. */
export function signedFieldsMismatch(
  prepared: PreparedPayment,
  signed: {
    to?: string | null;
    value?: bigint | null;
    data?: string | null;
    chainId?: bigint | null;
    nonce?: bigint | number | null;
    gasLimit?: bigint | null;
    maxFeePerGas?: bigint | null;
    maxPriorityFeePerGas?: bigint | null;
  },
  nonce: bigint | number,
): string | undefined {
  if (normalizeAddress(signed.to ?? "") !== normalizeAddress(prepared.transactionTo)) return "to";
  if ((signed.value ?? 0n) !== prepared.transactionValue) return "value";
  if (normalizeData(signed.data) !== normalizeData(prepared.data)) return "data";
  if (signed.chainId !== BigInt(prepared.chainId)) return "chainId";
  if (signed.nonce === undefined || signed.nonce === null) return "nonce";
  if (BigInt(signed.nonce) !== BigInt(nonce)) return "nonce";
  if ((signed.gasLimit ?? 0n) !== prepared.gasLimit) return "gasLimit";
  if ((signed.maxFeePerGas ?? 0n) !== prepared.maxFeePerGas) return "maxFeePerGas";
  if (
    prepared.maxPriorityFeePerGas !== undefined &&
    (signed.maxPriorityFeePerGas ?? 0n) !== prepared.maxPriorityFeePerGas
  ) {
    return "maxPriorityFeePerGas";
  }
  return undefined;
}
