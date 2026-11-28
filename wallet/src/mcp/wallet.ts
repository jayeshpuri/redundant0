import {
  Interface,
  JsonRpcProvider,
  Transaction,
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  keccak256,
  parseUnits,
  solidityPacked,
} from "ethers";

import { decodeSetCodeTx, delegatedTo, signAuthorization, signSetCodeTx } from "./agent/eip7702.ts";
import type { WalletMcpConfig } from "./config.ts";
import { describeHost, nowIso, recordWalletEgress } from "./egress.ts";
import {
  loadNetworks,
  NetworksError,
  redactRpcUrl,
  type NetworkConfig,
} from "./networks.ts";
import { passwordForSignature } from "./unlock.ts";
import {
  canonicalDigest,
  feeBoundFor,
  typedDataDigest,
  PayloadMismatchError,
  type ApprovedRequest,
  type SigningRequest,
} from "../vault/digest.ts";
import { newRequestId, type VaultService } from "../vault/service.ts";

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
  /** contract_call: an agent-built call (raw tx, swap, approve, vault, delegation). */
  kind: "transfer_eth" | "transfer_erc20" | "contract_call";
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
  /** Account that prepared (and must sign) this transaction; bound into payloadHash. */
  from: string;
  payloadHash: string;
  /**
   * The approval this transaction is bound to: its canonical digest, and the
   * one-time id the password prompt must quote. Created here, at prepare
   * time, so the card the user sees, the id Pi remembers and the payload the
   * vault signs are all the same object.
   */
  approved: ApprovedRequest;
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

/** Recipient, amount, calldata, and chain only. Gas may be re-estimated later. */
export function paymentIntentHash(
  to: string,
  value: bigint,
  data: string,
  chainId: number,
): string {
  return keccak256(
    solidityPacked(
      ["address", "uint256", "bytes", "uint256"],
      [getAddress(to), value, data, BigInt(chainId)],
    ),
  );
}

