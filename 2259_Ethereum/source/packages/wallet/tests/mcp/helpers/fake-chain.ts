/**
 * An in-process fake EVM JSON-RPC node for offline tests (no Anvil, no
 * network). It keeps ETH and ERC-20 balances, nonces, blocks, transactions and
 * receipts in memory, and executes exactly what the wallet sends:
 * - plain ETH transfers;
 * - ERC-20 `transfer` / `approve` / `transferFrom` / `transferWithAuthorization`
 *   on tokens registered with `addToken` (balances, allowances, Transfer logs).
 * - contract creation: the new address gets the init code as its code (so
 *   `getCode` is non-empty), nothing runs.
 * Other contract calls succeed without effect unless a handler is registered
 * with `onCall` (eth_call) or `onSend` (mined transactions). It is not an EVM:
 * suites that need real contract execution run against live Sepolia
 * (packages/wallet/tests/sepolia, `npm run test:sepolia`).
 *
 * Default chain: Sepolia (11155111). Every request path and query is accepted,
 * so a URL can carry synthetic credential markers.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
    AbiCoder,
    Interface,
    Transaction,
    TypedDataEncoder,
    ZeroAddress,
    getAddress,
    getCreateAddress,
    id,
    keccak256,
    toBeHex,
    zeroPadValue,
} from "ethers";

export const SEPOLIA = 11155111;

/** Well-known throwaway test keys (the public Hardhat/Foundry test mnemonic). Test funds only. */
export const TEST_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
export const TEST_KEY_1 = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
export const TEST_ADDR_0 = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
export const TEST_ADDR_1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
export const TEST_ADDR_2 = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
export const TEST_ADDR_3 = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

const ERC20 = new Interface([
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function version() view returns (string)",
    "function DOMAIN_SEPARATOR() view returns (bytes32)",
    "function totalSupply() view returns (uint256)",
    "function balanceOf(address) view returns (uint256)",
    "function allowance(address,address) view returns (uint256)",
    "function authorizationState(address,bytes32) view returns (bool)",
    "function transfer(address,uint256) returns (bool)",
    "function approve(address,uint256) returns (bool)",
    "function transferFrom(address,address,uint256) returns (bool)",
    "function transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
]);
const TRANSFER_TOPIC = id("Transfer(address,address,uint256)");
const APPROVAL_TOPIC = id("Approval(address,address,uint256)");
const BASE_FEE = 1_000_000_000n; // 1 gwei
const TIP = 1_000_000_000n;
const TOKEN_CODE = "0x6080604052348015600f57600080fd5b50"; // any non-empty code

export interface FakeToken {
    address: string;
    name: string;
    symbol: string;
    decimals: number;
    version: string;
    balances: Map<string, bigint>;
    allowances: Map<string, bigint>;
    usedAuthorizations: Set<string>;
}

export interface MinedTx {
    hash: string;
    from: string;
    to: string | null;
    value: bigint;
    data: string;
    nonce: number;
    gasLimit: bigint;
    chainId: bigint;
    type: number;
    maxFeePerGas: bigint | null;
    maxPriorityFeePerGas: bigint | null;
    gasPrice: bigint | null;
    signature: { r: string; s: string; v: number; yParity: number };
    blockNumber: number;
    status: 0 | 1;
    gasUsed: bigint;
    effectiveGasPrice: bigint;
    logs: Array<{ address: string; topics: string[]; data: string }>;
    contractAddress: string | null;
}

export interface CallRequest {
    from?: string;
    to?: string;
    data: string;
    value: bigint;
}

