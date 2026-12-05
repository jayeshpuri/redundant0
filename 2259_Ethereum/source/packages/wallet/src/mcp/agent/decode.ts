/**
 * Calldata and typed-data decoding (MetaMask `mm decode` equivalent).
 *
 * Decodes against a fixed set of well-known ABIs. Nothing is fetched from the
 * network: an unknown selector stays unknown and is treated as a risk.
 */
import { Interface, MaxUint256, getAddress, type Result } from "ethers";

export type DecodeRisk =
    | "unlimited_approval"
    | "token_approval"
    | "set_approval_for_all"
    | "permit_signature"
    | "transfer_authorization"
    | "delegation"
    | "batch_call"
    | "unknown_selector";

export interface DecodedCall {
    selector: string;
    known: boolean;
    /** e.g. "ERC20.approve" */
    name?: string;
    signature?: string;
    args?: Record<string, string | string[]>;
    risks: DecodeRisk[];
    /** For approve/permit: who gets the allowance. */
    spender?: string;
    /** For ERC-20 transfers: recipient and amount. */
    transfer?: { to: string; amount: string };
    /** Calls nested in batches (ERC-7821 execute, multicall). */
    inner?: DecodedCall[];
    summary: string;
}

const ABIS: Record<string, string[]> = {
    ERC20: [
        "function transfer(address to, uint256 amount) returns (bool)",
        "function approve(address spender, uint256 amount) returns (bool)",
        "function transferFrom(address from, address to, uint256 amount) returns (bool)",
        "function increaseAllowance(address spender, uint256 addedValue) returns (bool)",
        "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
        "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
    ],
    ERC721: [
        "function safeTransferFrom(address from, address to, uint256 tokenId)",
        "function setApprovalForAll(address operator, bool approved)",
    ],
    ERC1155: ["function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)"],
    WETH: ["function deposit() payable", "function withdraw(uint256 wad)"],
    Governance: ["function delegate(address delegatee)"],
    Permit2: ["function approve(address token, address spender, uint160 amount, uint48 expiration)"],
    UniswapV2Router: [
        "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
        "function swapExactETHForTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
        "function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
        "function addLiquidity(address tokenA, address tokenB, uint256 amountADesired, uint256 amountBDesired, uint256 amountAMin, uint256 amountBMin, address to, uint256 deadline) returns (uint256 amountA, uint256 amountB, uint256 liquidity)",
    ],
    // SwapRouter (v1, deadline in the struct) and SwapRouter02 (no deadline in the
    // struct; deadline via multicall(deadline, data)): same names, different selectors.
    UniswapV3Router: [
        "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
        "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
        "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
        "function multicall(bytes[] data) payable returns (bytes[] results)",
        "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
    ],
    ERC4626: [
        "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
        "function withdraw(uint256 assets, address receiver, address owner) returns (uint256 shares)",
        "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
    ],
    ERC7821: ["function execute(bytes32 mode, bytes executionData) payable"],
    DelegationManager: [
        "function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)",
        "function disableDelegation((address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature) delegation)",
        "function enableDelegation((address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature) delegation)",
    ],
    Multicall3: [
        "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)",
    ],
};

interface Entry {
    contract: string;
    iface: Interface;
}

const BY_SELECTOR = new Map<string, Entry[]>();
for (const [contract, fragments] of Object.entries(ABIS)) {
    const iface = new Interface(fragments);
    iface.forEachFunction((fn) => {
        const list = BY_SELECTOR.get(fn.selector) ?? [];
        list.push({ contract, iface });
        BY_SELECTOR.set(fn.selector, list);
    });
}

