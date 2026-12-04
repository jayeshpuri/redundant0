import {
    Interface,
    JsonRpcProvider,
    SigningKey,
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

import { decodeSetCodeTx, delegatedTo, signAuthorization, signSetCodeTx } from "./agent/eip7702.ts";
import { AccountStore } from "./agent/accounts.ts";
import type { WalletMcpConfig } from "./config.ts";
import { describeHost, nowIso, recordWalletEgress } from "./egress.ts";
import { loadNetworks, NetworksError, redactRpcUrl, type NetworkConfig } from "./networks.ts";
import { FailoverRpcProvider } from "./rpc-failover.ts";
import { rpcCandidates } from "../chains.ts";
import type { KeyUnlocker } from "./unlock.ts";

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
export function paymentIntentHash(to: string, value: bigint, data: string, chainId: number): string {
    return keccak256(
        solidityPacked(["address", "uint256", "bytes", "uint256"], [getAddress(to), value, data, BigInt(chainId)]),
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

/**
 * The public EVM wallet. It holds the signing ADDRESS only: no key is kept in
 * memory. Each signature calls `unlock`, which asks the user for the wallet
 * password they chose (see unlock.ts), decrypts the key for that signature,
 * and lets it go.
 */
/** The lines of the password prompt for a prepared transaction: what is being signed. */
export function signPurpose(prepared: PreparedPayment): string[] {
    const lines =
        prepared.kind === "contract_call"
            ? [
                  `Contract call to ${prepared.transactionTo}`,
                  ...(prepared.transactionValue > 0n
                      ? [`Value: ${formatEther(prepared.transactionValue)} ${prepared.nativeSymbol}`]
                      : []),
              ]
            : [`Send ${prepared.amount} ${prepared.tokenSymbol} to ${prepared.to}`];
    return [
        ...lines,
        `Gas, at most: ${formatEther(prepared.feeWei)} ${prepared.nativeSymbol}`,
        `Approval code: ${prepared.payloadHash}`,
    ];
}

/** Background reconnect: first retry, then doubling up to the cap. */
const RECONNECT_FIRST_MS = 3_000;
const RECONNECT_MAX_MS = 60_000;

export class NormalWallet {
    private readonly config: WalletMcpConfig;
    private readonly unlock: KeyUnlocker;
    private addressValue: string;
    private networks: NetworkConfig[];
    private active: NetworkConfig;
    private provider: FailoverRpcProvider | undefined;
    private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    private connectionError: string | undefined;
    private nextNonce: number | undefined;
    private sendLock: Promise<unknown> = Promise.resolve();
    /** The activeChainId last seen in networks.json. syncFromDisk adopts the
     * file only when this changes, so a tool-driven in-memory switch is never
     * reverted by a status poll. */
    private lastSeenDiskChain: number | undefined;

    private constructor(
        config: WalletMcpConfig,
        account: { address: string; unlock: KeyUnlocker },
        networks: NetworkConfig[],
        active: NetworkConfig,
    ) {
        this.config = config;
        this.unlock = account.unlock;
        this.networks = networks;
        this.active = active;
        this.addressValue = getAddress(account.address);
    }

    static async connect(
        config: WalletMcpConfig,
        account: { address: string; unlock: KeyUnlocker },
        { deferConfiguredRpc = false }: { deferConfiguredRpc?: boolean } = {},
    ): Promise<NormalWallet> {
        const file = loadNetworks(config);
        const active = file.networks.find((network) => network.chainId === file.activeChainId) ?? file.networks[0]!;
        const instance = new NormalWallet(config, account, file.networks, active);
        instance.lastSeenDiskChain = file.activeChainId;
        if (deferConfiguredRpc && active.chainId === config.chainId && active.rpcUrl === config.rpcUrl) {
            // Do not block startup on the RPC that failed setup's check, but do
            // not give up on it either: connect in the background.
            instance.connectionError = "The RPC was unavailable at startup; reconnecting in the background.";
            instance.scheduleReconnect(RECONNECT_FIRST_MS);
            return instance;
        }
        try {
            await instance.switchNetwork(active.chainId);
        } catch (error) {
            instance.connectionError = error instanceof Error ? error.message : String(error);
            instance.scheduleReconnect(RECONNECT_FIRST_MS);
        }
        return instance;
    }

    /**
     * Keep trying to connect while disconnected (a slow Tor circuit or an RPC
     * outage at startup used to leave the wallet disconnected for the whole
     * session). Backs off to RECONNECT_MAX_MS; stops once connected.
     */
    private scheduleReconnect(delayMs: number): void {
        if (this.reconnectTimer || this.provider) return;
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = undefined;
            if (this.provider) return;
            this.switchNetwork(this.active.chainId).then(
                () => console.error(`[pi-wallet] connected to ${this.active.name} after a startup RPC failure`),
                (error: unknown) => {
                    this.connectionError = `${error instanceof Error ? error.message : String(error)} (retrying)`;
                    this.scheduleReconnect(Math.min(delayMs * 2, RECONNECT_MAX_MS));
                },
            );
        }, delayMs);
        this.reconnectTimer.unref?.();
    }

    /** Stop background reconnects (server shutdown, tests). */
    close(): void {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        this.provider?.destroy();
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
        const balance = await this.traceRpc("rpc:getBalance", () => this.provider!.getBalance(this.addressValue));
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

        // Every candidate URL is checked to serve this chain before it is used;
        // the team endpoints back each other up, a user's own RPC does not
        // silently fall back to ours (rpcCandidates).
        const provider = new FailoverRpcProvider(rpcCandidates(network.chainId, network.rpcUrl), network.chainId, {
            onSwitch: (from, to, reason) =>
                console.error(`[pi-wallet] ${network.name} RPC: ${from} failed (${reason}); using ${to}`),
        });
        try {
            await this.traceRpcOn(describeHost(network.rpcUrl), "rpc:getNetwork", () => provider.verify());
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
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        return network;
    }

    /** Switch the signing account (wallet_account_select). Keeps the network; no key is read. */
    useAccount(address: string): string {
        this.addressValue = getAddress(address);
        this.nextNonce = undefined;
        return this.addressValue;
    }

    /**
     * The key of the signing account for ONE signature: asks the user for the
     * wallet password (unlock.ts) and checks the key really is this account's.
     */
    private async signingKey(purpose: string[]): Promise<string> {
        const address = this.addressValue;
        const key = await this.unlock(address, purpose);
        if (new Wallet(key).address !== address) throw new SignedFieldMismatchError("from");
        return key;
    }

    /** Read-only RPC access for balances, simulation and decoding helpers. */
    readProvider(): JsonRpcProvider {
        return this.requireProvider();
    }

    async signMessage(message: string | Uint8Array, purpose: string[] = ["Sign a message"]): Promise<string> {
        this.requireProvider();
        return new Wallet(await this.signingKey(purpose)).signMessage(message);
    }

    async signTypedData(
        domain: Record<string, unknown>,
        types: Record<string, Array<{ name: string; type: string }>>,
        message: Record<string, unknown>,
        purpose: string[] = ["Sign typed data (EIP-712)"],
    ): Promise<string> {
        this.requireProvider();
        // A domain without a chainId could be replayed on any chain.
        const raw = domain.chainId;
        if (raw === undefined || raw === null) {
            throw new Error("typed data has no chainId: refused, it could be replayed on another chain");
        }
        if (BigInt(raw as never) !== BigInt(this.active.chainId)) {
            throw new Error(`typed data is for chain ${String(raw)}, but the active chain is ${this.active.chainId}`);
        }
        const { EIP712Domain: _domain, ...rest } = types;
        return new Wallet(await this.signingKey(purpose)).signTypedData(domain as never, rest, message);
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
        return {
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
    async setCode(implementation: string, approvedHash: string): Promise<string> {
        return this.exclusive(() => this.setCodeNow(implementation, approvedHash));
    }

    private async setCodeNow(implementation: string, approvedHash: string): Promise<string> {
        const provider = this.requireProvider();
        const target = getAddress(implementation);
        if (approvedHash !== setCodeApprovalHash(this.addressValue, target, this.active.chainId)) {
            throw new SignedFieldMismatchError("setCode");
        }
        const chainId = BigInt(this.active.chainId); // never 0: a chainId-0 authorization is valid on every chain
        const nonce = BigInt(await provider.getTransactionCount(this.addressValue, "pending"));
        const feeData = await provider.getFeeData();
        const maxFeePerGas = feeData.maxFeePerGas ?? feeData.gasPrice;
        if (!maxFeePerGas) throw new Error("RPC returned no usable gas price");
        const key = new SigningKey(
            await this.signingKey([
                "EIP-7702: change the code of your account",
                `Delegate to: ${target}`,
                `Approval code: ${approvedHash}`,
            ]),
        );
        // The sender is also the authority, so the authorization uses nonce + 1.
        const authorization = signAuthorization(key, chainId, target, nonce + 1n);
        const { raw, hash } = signSetCodeTx(key, {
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

        const amount = normalizeAmount(request.amount, request.tokenSymbol, this.active.nativeSymbol, request.kind);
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

        const nativeBalance = await this.traceRpc("rpc:getBalance", () => provider.getBalance(this.addressValue));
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
        };
    }

    /**
     * Simulate, sign, prove the signed fields still equal the approved draft,
     * then broadcast. The equality check is the TOCTOU kill: any drift aborts
     * before the transaction can reach the chain.
     */
    async sendApproved(prepared: PreparedPayment, beforeBroadcast?: (hash: string) => void): Promise<string> {
        return this.exclusive(() => this.sendApprovedNow(prepared, beforeBroadcast));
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

    private async sendApprovedNow(
        prepared: PreparedPayment,
        beforeBroadcast?: (hash: string) => void,
    ): Promise<string> {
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

        // Checks passed: now the user confirms with the wallet password.
        const wallet = new Wallet(await this.signingKey(signPurpose(prepared)), provider);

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
            if (normalizeAddress(parsed.from ?? "") !== normalizeAddress(prepared.from)) {
                throw new SignedFieldMismatchError("from");
            }

            beforeBroadcast?.(parsed.hash!);
            const response = await this.traceRpc("rpc:broadcast", () => provider.broadcastTransaction(signed));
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
            const selected = new AccountStore(this.config).selected();
            if (selected && selected.address.toLowerCase() !== this.addressValue.toLowerCase()) {
                this.useAccount(selected.address);
            }
        } catch {
            // Unreadable wallets.json: keep the current account.
        }
    }

    private requireProvider(): JsonRpcProvider {
        if (!this.provider) {
            this.scheduleReconnect(RECONNECT_FIRST_MS);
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
        return this.traceRpcOn(describeHost(this.provider?.activeUrl ?? this.active.rpcUrl), purpose, run);
    }

    private async traceRpcOn<T>(host: string, purpose: string, run: () => Promise<T>): Promise<T> {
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
        solidityPacked(
            ["string", "address", "address", "uint256"],
            ["eip7702", getAddress(account), getAddress(implementation), BigInt(chainId)],
        ),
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