export interface FakeChain {
    url: string;
    chainId: number;
    /** Every JSON-RPC method asked, in order. */
    methods: string[];
    /** Mined transactions, in order. */
    txs: MinedTx[];
    balance(address: string): bigint;
    setBalance(address: string, wei: bigint): void;
    setCode(address: string, code: string): void;
    addToken(token: { address: string; symbol: string; decimals: number; name?: string; version?: string }): FakeToken;
    tokenBalance(token: string, holder: string): bigint;
    setTokenBalance(token: string, holder: string, amount: bigint): void;
    /** eth_call handler: return hex data to answer, or undefined to fall through. */
    onCall(handler: (call: CallRequest) => string | undefined): void;
    /** Mined-transaction handler for unknown contracts: return logs, or throw to revert. */
    onSend(handler: (tx: MinedTx) => MinedTx["logs"] | undefined): void;
    /** Make the next eth_sendRawTransaction fail with this JSON-RPC error message. */
    failNextSend(message: string): void;
    /** Advance the chain's clock (block timestamps). */
    increaseTime(seconds: number): void;
    close(): Promise<void>;
}

export interface FakeChainOptions {
    chainId?: number;
    /** Initial ETH balances (wei). */
    accounts?: Record<string, bigint>;
    /** web3_clientVersion answer. */
    client?: string;
}

const key = (address: string) => address.toLowerCase();
const hex = (value: bigint | number) => toBeHex(value);
const word = (address: string) => zeroPadValue(address, 32);

class RpcError extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
    }
}