function stringify(value: unknown): string | string[] {
    if (Array.isArray(value)) return value.map((item) => String(stringify(item)));
    if (typeof value === "bigint") return value.toString();
    if (value && typeof value === "object" && "toArray" in (value as Result)) {
        return JSON.stringify((value as Result).toArray(), (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    }
    return String(value);
}

function argsOf(result: Result, names: string[]): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    names.forEach((name, index) => {
        out[name || `arg${index}`] = stringify(result[index]);
    });
    return out;
}

/** Decode one call. `depth` bounds recursion into batches. */
export function decodeCalldata(data: string, depth = 0): DecodedCall {
    const hex = (data ?? "0x").toLowerCase();
    if (hex === "0x" || hex.length < 10) {
        return {
            selector: "0x",
            known: true,
            name: "native_transfer",
            risks: [],
            summary: "Plain value transfer (no calldata)",
        };
    }
    const selector = hex.slice(0, 10);
    const candidates = BY_SELECTOR.get(selector) ?? [];
    for (const { contract, iface } of candidates) {
        let parsed;
        try {
            parsed = iface.parseTransaction({ data: hex });
        } catch {
            continue;
        }
        if (!parsed) continue;
        const name = `${contract}.${parsed.name}`;
        const names = parsed.fragment.inputs.map((input) => input.name);
        const decoded: DecodedCall = {
            selector,
            known: true,
            name,
            signature: parsed.signature,
            args: argsOf(parsed.args, names),
            risks: [],
            summary: name,
        };
        annotate(decoded, parsed.name, parsed.args, depth);
        return decoded;
    }
    return {
        selector,
        known: false,
        risks: ["unknown_selector"],
        summary: `Unknown function ${selector}; the wallet cannot say what it does`,
    };
}

function annotate(decoded: DecodedCall, fn: string, args: Result, depth: number) {
    const contract = decoded.name!.split(".")[0];
    if (contract === "ERC20" && fn === "approve") {
        decoded.spender = getAddress(args[0]);
        decoded.risks.push("token_approval");
        if ((args[1] as bigint) === MaxUint256) decoded.risks.push("unlimited_approval");
        decoded.summary = `Approve ${decoded.spender} to spend ${(args[1] as bigint) === MaxUint256 ? "UNLIMITED" : args[1].toString()} base units`;
    } else if (contract === "ERC20" && fn === "increaseAllowance") {
        decoded.spender = getAddress(args[0]);
        decoded.risks.push("token_approval");
        decoded.summary = `Increase allowance of ${decoded.spender} by ${args[1].toString()}`;
    } else if (contract === "Permit2" && fn === "approve") {
        decoded.spender = getAddress(args[1]);
        decoded.risks.push("token_approval");
        if ((args[2] as bigint) === (1n << 160n) - 1n) decoded.risks.push("unlimited_approval");
        decoded.summary = `Permit2 approval of ${args[0]} for ${decoded.spender}`;
    } else if (contract === "ERC20" && fn === "permit") {
        decoded.spender = getAddress(args[1]);
        decoded.risks.push("permit_signature", "token_approval");
        decoded.summary = `Submit a permit giving ${decoded.spender} ${args[2].toString()}`;
    } else if (contract === "ERC20" && fn === "transfer") {
        decoded.transfer = { to: getAddress(args[0]), amount: args[1].toString() };
        decoded.summary = `Transfer ${args[1].toString()} base units to ${decoded.transfer.to}`;
    } else if (contract === "ERC20" && fn === "transferWithAuthorization") {
        decoded.risks.push("transfer_authorization");
        decoded.transfer = { to: getAddress(args[1]), amount: args[2].toString() };
        decoded.summary = `Settle an EIP-3009 authorization: ${args[2].toString()} to ${decoded.transfer.to}`;
    } else if (contract === "ERC721" && fn === "setApprovalForAll") {
        decoded.spender = getAddress(args[0]);
        if (args[1] === true) decoded.risks.push("set_approval_for_all");
        decoded.summary = `${args[1] ? "Grant" : "Revoke"} ${decoded.spender} control of ALL tokens in this collection`;
    } else if (contract === "Governance") {
        decoded.risks.push("delegation");
        decoded.summary = `Delegate voting power to ${getAddress(args[0])}`;
    } else if (contract === "DelegationManager") {
        decoded.risks.push("delegation");
        decoded.summary = `Delegation framework: ${fn}`;
    } else if (contract === "UniswapV2Router") {
        decoded.summary = `Swap via router: ${fn} (path ${stringify(args[fn === "swapExactETHForTokens" ? 1 : 2])})`;
    } else if (contract === "UniswapV3Router" && fn === "exactInput") {
        const params = args[0] as Result;
        const fields = [...params];
        decoded.summary = `Uniswap V3 swap: ${fields[fields.length - 2].toString()} in, at least ${fields[fields.length - 1].toString()} out, path ${describeV3Path(String(params[0]))}, recipient ${getAddress(params[1])}`;
    } else if (contract === "UniswapV3Router" && fn === "unwrapWETH9") {
        decoded.summary = `Unwrap at least ${args[0].toString()} WETH to native ETH for ${getAddress(args[1])}`;
    } else if (contract === "UniswapV3Router" && fn === "multicall" && depth < 2) {
        // Router self-calls (swap + unwrap) only; anything else stays visible as unknown.
        // multicall(bytes[]) or SwapRouter02's multicall(uint256 deadline, bytes[]).
        const withDeadline = args.length === 2;
        decoded.inner = [...(args[withDeadline ? 1 : 0] as string[])].map((data) => decodeCalldata(data, depth + 1));
        for (const inner of decoded.inner) decoded.risks.push(...inner.risks);
        decoded.risks = [...new Set(decoded.risks)];
        // Raw unix seconds: calldata can be model-supplied, so never assume a sane date.
        const deadline = withDeadline ? ` (deadline ${(args[0] as bigint).toString()} unix s)` : "";
        decoded.summary = `Router multicall${deadline}: ${decoded.inner.map((inner) => inner.summary).join("; ")}`;
    } else if (contract === "ERC4626") {
        decoded.summary = `Vault ${fn}: ${args[0].toString()}`;
    } else if (contract === "WETH") {
        decoded.summary = fn === "deposit" ? "Wrap native ETH into WETH" : `Unwrap ${args[0].toString()} WETH`;
    }
    if ((contract === "ERC7821" || contract === "Multicall3") && depth < 2) {
        decoded.risks.push("batch_call");
        decoded.inner = innerCalls(contract, args).map((call) => {
            const inner = decodeCalldata(call.data, depth + 1);
            return { ...inner, summary: `${call.target}: ${inner.summary}` };
        });
        for (const inner of decoded.inner) decoded.risks.push(...inner.risks);
        decoded.risks = [...new Set(decoded.risks)];
        decoded.summary = `Batch of ${decoded.inner.length} call(s)`;
    }
}

/** Uniswap V3 path bytes: token (20) | fee (3) | token (20) ... */
export function describeV3Path(path: string): string {
    const hex = path.toLowerCase().replace(/^0x/, "");
    if (hex.length < 40 || (hex.length - 40) % 46 !== 0) return `invalid path ${path.slice(0, 20)}…`;
    const parts = [getAddress(`0x${hex.slice(0, 40)}`)];
    for (let i = 40; i < hex.length; i += 46) {
        parts.push(`(${parseInt(hex.slice(i, i + 6), 16) / 10_000}%)`, getAddress(`0x${hex.slice(i + 6, i + 46)}`));
    }
    return parts.join(" -> ");
}

/** ERC-7821 single-batch mode: executionData = abi.encode(Call[]{to, value, data}). */
function innerCalls(contract: string, args: Result): { target: string; data: string }[] {
    if (contract === "Multicall3") {
        return [...(args[0] as Result[])].map((call) => ({ target: getAddress(call[0]), data: call[2] }));
    }
    try {
        const coder = new Interface(["function f((address to, uint256 value, bytes data)[] calls)"]);
        const decoded = coder.decodeFunctionData("f", `${coder.getFunction("f")!.selector}${String(args[1]).slice(2)}`);
        return [...(decoded[0] as Result[])].map((call) => ({ target: getAddress(call[0]), data: call[2] }));
    } catch {
        return [];
    }
}

// ---------- EIP-712 typed data ----------

export interface TypedDataPayload {
    domain: Record<string, unknown>;
    types: Record<string, Array<{ name: string; type: string }>>;
    primaryType?: string;
    message: Record<string, unknown>;
}

export interface DecodedTypedData {
    primaryType: string;
    kind: "permit" | "permit2" | "transfer_authorization" | "delegation" | "order" | "other";
    risks: DecodeRisk[];
    spender?: string;
    amount?: string;
    deadline?: string;
    verifyingContract?: string;
    chainId?: number;
    summary: string;
}

export function primaryTypeOf(payload: TypedDataPayload): string {
    if (payload.primaryType) return payload.primaryType;
    const referenced = new Set<string>();
    for (const fields of Object.values(payload.types))
        for (const field of fields) referenced.add(field.type.replace(/\[\]$/, ""));
    const roots = Object.keys(payload.types).filter((name) => name !== "EIP712Domain" && !referenced.has(name));
    return roots[0] ?? "unknown";
}

export function decodeTypedData(payload: TypedDataPayload): DecodedTypedData {
    const primaryType = primaryTypeOf(payload);
    const m = payload.message ?? {};
    const str = (value: unknown) => (value === undefined || value === null ? undefined : String(value));
    const base = {
        primaryType,
        verifyingContract: str(payload.domain?.verifyingContract),
        chainId: payload.domain?.chainId !== undefined ? Number(payload.domain.chainId) : undefined,
    };
    if (primaryType === "Permit") {
        const unlimited = str(m.value) === MaxUint256.toString();
        return {
            ...base,
            kind: "permit",
            risks: ["permit_signature", "token_approval", ...(unlimited ? (["unlimited_approval"] as const) : [])],
            spender: str(m.spender),
            amount: str(m.value),
            deadline: str(m.deadline),
            summary: `Permit: ${str(m.spender)} may spend ${unlimited ? "UNLIMITED" : str(m.value)} of ${base.verifyingContract} until ${str(m.deadline)}`,
        };
    }
    if (primaryType === "PermitSingle" || primaryType === "PermitBatch" || primaryType === "PermitTransferFrom") {
        return {
            ...base,
            kind: "permit2",
            risks: ["permit_signature", "token_approval"],
            spender: str(m.spender),
            deadline: str(m.sigDeadline ?? m.deadline),
            summary: `Permit2 ${primaryType} for ${str(m.spender)}`,
        };
    }
    if (primaryType === "TransferWithAuthorization" || primaryType === "ReceiveWithAuthorization") {
        return {
            ...base,
            kind: "transfer_authorization",
            risks: ["transfer_authorization"],
            spender: str(m.to),
            amount: str(m.value),
            deadline: str(m.validBefore),
            summary: `Authorize a transfer of ${str(m.value)} base units to ${str(m.to)} (valid until ${str(m.validBefore)})`,
        };
    }
    if (primaryType === "Delegation") {
        return {
            ...base,
            kind: "delegation",
            risks: ["delegation"],
            spender: str(m.delegate),
            summary: `Delegate authority to ${str(m.delegate)}`,
        };
    }
    if (/order/i.test(primaryType)) {
        return { ...base, kind: "order", risks: [], summary: `Sign a ${primaryType}` };
    }
    return { ...base, kind: "other", risks: [], summary: `Sign a ${primaryType} message` };
}