/**
 * The value the user approves: signer, recipient, amount, calldata, chain, gas
 * limit, and fee caps. The signer is bound so an account switch after approval
 * cannot make another key sign the approved draft. Nonce is left out here because it is assigned at send time (two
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
  maxPriorityFeePerGas: bigint | undefined,
  from: string,
): string {
  return keccak256(
    solidityPacked(
      ["address", "address", "uint256", "bytes", "uint256", "uint256", "uint256", "uint256"],
      [
        getAddress(from),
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
  /**
   * The vault. This class never holds a key, a phrase or a password: it
   * builds transactions, asks the human for the password at the moment a
   * signature is needed, and hands both to the vault.
   */
  private readonly vault: VaultService;
  private addressValue: string;
  private networks: NetworkConfig[];
  private active: NetworkConfig;
  private provider: JsonRpcProvider | undefined;
  private connectionError: string | undefined;
  private nextNonce: number | undefined;
  private sendLock: Promise<unknown> = Promise.resolve();
  /** The activeChainId last seen in networks.json. syncFromDisk adopts the
   * file only when this changes, so a tool-driven in-memory switch is never
   * reverted by a status poll. */
  private lastSeenDiskChain: number | undefined;

  private constructor(
    config: WalletMcpConfig,
    vault: VaultService,
    address: string,
    networks: NetworkConfig[],
    active: NetworkConfig,
  ) {
    this.config = config;
    this.vault = vault;
    this.networks = networks;
    this.active = active;
    this.addressValue = getAddress(address);
  }

  /**
   * Connect to the active network for one public account. Only the address is
   * needed: the wallet is locked, and stays locked until a signature is
   * approved and its password typed.
   */
  static async connect(
    config: WalletMcpConfig,
    vault: VaultService,
    address: string,
  ): Promise<NormalWallet> {
    const file = loadNetworks(config);
    const active =
      file.networks.find((network) => network.chainId === file.activeChainId) ??
      file.networks[0]!;
    const instance = new NormalWallet(config, vault, address, file.networks, active);
    instance.lastSeenDiskChain = file.activeChainId;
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
    return this.provider !== undefined;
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
    await this.syncFromDisk();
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
    // No known-chain gate here: networks.json is deliberate user
    // configuration (custom networks are addable from /networks), and the
    // RPC below is verified to really serve this chain before switching.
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
    this.active = network;
    this.connectionError = undefined;
    this.nextNonce = undefined;
    previous?.destroy();
    return network;
  }

  /**
   * Switch the signing account (wallet_account_select). Keeps the network.
   * Only the address changes; no key is loaded, and any draft approved for
   * the previous account is refused at send time.
   */
  useAccount(address: string): string {
    this.addressValue = getAddress(address);
    this.nextNonce = undefined;
    return this.addressValue;
  }

  /** Read-only RPC access for balances, simulation and decoding helpers. */
  readProvider(): JsonRpcProvider {
    return this.requireProvider();
  }

  /**
   * Bind a message to this account and chain so it can be approved. The
   * returned handle carries the digest the card shows and the one-time id the
   * password prompt quotes.
   */
  approveMessage(message: string | Uint8Array, summary: string): ApprovedRequest {
    const bytes =
      typeof message === "string" ? Buffer.from(message, "utf8") : Buffer.from(message);
    return this.approvalFor(
      {
        kind: "message",
        account: this.addressValue,
        chainId: this.active.chainId,
        message: `0x${bytes.toString("hex")}`,
      },
      summary,
    );
  }

  /** Same, for EIP-712. The digest is exactly what will be signed. */
  approveTypedData(
    domain: Record<string, unknown>,
    types: Record<string, Array<{ name: string; type: string }>>,
    message: Record<string, unknown>,
    summary: string,
  ): ApprovedRequest {
    // A domain without a chainId could be replayed on any chain.
    const raw = domain.chainId;
    if (raw === undefined || raw === null) {
      throw new Error("typed data has no chainId: refused, it could be replayed on another chain");
    }
    if (BigInt(raw as never) !== BigInt(this.active.chainId)) {
      throw new Error(`typed data is for chain ${String(raw)}, but the active chain is ${this.active.chainId}`);
    }
    return this.approvalFor(
      {
        kind: "typed_data",
        account: this.addressValue,
        chainId: this.active.chainId,
        digest: typedDataDigest(domain, types, message),
      },
      summary,
    );
  }

  /**
   * Sign an approved message. Asks for the wallet password, signs exactly the
   * approved bytes inside the vault, and returns to locked.
   */
  async signApprovedMessage(approved: ApprovedRequest): Promise<string> {
    this.requireProvider();
    this.requireSameAccount(approved);
    const password = await passwordForSignature(approved, this.unlockContext(approved.summary), this.config.approvalTimeoutMs);
    return this.vault.signMessage(approved, password);
  }

  /** Sign approved typed data, re-hashing the payload before a key is touched. */
  async signApprovedTypedData(
    approved: ApprovedRequest,
    domain: Record<string, unknown>,
    types: Record<string, Array<{ name: string; type: string }>>,
    message: Record<string, unknown>,
  ): Promise<string> {
    this.requireProvider();
    this.requireSameAccount(approved);
    const digest = typedDataDigest(domain, types, message);
    const password = await passwordForSignature(approved, this.unlockContext(approved.summary), this.config.approvalTimeoutMs);
    return this.vault.signTypedData(approved, { digest, domain, types, message }, password);
  }

  private approvalFor(request: SigningRequest, summary: string): ApprovedRequest {
    return {
      id: newRequestId(),
      request,
      digest: canonicalDigest(request),
      approvedAt: Date.now(),
      summary,
    };
  }

  /**
   * A draft is approved for one account. An account switch between approval
   * and signature must never let a different key sign it.
   */
  private requireSameAccount(approved: ApprovedRequest): void {
    if (
      normalizeAddress(approved.request.account) !== normalizeAddress(this.addressValue)
    ) {
      throw new PayloadMismatchError("account");
    }
  }

  private unlockContext(what: string) {
    return {
      account: this.addressValue,
      chainId: this.active.chainId,
      networkName: this.active.name,
      what,
    };
  }

  /**
   * Prepare an arbitrary call. The approval hash binds target, value,
   * calldata and chain exactly like a payment; sendApproved re-checks them in
   * the signed transaction.
   */
  async prepareCall(call: {
    to: string;
    data: string;
    value: bigint;
    gasLimit?: bigint;
    symbol?: string;
  }): Promise<PreparedPayment> {
    const provider = this.requireProvider();
    if (!isAddress(call.to)) throw new Error("Target must be a valid 0x address");
    const to = getAddress(call.to);
    const data = call.data && call.data !== "" ? call.data.toLowerCase() : "0x";
    if (!/^0x([0-9a-f]{2})*$/.test(data)) throw new Error("Calldata must be 0x-prefixed hex bytes");
    if (call.value < 0n) throw new Error("Value must not be negative");
    const feeData = await provider.getFeeData();
    const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice;
    if (!maxFeePerGas || maxFeePerGas <= 0n) throw new Error("RPC returned no usable gas price");
    const gasLimit =
      call.gasLimit ??
      ((await provider.estimateGas({ from: this.addressValue, to, value: call.value, data })) * 12n) / 10n;
    const feeWei = gasLimit * maxFeePerGas;
    const nativeBalance = await provider.getBalance(this.addressValue);
    if (nativeBalance < call.value + feeWei) {
      throw new Error(
        `Insufficient ${this.active.nativeSymbol}: have ${formatEther(nativeBalance)}, need ${formatEther(call.value + feeWei)} including fees`,
      );
    }
    return this.withApproval({
      kind: "contract_call",
      to,
      value: call.value,
      transactionTo: to,
      transactionValue: call.value,
      data,
      tokenSymbol: call.symbol ?? this.active.nativeSymbol,
      tokenDecimals: 18,
      nativeSymbol: this.active.nativeSymbol,
      gasLimit,
      maxFeePerGas,
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? undefined,
      feeWei,
      amount: formatEther(call.value),
      chainId: this.active.chainId,
      from: this.addressValue,
      payloadHash: paymentPayloadHash(
        to,
        call.value,
        data,
        this.active.chainId,
        gasLimit,
        maxFeePerGas,
        feeData.maxPriorityFeePerGas ?? undefined,
        this.addressValue,
      ),
    });
  }

  /**
   * Attach the canonical approval to a prepared transaction. The digest
   * covers account, chain, target, value and calldata; the fee is approved as
   * an upper bound, so gas may be re-estimated inside it but never above it.
   */
  private withApproval(prepared: Omit<PreparedPayment, "approved">): PreparedPayment {
    const request: SigningRequest = {
      kind: "transaction",
      account: prepared.from,
      chainId: prepared.chainId,
      to: prepared.transactionTo,
      value: prepared.transactionValue,
      data: prepared.data,
      feeBound: feeBoundFor(prepared.gasLimit, prepared.maxFeePerGas, prepared.maxPriorityFeePerGas),
    };
    const summary =
      prepared.kind === "transfer_eth"
        ? `${prepared.amount} ${prepared.tokenSymbol} to ${prepared.to}`
        : prepared.kind === "transfer_erc20"
          ? `${prepared.amount} ${prepared.tokenSymbol} to ${prepared.to}`
          : `contract call to ${prepared.transactionTo}`;
    return {
      ...prepared,
      approved: {
        id: newRequestId(),
        request,
        digest: canonicalDigest(request),
        approvedAt: Date.now(),
        summary,
      },
    };
  }

  /** Implementation this EOA is delegated to with EIP-7702, if any. */
  async delegatedImplementation(): Promise<string | undefined> {
    return delegatedTo(await this.requireProvider().getCode(this.addressValue));
  }

  /**
   * EIP-7702 upgrade: one self-sponsored type-4 transaction whose
   * authorization points this EOA at `implementation` (address(0) clears it).
   * The signed raw transaction is decoded and compared with what was approved
   * before it is broadcast.
   */
  async setCode(implementation: string, approved: ApprovedRequest): Promise<string> {
    return this.exclusive(() => this.setCodeNow(implementation, approved));
  }

  /**
   * Bind an EIP-7702 upgrade to this account and chain so it can be approved.
   * The nonce is filled in at send time and re-checked against the signed
   * transaction.
   */
  approveSetCode(implementation: string, summary: string): ApprovedRequest {
    return this.approvalFor(
      {
        kind: "authorization",
        account: this.addressValue,
        chainId: this.active.chainId,
        implementation: getAddress(implementation),
        // Bound below, once the pending nonce is known.
        nonce: 0,
      },
      summary,
    );
  }

  private async setCodeNow(implementation: string, approved: ApprovedRequest): Promise<string> {
    const provider = this.requireProvider();
    const target = getAddress(implementation);
    this.requireSameAccount(approved);
    if (
      approved.request.kind !== "authorization" ||
      normalizeAddress(approved.request.implementation) !== normalizeAddress(target)
    ) {
      throw new SignedFieldMismatchError("setCode");
    }
    const chainId = BigInt(this.active.chainId); // never 0: a chainId-0 authorization is valid on every chain
    const nonce = BigInt(await provider.getTransactionCount(this.addressValue, "pending"));
    const feeData = await provider.getFeeData();
    const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice;
    if (!maxFeePerGas) throw new Error("RPC returned no usable gas price");
    const password = await passwordForSignature(
      approved,
      {
        account: this.addressValue,
        chainId: this.active.chainId,
        networkName: this.active.name,
        what: approved.summary,
        extra: [`Delegates this account's code to ${target}`],
      },
      this.config.approvalTimeoutMs,
    );
    // Both signatures happen inside one unlocked scope; the key never leaves it.
    const { raw, hash } = await this.vault.signAuthorization(approved, password, (key) => {
      // The sender is also the authority, so the authorization uses nonce + 1.
      const authorization = signAuthorization(key, chainId, target, nonce + 1n);
      return signSetCodeTx(key, {
        chainId,
        nonce,
        maxPriorityFeePerGas: feeData.maxPriorityFeePerGas ?? 0n,
        maxFeePerGas,
        gasLimit: 100_000n,
        to: this.addressValue,
        value: 0n,
        data: "0x",
        authorizationList: [authorization],
      });
    });
    const decoded = decodeSetCodeTx(raw);
    if (
      decoded.to !== this.addressValue ||
      decoded.value !== 0n ||
      decoded.data !== "0x" ||
      decoded.chainId !== chainId ||
      decoded.authorizations.length !== 1 ||
      decoded.authorizations[0]!.address !== target
    ) {
      throw new SignedFieldMismatchError("authorization");
    }
    const sent = (await provider.send("eth_sendRawTransaction", [raw])) as string;
    if (sent.toLowerCase() !== hash.toLowerCase()) throw new Error(`RPC returned hash ${sent}, expected ${hash}`);
    this.nextNonce = undefined;
    return hash;
  }

  async waitForReceipt(
    hash: string,
    timeoutMs: number,
  ): Promise<{ status: "confirmed" | "reverted"; blockNumber: number } | { status: "timeout" }> {
    try {
      const receipt = await this.requireProvider().waitForTransaction(hash, 1, timeoutMs);
      if (!receipt) return { status: "timeout" };
      return { status: receipt.status === 1 ? "confirmed" : "reverted", blockNumber: receipt.blockNumber };
    } catch (error) {
      if ((error as { code?: string }).code === "TIMEOUT") return { status: "timeout" };
      throw error;
    }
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

    return this.withApproval({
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
      from: this.addressValue,
      payloadHash: paymentPayloadHash(
        to,
        value,
        data,
        this.active.chainId,
        gasLimit,
        maxFeePerGas,
        feeData.maxPriorityFeePerGas ?? undefined,
        this.addressValue,
      ),
    });
  }

  /**
   * Simulate, ask for the password, sign inside the vault, prove the signed
   * bytes still equal the approved draft, then broadcast. The equality check
   * is the TOCTOU kill: any drift aborts before the transaction can reach the
   * chain, and no signature exists until the password has been accepted.
   */
  async sendApproved(prepared: PreparedPayment): Promise<string> {
    return this.exclusive(() => this.sendApprovedNow(prepared));
  }

  /**
   * One signer at a time: payments, agent calls and EIP-7702 upgrades share the
   * pending-nonce counter, so their sign+broadcast steps never interleave.
   */
  exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = this.sendLock.then(run);
    this.sendLock = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async sendApprovedNow(prepared: PreparedPayment): Promise<string> {
    if (prepared.chainId !== this.active.chainId) {
      throw new SignedFieldMismatchError("chainId");
    }
    // The draft was approved for one account; never let a later
    // wallet_account_select make a different key sign it.
    if (normalizeAddress(prepared.from ?? "") !== normalizeAddress(this.addressValue)) {
      throw new SignedFieldMismatchError("from");
    }
    const provider = this.requireProvider();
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
      prepared.from,
    );
    if (currentHash !== prepared.payloadHash) throw new SignedFieldMismatchError("payloadHash");

    const nonce =
      this.nextNonce ??
      (await this.traceRpc("rpc:getTransactionCount", () =>
        provider.getTransactionCount(this.addressValue, "pending"),
      ));
    try {
      // The password is asked for here, after every policy, simulation and
      // drift check has passed, and only ever for this one payload.
      const password = await passwordForSignature(
        prepared.approved,
        {
          account: prepared.from,
          chainId: prepared.chainId,
          networkName: this.active.name,
          what: prepared.approved.summary,
          feeEth: `${formatEther(prepared.feeWei)} ${prepared.nativeSymbol}`,
        },
        this.config.approvalTimeoutMs,
      );
      const signed = await this.vault.signTransaction(
        prepared.approved,
        {
          request: {
            kind: "transaction",
            account: prepared.from,
            chainId: prepared.chainId,
            to: prepared.transactionTo,
            value: prepared.transactionValue,
            data: prepared.data,
            feeBound: feeBoundFor(
              prepared.gasLimit,
              prepared.maxFeePerGas,
              prepared.maxPriorityFeePerGas,
            ),
          },
          nonce,
        },
        password,
      );

      const parsed = Transaction.from(signed.raw);
      const mismatch = signedFieldsMismatch(prepared, parsed, nonce);
      if (mismatch) throw new SignedFieldMismatchError(mismatch);
      if (normalizeAddress(parsed.from ?? "") !== normalizeAddress(prepared.from)) {
        throw new SignedFieldMismatchError("from");
      }

      const response = await this.traceRpc("rpc:broadcast", () =>
        provider.broadcastTransaction(signed.raw),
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

  /**
   * Adopt changes the user already approved in Pi (/networks and /wallets):
   * networks.json's activeChainId and wallets.json's selected account. Those
   * files are 0600 user-owned configuration, and the switch/import went
   * through a human approval; adopting them here is honoring that decision -
   * with the same RPC chain verification switchNetwork uses. Called from
   * status(), which the Pi footer polls, so the footer reflects a change
   * within one poll instead of requiring a restart.
   */
  async syncFromDisk(): Promise<void> {
    try {
      const file = loadNetworks(this.config);
      if (file.activeChainId !== this.lastSeenDiskChain) {
        this.lastSeenDiskChain = file.activeChainId;
        if (file.activeChainId !== this.active.chainId) {
          const next = file.networks.find((network) => network.chainId === file.activeChainId);
          if (next) {
            try {
              await this.switchNetwork(next.chainId);
            } catch (error) {
              // The RPC does not serve the configured chain (or is down): stay
              // on the current network and surface why instead of switching
              // blind. The /networks approval already told the user to restart.
              console.error(
                `[pi-wallet] networks.json now activates ${next.name} (chain ${next.chainId}), but switching failed: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }
      // An RPC edit of the ACTIVE chain (e.g. /networks "edit RPC": swapping
      // the default Sepolia endpoint for your own) must reach the live provider
      // too, not only a restart: rebuild against the file's endpoint, with
      // the same wire verification any switch gets.
      const diskActive = file.networks.find((network) => network.chainId === this.active.chainId);
      if (diskActive && diskActive.rpcUrl !== this.active.rpcUrl) {
        try {
          await this.switchNetwork(this.active.chainId);
        } catch (error) {
          console.error(
            `[pi-wallet] the RPC of ${this.active.name} changed on disk to ${redactRpcUrl(diskActive.rpcUrl)}, but adopting it failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } catch {
      // Unreadable config: keep the in-memory network.
    }
    try {
      // /wallets selections reach this server through wallets.json. Adopting
      // the selected address needs no password: it only changes which public
      // account is offered, and any draft approved for the previous account
      // is refused at send time.
      const selected = this.vault.selectedAccount();
      if (selected && selected.address.toLowerCase() !== this.addressValue.toLowerCase()) {
        this.useAccount(selected.address);
      }
    } catch {
      // Unreadable wallets.json: keep the current account.
    }
  }

  private requireProvider(): JsonRpcProvider {
    if (!this.provider) {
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

/** What the user approves for an EIP-7702 upgrade: account, implementation, chain. */
export function setCodeApprovalHash(account: string, implementation: string, chainId: number): string {
  return keccak256(
    solidityPacked(["string", "address", "address", "uint256"], ["eip7702", getAddress(account), getAddress(implementation), BigInt(chainId)]),
  );
}

/** True when `fresh` costs no more than the approved transaction on every fee axis. */
export function withinApprovedFees(fresh: PreparedPayment, approved: PreparedPayment, feeCapWei: bigint): boolean {
  return (
    fresh.gasLimit <= approved.gasLimit &&
    fresh.maxFeePerGas <= approved.maxFeePerGas &&
    (fresh.maxPriorityFeePerGas ?? 0n) <= (approved.maxPriorityFeePerGas ?? 0n) &&
    fresh.feeWei <= approved.feeWei &&
    fresh.feeWei <= feeCapWei
  );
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