export async function startFakeChain(options: FakeChainOptions = {}): Promise<FakeChain> {
    const chainId = options.chainId ?? SEPOLIA;
    const balances = new Map<string, bigint>();
    const nonces = new Map<string, number>();
    const codes = new Map<string, string>();
    const tokens = new Map<string, FakeToken>();
    const txs: MinedTx[] = [];
    const byHash = new Map<string, MinedTx>();
    const methods: string[] = [];
    const callHandlers: Array<(call: CallRequest) => string | undefined> = [];
    const sendHandlers: Array<(tx: MinedTx) => MinedTx["logs"] | undefined> = [];
    let pendingFailure: string | undefined;
    let blockNumber = 1;
    let clock = Math.floor(Date.now() / 1000);
    const blockTimes = new Map<number, number>([
        [0, clock - 12],
        [1, clock],
    ]);
    for (const [address, wei] of Object.entries(options.accounts ?? {})) balances.set(key(address), wei);

    const blockHash = (n: number) =>
        keccak256(AbiCoder.defaultAbiCoder().encode(["string", "uint256", "uint256"], ["fake-block", chainId, n]));
    const block = (n: number, full: boolean) => {
        if (n < 0 || n > blockNumber) return null;
        const mined = txs.filter((tx) => tx.blockNumber === n);
        return {
            hash: blockHash(n),
            parentHash: n === 0 ? `0x${"0".repeat(64)}` : blockHash(n - 1),
            number: hex(n),
            timestamp: hex(blockTimes.get(n) ?? clock),
            nonce: "0x0000000000000000",
            difficulty: "0x0",
            gasLimit: hex(30_000_000),
            gasUsed: hex(mined.reduce((sum, tx) => sum + tx.gasUsed, 0n)),
            miner: ZeroAddress,
            extraData: "0x",
            baseFeePerGas: hex(BASE_FEE),
            transactions: full ? mined.map(txJson) : mined.map((tx) => tx.hash),
        };
    };
    const blockTag = (tag: unknown): number => {
        if (tag === undefined || tag === "latest" || tag === "pending" || tag === "safe" || tag === "finalized")
            return blockNumber;
        if (tag === "earliest") return 0;
        return Number(BigInt(String(tag)));
    };
    function txJson(tx: MinedTx) {
        return {
            hash: tx.hash,
            type: hex(tx.type),
            from: tx.from,
            to: tx.to,
            value: hex(tx.value),
            input: tx.data,
            nonce: hex(tx.nonce),
            gas: hex(tx.gasLimit),
            gasPrice: hex(tx.effectiveGasPrice),
            maxFeePerGas: tx.maxFeePerGas === null ? undefined : hex(tx.maxFeePerGas),
            maxPriorityFeePerGas: tx.maxPriorityFeePerGas === null ? undefined : hex(tx.maxPriorityFeePerGas),
            chainId: hex(tx.chainId),
            accessList: tx.type >= 1 ? [] : undefined,
            r: tx.signature.r,
            s: tx.signature.s,
            v: hex(tx.signature.v),
            yParity: tx.type >= 1 ? hex(tx.signature.yParity) : undefined,
            blockHash: blockHash(tx.blockNumber),
            blockNumber: hex(tx.blockNumber),
            transactionIndex: "0x0",
        };
    }
    const receiptJson = (tx: MinedTx) => ({
        transactionHash: tx.hash,
        transactionIndex: "0x0",
        blockHash: blockHash(tx.blockNumber),
        blockNumber: hex(tx.blockNumber),
        from: tx.from,
        to: tx.to,
        contractAddress: tx.contractAddress,
        cumulativeGasUsed: hex(tx.gasUsed),
        gasUsed: hex(tx.gasUsed),
        effectiveGasPrice: hex(tx.effectiveGasPrice),
        logsBloom: `0x${"0".repeat(512)}`,
        type: hex(tx.type),
        status: hex(tx.status),
        logs: tx.logs.map((log, index) => ({
            ...log,
            logIndex: hex(index),
            transactionIndex: "0x0",
            transactionHash: tx.hash,
            blockHash: blockHash(tx.blockNumber),
            blockNumber: hex(tx.blockNumber),
            removed: false,
        })),
    });

    const balance = (address: string) => balances.get(key(address)) ?? 0n;
    const tokenOf = (address: string | undefined | null) => (address ? tokens.get(key(address)) : undefined);
    const tokenBalance = (token: FakeToken, holder: string) => token.balances.get(key(holder)) ?? 0n;
    const moveToken = (token: FakeToken, from: string, to: string, amount: bigint) => {
        const have = tokenBalance(token, from);
        if (have < amount) throw new RpcError(3, "execution reverted: ERC20: transfer amount exceeds balance");
        token.balances.set(key(from), have - amount);
        token.balances.set(key(to), tokenBalance(token, to) + amount);
        return {
            address: token.address,
            topics: [TRANSFER_TOPIC, word(from), word(to)],
            data: zeroPadValue(hex(amount), 32),
        };
    };

    /** Token state changes for `data` sent by `from`; throws RpcError to revert. */
    function tokenEffect(token: FakeToken, from: string, data: string): MinedTx["logs"] {
        const parsed = ERC20.parseTransaction({ data });
        if (!parsed) return [];
        switch (parsed.name) {
            case "transfer":
                return [moveToken(token, from, parsed.args[0] as string, parsed.args[1] as bigint)];
            case "approve": {
                token.allowances.set(`${key(from)}:${key(parsed.args[0] as string)}`, parsed.args[1] as bigint);
                return [
                    {
                        address: token.address,
                        topics: [APPROVAL_TOPIC, word(from), word(parsed.args[0] as string)],
                        data: zeroPadValue(hex(parsed.args[1] as bigint), 32),
                    },
                ];
            }
            case "transferFrom": {
                const [owner, to, amount] = parsed.args as unknown as [string, string, bigint];
                const slot = `${key(owner)}:${key(from)}`;
                const allowed = token.allowances.get(slot) ?? 0n;
                if (allowed < amount) throw new RpcError(3, "execution reverted: ERC20: insufficient allowance");
                token.allowances.set(slot, allowed - amount);
                return [moveToken(token, owner, to, amount)];
            }
            case "transferWithAuthorization": {
                const [owner, to, amount, , , nonce] = parsed.args as unknown as [
                    string,
                    string,
                    bigint,
                    bigint,
                    bigint,
                    string,
                ];
                const used = `${key(owner)}:${String(nonce).toLowerCase()}`;
                if (token.usedAuthorizations.has(used))
                    throw new RpcError(3, "execution reverted: FiatTokenV2: authorization is used or canceled");
                token.usedAuthorizations.add(used);
                return [moveToken(token, owner, to, amount)];
            }
            default:
                return [];
        }
    }

    function tokenView(token: FakeToken, data: string): string | undefined {
        let parsed;
        try {
            parsed = ERC20.parseTransaction({ data });
        } catch {
            return undefined;
        }
        if (!parsed) return undefined;
        const encode = (value: unknown) => ERC20.encodeFunctionResult(parsed.fragment, [value]);
        switch (parsed.name) {
            case "name":
                return encode(token.name);
            case "symbol":
                return encode(token.symbol);
            case "decimals":
                return encode(token.decimals);
            case "version":
                return encode(token.version);
            case "DOMAIN_SEPARATOR":
                return encode(
                    TypedDataEncoder.hashDomain({
                        name: token.name,
                        version: token.version,
                        chainId,
                        verifyingContract: token.address,
                    }),
                );
            case "totalSupply":
                return encode([...token.balances.values()].reduce((sum, value) => sum + value, 0n));
            case "balanceOf":
                return encode(tokenBalance(token, parsed.args[0] as string));
            case "allowance":
                return encode(
                    token.allowances.get(`${key(parsed.args[0] as string)}:${key(parsed.args[1] as string)}`) ?? 0n,
                );
            case "authorizationState":
                return encode(
                    token.usedAuthorizations.has(
                        `${key(parsed.args[0] as string)}:${String(parsed.args[1]).toLowerCase()}`,
                    ),
                );
            default:
                return undefined;
        }
    }

    function ethCall(raw: Record<string, string | undefined>): string {
        const call: CallRequest = {
            from: raw.from,
            to: raw.to,
            data: raw.data ?? raw.input ?? "0x",
            value: BigInt(raw.value ?? 0),
        };
        for (const handler of callHandlers) {
            const answer = handler(call);
            if (answer !== undefined) return answer;
        }
        const token = tokenOf(call.to);
        if (token) {
            const view = tokenView(token, call.data);
            if (view !== undefined) return view;
            // Simulate a state-changing token call against a copy of the state.
            const snapshot = new Map(token.balances);
            const allowances = new Map(token.allowances);
            const used = new Set(token.usedAuthorizations);
            try {
                if (call.from) tokenEffect(token, call.from, call.data);
                return AbiCoder.defaultAbiCoder().encode(["bool"], [true]);
            } finally {
                token.balances = snapshot;
                token.allowances = allowances;
                token.usedAuthorizations = used;
            }
        }
        if (call.from && call.value > balance(call.from)) throw new RpcError(-32000, "insufficient funds for transfer");
        return "0x";
    }

    function sendRaw(rawTx: string): string {
        if (pendingFailure) {
            const message = pendingFailure;
            pendingFailure = undefined;
            throw new RpcError(-32000, message);
        }
        const tx = Transaction.from(rawTx);
        if (!tx.from || !tx.signature) throw new RpcError(-32000, "transaction is not signed");
        if (tx.chainId !== BigInt(chainId))
            throw new RpcError(-32000, `invalid chain id ${tx.chainId} (this chain is ${chainId})`);
        const expected = nonces.get(key(tx.from)) ?? 0;
        if (tx.nonce < expected)
            throw new RpcError(-32003, `nonce too low: next nonce ${expected}, tx nonce ${tx.nonce}`);
        if (tx.nonce > expected)
            throw new RpcError(-32003, `nonce too high: next nonce ${expected}, tx nonce ${tx.nonce}`);
        const effectiveGasPrice =
            tx.type === 2
                ? tx.maxFeePerGas! < BASE_FEE + tx.maxPriorityFeePerGas!
                    ? tx.maxFeePerGas!
                    : BASE_FEE + tx.maxPriorityFeePerGas!
                : (tx.gasPrice ?? BASE_FEE);
        const gasUsed =
            tx.data === "0x"
                ? 21_000n
                : !tx.to
                  ? tx.gasLimit < 1_000_000n
                      ? tx.gasLimit
                      : 1_000_000n
                  : tx.gasLimit < 60_000n
                    ? tx.gasLimit
                    : 60_000n;
        const fee = gasUsed * effectiveGasPrice;
        if (balance(tx.from) < tx.value + tx.gasLimit * effectiveGasPrice) {
            throw new RpcError(-32003, "insufficient funds for gas * price + value");
        }
        const mined: MinedTx = {
            hash: tx.hash!,
            from: getAddress(tx.from),
            to: tx.to ? getAddress(tx.to) : null,
            value: tx.value,
            data: tx.data,
            nonce: tx.nonce,
            gasLimit: tx.gasLimit,
            chainId: tx.chainId,
            type: tx.type ?? 0,
            maxFeePerGas: tx.maxFeePerGas,
            maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
            gasPrice: tx.gasPrice,
            signature: { r: tx.signature.r, s: tx.signature.s, v: tx.signature.v, yParity: tx.signature.yParity },
            blockNumber: blockNumber + 1,
            status: 1,
            gasUsed,
            effectiveGasPrice,
            logs: [],
            contractAddress: null,
        };
        // Nonce and gas are spent even when the call reverts.
        nonces.set(key(tx.from), expected + 1);
        balances.set(key(tx.from), balance(tx.from) - fee);
        try {
            const token = tokenOf(tx.to);
            if (!tx.to) {
                mined.contractAddress = getCreateAddress({ from: tx.from, nonce: tx.nonce });
                codes.set(key(mined.contractAddress), tx.data === "0x" ? TOKEN_CODE : tx.data);
            } else if (token && tx.data !== "0x") {
                mined.logs = tokenEffect(token, tx.from, tx.data);
            } else if (tx.to && tx.data !== "0x") {
                for (const handler of sendHandlers) {
                    const logs = handler(mined);
                    if (logs) {
                        mined.logs = logs;
                        break;
                    }
                }
            }
            if (tx.value > 0n && tx.to) {
                balances.set(key(tx.from), balance(tx.from) - tx.value);
                balances.set(key(tx.to), balance(tx.to) + tx.value);
            }
        } catch {
            mined.status = 0;
            mined.logs = [];
        }
        blockNumber += 1;
        clock += 12;
        blockTimes.set(blockNumber, clock);
        txs.push(mined);
        byHash.set(mined.hash.toLowerCase(), mined);
        return mined.hash;
    }

    function answer(method: string, params: unknown[]): unknown {
        switch (method) {
            case "eth_chainId":
                return hex(chainId);
            case "net_version":
                return String(chainId);
            case "web3_clientVersion":
                return options.client ?? "FakeChain/v1.0.0";
            case "eth_blockNumber":
                return hex(blockNumber);
            case "eth_syncing":
                return false;
            case "eth_accounts":
                return [];
            case "eth_gasPrice":
                return hex(BASE_FEE + TIP);
            case "eth_maxPriorityFeePerGas":
                return hex(TIP);
            case "eth_feeHistory": {
                const count = Math.max(1, Number(BigInt(String(params[0] ?? 1))));
                return {
                    oldestBlock: hex(Math.max(0, blockNumber - count + 1)),
                    baseFeePerGas: Array.from({ length: count + 1 }, () => hex(BASE_FEE)),
                    gasUsedRatio: Array.from({ length: count }, () => 0.5),
                    reward: Array.from({ length: count }, () => ((params[2] as unknown[]) ?? []).map(() => hex(TIP))),
                };
            }
            case "eth_getBalance":
                return hex(balance(String(params[0])));
            case "eth_getTransactionCount":
                return hex(nonces.get(key(String(params[0]))) ?? 0);
            case "eth_getCode": {
                const address = key(String(params[0]));
                return codes.get(address) ?? (tokens.has(address) ? TOKEN_CODE : "0x");
            }
            case "eth_getStorageAt":
                return `0x${"0".repeat(64)}`;
            case "eth_estimateGas": {
                const raw = (params[0] ?? {}) as Record<string, string | undefined>;
                ethCall(raw); // reverts estimate like a node would
                const data = raw.data ?? raw.input ?? "0x";
                return hex(data === "0x" ? 21_000 : !raw.to ? 1_000_000 : 60_000);
            }
            case "eth_call":
                return ethCall((params[0] ?? {}) as Record<string, string | undefined>);
            case "eth_sendRawTransaction":
                return sendRaw(String(params[0]));
            case "eth_getTransactionByHash": {
                const tx = byHash.get(String(params[0]).toLowerCase());
                return tx ? txJson(tx) : null;
            }
            case "eth_getTransactionReceipt": {
                const tx = byHash.get(String(params[0]).toLowerCase());
                return tx ? receiptJson(tx) : null;
            }
            case "eth_getBlockByNumber":
                return block(blockTag(params[0]), Boolean(params[1]));
            case "eth_getBlockByHash": {
                for (let n = 0; n <= blockNumber; n++)
                    if (blockHash(n) === params[0]) return block(n, Boolean(params[1]));
                return null;
            }
            case "eth_getLogs": {
                const filter = (params[0] ?? {}) as { address?: string | string[]; topics?: Array<string | null> };
                const addresses = filter.address ? [filter.address].flat().map(key) : undefined;
                const out = [];
                for (const tx of txs) {
                    for (const [index, log] of tx.logs.entries()) {
                        if (addresses && !addresses.includes(key(log.address))) continue;
                        if (filter.topics?.[0] && filter.topics[0] !== log.topics[0]) continue;
                        out.push({
                            ...log,
                            logIndex: hex(index),
                            transactionHash: tx.hash,
                            transactionIndex: "0x0",
                            blockHash: blockHash(tx.blockNumber),
                            blockNumber: hex(tx.blockNumber),
                            removed: false,
                        });
                    }
                }
                return out;
            }
            default:
                throw new RpcError(-32601, `method not found: ${method}`);
        }
    }

    const reply = (request: { id?: unknown; method?: string; params?: unknown[] }) => {
        const method = String(request.method);
        methods.push(method);
        try {
            return { jsonrpc: "2.0", id: request.id, result: answer(method, request.params ?? []) };
        } catch (error) {
            if (error instanceof RpcError) {
                return {
                    jsonrpc: "2.0",
                    id: request.id,
                    error: { code: error.code, message: error.message, ...(error.code === 3 ? { data: "0x" } : {}) },
                };
            }
            return {
                jsonrpc: "2.0",
                id: request.id,
                error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
            };
        }
    };
    const server: Server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
            let parsed: unknown;
            try {
                parsed = JSON.parse(body);
            } catch {
                res.writeHead(400).end();
                return;
            }
            const out = Array.isArray(parsed) ? parsed.map(reply) : reply(parsed as { id?: unknown; method?: string });
            res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    return {
        url: `http://127.0.0.1:${port}`,
        chainId,
        methods,
        txs,
        balance,
        setBalance: (address, wei) => void balances.set(key(address), wei),
        setCode: (address, code) => void codes.set(key(address), code),
        addToken: ({ address, symbol, decimals, name, version }) => {
            const token: FakeToken = {
                address: getAddress(address),
                symbol,
                decimals,
                name: name ?? symbol,
                version: version ?? "2",
                balances: new Map(),
                allowances: new Map(),
                usedAuthorizations: new Set(),
            };
            tokens.set(key(address), token);
            return token;
        },
        tokenBalance: (token, holder) => {
            const entry = tokenOf(token);
            return entry ? tokenBalance(entry, holder) : 0n;
        },
        setTokenBalance: (token, holder, amount) => {
            const entry = tokenOf(token);
            if (!entry) throw new Error(`unknown token ${token}; addToken first`);
            entry.balances.set(key(holder), amount);
        },
        onCall: (handler) => void callHandlers.push(handler),
        onSend: (handler) => void sendHandlers.push(handler),
        failNextSend: (message) => void (pendingFailure = message),
        increaseTime: (seconds) => void (clock += seconds),
        close: () =>
            new Promise<void>((resolve) => {
                server.closeAllConnections?.();
                server.close(() => resolve());
            }),
    };
}

/** Sepolia's Circle USDC, the token the wallet pins (packages/wallet/src/mcp/catalogs.ts). */
export const SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";

/** A fake chain where the four test accounts hold 10,000 ETH each. */
export function startFundedChain(
    chainId = SEPOLIA,
    options: Omit<FakeChainOptions, "chainId" | "accounts"> = {},
): Promise<FakeChain> {
    const accounts: Record<string, bigint> = {};
    for (const address of [TEST_ADDR_0, TEST_ADDR_1, TEST_ADDR_2, TEST_ADDR_3])
        accounts[address] = 10_000n * 10n ** 18n;
    return startFakeChain({ ...options, chainId, accounts });
}
