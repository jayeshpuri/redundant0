/**
 * Calldata and typed-data decoding (MetaMask `mm decode` equivalent).
 *
 * Decodes against a fixed set of well-known ABIs. Nothing is fetched from the
 * network: an unknown selector stays unknown and is treated as a risk.
 */
import { Interface, MaxUint256, TypedDataEncoder, getAddress, type Result } from "ethers";

export type DecodeRisk =
    | "unlimited_approval"
    | "token_approval"
    | "set_approval_for_all"
    | "permit_signature"
    | "transfer_authorization"
    | "delegation"
    | "batch_call"
    | "unknown_selector"
    | "primary_type_mismatch";

/** Nested batches (Multicall3, ERC-7821, router multicall) are decoded this many levels deep. */
export const MAX_DECODE_DEPTH = 3;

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
    /**
     * Token movement named by the calldata. `from` is set for transferFrom-style
     * calls (absent: the caller's own tokens). ERC-721: `amount` is "1" and
     * `tokenId` is set.
     */
    transfer?: {
        to: string;
        amount: string;
        from?: string;
        standard: "erc20" | "erc721" | "erc1155";
        tokenId?: string;
    };
    /** Swaps, liquidity and vault calls: what the caller pays and who receives the result. */
    effect?: CallEffect;
    /** Target of this call when it is nested in a batch. */
    target?: string;
    /** Native value attached to this call when it is nested in an ERC-7821 batch. */
    value?: string;
    /** Calls nested in batches (ERC-7821 execute, multicall). */
    inner?: DecodedCall[];
    /** Why a batch's inner calls could not be listed (unsupported mode, malformed, nested too deep). */
    innerError?: string;
    summary: string;
}

/**
 * What a swap, liquidity or vault call takes from the caller and who receives
 * the result. `token` is a token address, or `VAULT_ASSETS` / `VAULT_SHARES`
 * for an amount of the called ERC-4626 vault's asset or shares (the asset is
 * read on-chain by the caller of `callEffects`).
 */
export interface CallEffect {
    pays: Array<{ token: string; amount: string; paidByValue?: boolean }>;
    recipient?: string;
    /** Vault exits move value out only when the receiver is not the caller. */
    exit?: boolean;
}

export const VAULT_ASSETS = "vault:assets";
export const VAULT_SHARES = "vault:shares";

const ABIS: Record<string, string[]> = {
    ERC20: [
        "function transfer(address to, uint256 amount) returns (bool)",
        "function approve(address spender, uint256 amount) returns (bool)",
        // Same selector as ERC-721 transferFrom: decoded as ERC-20; an NFT contract is
        // never a priced policy token, so its "amount" (the token id) stays unpriced.
        "function transferFrom(address from, address to, uint256 amount) returns (bool)",
        "function increaseAllowance(address spender, uint256 addedValue) returns (bool)",
        "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
        "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
    ],
    ERC721: [
        "function safeTransferFrom(address from, address to, uint256 tokenId)",
        "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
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
        "function swapTokensForExactTokens(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
        "function swapTokensForExactETH(uint256 amountOut, uint256 amountInMax, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
        "function swapETHForExactTokens(uint256 amountOut, address[] path, address to, uint256 deadline) payable returns (uint256[] amounts)",
        "function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
        "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] path, address to, uint256 deadline) payable",
        "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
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
    if (hex === "0x") {
        return {
            selector: "0x",
            known: true,
            name: "native_transfer",
            risks: [],
            summary: "Plain value transfer (no calldata)",
        };
    }
    if (hex.length < 10) {
        // 1-3 bytes reach the target's fallback: never a "plain transfer".
        return {
            selector: hex,
            known: false,
            risks: ["unknown_selector"],
            summary: `Calldata ${hex} is shorter than a function selector; the target's fallback decides what it does`,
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

const V2_ETH_IN = new Set([
    "swapExactETHForTokens",
    "swapETHForExactTokens",
    "swapExactETHForTokensSupportingFeeOnTransferTokens",
]);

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
        decoded.transfer = { to: getAddress(args[0]), amount: args[1].toString(), standard: "erc20" };
        decoded.summary = `Transfer ${args[1].toString()} base units to ${decoded.transfer.to}`;
    } else if (contract === "ERC20" && fn === "transferFrom") {
        decoded.transfer = {
            from: getAddress(args[0]),
            to: getAddress(args[1]),
            amount: args[2].toString(),
            standard: "erc20",
        };
        decoded.summary = `Transfer ${args[2].toString()} base units (or token id) from ${decoded.transfer.from} to ${decoded.transfer.to}`;
    } else if (contract === "ERC20" && fn === "transferWithAuthorization") {
        decoded.risks.push("transfer_authorization");
        decoded.transfer = {
            from: getAddress(args[0]),
            to: getAddress(args[1]),
            amount: args[2].toString(),
            standard: "erc20",
        };
        decoded.summary = `Settle an EIP-3009 authorization: ${args[2].toString()} from ${decoded.transfer.from} to ${decoded.transfer.to}`;
    } else if (contract === "ERC721" && fn === "safeTransferFrom") {
        decoded.transfer = {
            from: getAddress(args[0]),
            to: getAddress(args[1]),
            amount: "1",
            tokenId: args[2].toString(),
            standard: "erc721",
        };
        decoded.summary = `Transfer NFT #${args[2].toString()} from ${decoded.transfer.from} to ${decoded.transfer.to}`;
    } else if (contract === "ERC1155" && fn === "safeTransferFrom") {
        decoded.transfer = {
            from: getAddress(args[0]),
            to: getAddress(args[1]),
            amount: args[3].toString(),
            tokenId: args[2].toString(),
            standard: "erc1155",
        };
        decoded.summary = `Transfer ${args[3].toString()} of token #${args[2].toString()} from ${decoded.transfer.from} to ${decoded.transfer.to}`;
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
    } else if (contract === "UniswapV2Router" && fn === "addLiquidity") {
        const to = getAddress(args[6]);
        decoded.effect = {
            pays: [
                { token: getAddress(args[0]), amount: args[2].toString() },
                { token: getAddress(args[1]), amount: args[3].toString() },
            ],
            recipient: to,
        };
        decoded.summary = `Add liquidity: up to ${args[2].toString()} of ${getAddress(args[0])} and ${args[3].toString()} of ${getAddress(args[1])}, LP tokens to ${to}`;
    } else if (contract === "UniswapV2Router") {
        const ethIn = V2_ETH_IN.has(fn);
        const path = [...(args[ethIn ? 1 : 2] as string[])].map((a) => getAddress(a));
        const to = getAddress(args[ethIn ? 2 : 3]);
        const exactOut = /^swap(Tokens|ETH)ForExact/.test(fn);
        // amountIn (exact-in) or amountInMax (exact-out) bounds what the caller pays.
        const paid = ethIn ? undefined : args[exactOut ? 1 : 0].toString();
        decoded.effect = { pays: paid && path[0] ? [{ token: path[0], amount: paid }] : [], recipient: to };
        const inText = ethIn ? "the attached ETH" : `${exactOut ? "at most " : ""}${paid} base units`;
        const outText = exactOut ? `exactly ${args[0].toString()}` : `at least ${args[ethIn ? 0 : 1].toString()}`;
        decoded.summary = `Swap via router (${fn}): ${inText} of ${path[0] ?? "?"} for ${outText} of ${path[path.length - 1] ?? "?"}, path ${path.join(" -> ")}, recipient ${to}`;
    } else if (contract === "UniswapV3Router" && fn === "exactInput") {
        const params = args[0] as Result;
        const fields = [...params];
        const amountIn = fields[fields.length - 2].toString();
        const recipient = getAddress(params[1]);
        const first = firstV3Token(String(params[0]));
        decoded.effect = { pays: first ? [{ token: first, amount: amountIn }] : [], recipient };
        decoded.summary = `Uniswap V3 swap: ${amountIn} in, at least ${fields[fields.length - 1].toString()} out, path ${describeV3Path(String(params[0]))}, recipient ${recipient}`;
    } else if (contract === "UniswapV3Router" && fn === "unwrapWETH9") {
        decoded.effect = { pays: [], recipient: getAddress(args[1]) };
        decoded.summary = `Unwrap at least ${args[0].toString()} WETH to native ETH for ${getAddress(args[1])}`;
    } else if (contract === "UniswapV3Router" && fn === "multicall") {
        // Router self-calls (swap + unwrap) only; anything else stays visible as unknown.
        // multicall(bytes[]) or SwapRouter02's multicall(uint256 deadline, bytes[]).
        const withDeadline = args.length === 2;
        // Raw unix seconds: calldata can be model-supplied, so never assume a sane date.
        const deadline = withDeadline ? ` (deadline ${(args[0] as bigint).toString()} unix s)` : "";
        if (depth + 1 >= MAX_DECODE_DEPTH) {
            decoded.innerError = "nested_too_deep";
            decoded.summary = `Router multicall${deadline} nested too deep to decode`;
        } else {
            decoded.inner = [...(args[withDeadline ? 1 : 0] as string[])].map((data) =>
                decodeCalldata(data, depth + 1),
            );
            for (const inner of decoded.inner) decoded.risks.push(...inner.risks);
            decoded.risks = [...new Set(decoded.risks)];
            decoded.summary = `Router multicall${deadline}: ${decoded.inner.map((inner) => inner.summary).join("; ")}`;
        }
    } else if (contract === "ERC4626" && fn === "deposit") {
        const receiver = getAddress(args[1]);
        decoded.effect = { pays: [{ token: VAULT_ASSETS, amount: args[0].toString() }], recipient: receiver };
        decoded.summary = `Vault deposit: ${args[0].toString()} base units of the vault asset, shares to ${receiver}`;
    } else if (contract === "ERC4626") {
        const receiver = getAddress(args[1]);
        const owner = getAddress(args[2]);
        const unit = fn === "withdraw" ? VAULT_ASSETS : VAULT_SHARES;
        decoded.effect = { pays: [{ token: unit, amount: args[0].toString() }], recipient: receiver, exit: true };
        decoded.summary = `Vault ${fn}: ${args[0].toString()} ${fn === "withdraw" ? "asset" : "share"} base units from owner ${owner}, paid to receiver ${receiver}`;
    } else if (contract === "WETH") {
        decoded.summary = fn === "deposit" ? "Wrap native ETH into WETH" : `Unwrap ${args[0].toString()} WETH`;
    }
    if (contract === "ERC7821" || contract === "Multicall3") {
        decoded.risks.push("batch_call");
        const listed = depth + 1 >= MAX_DECODE_DEPTH ? { error: "nested_too_deep" } : innerCalls(contract, args);
        if ("error" in listed) {
            decoded.innerError = listed.error;
            decoded.summary = `Batch that cannot be decoded (${listed.error})`;
            return;
        }
        decoded.inner = listed.calls.map((call) => {
            const inner = decodeCalldata(call.data, depth + 1);
            return {
                ...inner,
                target: call.target,
                ...(call.value !== undefined ? { value: call.value } : {}),
                summary: `${call.target}: ${inner.summary}${call.value && call.value !== "0" ? ` (value ${call.value} wei)` : ""}`,
            };
        });
        for (const inner of decoded.inner) decoded.risks.push(...inner.risks);
        decoded.risks = [...new Set(decoded.risks)];
        decoded.summary = `Batch of ${decoded.inner.length} call(s): ${decoded.inner.map((inner) => inner.summary).join("; ")}`;
    }
}

function firstV3Token(path: string): string | undefined {
    const hex = path.toLowerCase().replace(/^0x/, "");
    if (hex.length < 40 || (hex.length - 40) % 46 !== 0) return undefined;
    return getAddress(`0x${hex.slice(0, 40)}`);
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

/** ERC-7821 batch mode with no opData: the only mode whose executionData is a bare Call[]. */
const ERC7821_BATCH_MODE = `0x01${"00".repeat(31)}`;

/** Multicall3 aggregate3, or ERC-7821 batch mode: executionData = abi.encode(Call[]{to, value, data}). */
function innerCalls(
    contract: string,
    args: Result,
): { calls: { target: string; data: string; value?: string }[] } | { error: string } {
    if (contract === "Multicall3") {
        return { calls: [...(args[0] as Result[])].map((call) => ({ target: getAddress(call[0]), data: call[2] })) };
    }
    if (String(args[0]).toLowerCase() !== ERC7821_BATCH_MODE) return { error: "erc7821_mode_unsupported" };
    try {
        const coder = new Interface(["function f((address to, uint256 value, bytes data)[] calls)"]);
        const decoded = coder.decodeFunctionData("f", `${coder.getFunction("f")!.selector}${String(args[1]).slice(2)}`);
        return {
            calls: [...(decoded[0] as Result[])].map((call) => ({
                target: getAddress(call[0]),
                value: (call[1] as bigint).toString(),
                data: call[2],
            })),
        };
    } catch {
        return { error: "erc7821_batch_malformed" };
    }
}

// ---------- effects: who receives what, and what leaves the caller ----------

/** One asset leaving the caller. `asset` is "native", a token address, or a VAULT_* unit of `vault`. */
export interface AssetOutflow {
    asset: string;
    amount: bigint;
    /** Set for VAULT_ASSETS / VAULT_SHARES amounts: the vault whose asset or shares they are. */
    vault?: string;
    /** ERC-721/1155: the asset is an NFT (never priced). */
    nft?: boolean;
    recipient?: string;
}

export interface CallEffects {
    /** Contracts or EOAs called with data or value (token contracts go in `tokens`). */
    targets: string[];
    /** Token contracts touched (ERC-20/721/1155/Permit2 calls). */
    tokens: string[];
    /** Addresses that receive tokens, NFTs, swap output, vault shares or withdrawn assets (never the caller). */
    recipients: string[];
    outflows: AssetOutflow[];
    /** Approve/permit spenders and operators. */
    spenders: string[];
    /** DelegationManager calls anywhere in the tree. */
    delegationCalls: string[];
    /** Calls with calldata to the caller's own address (smart-account entry points), at any depth. */
    selfCalls: string[];
    /** Reasons the outflow cannot be bounded from calldata (unknown function, undecodable batch). */
    unresolved: string[];
}

const TOKEN_CONTRACTS = new Set(["ERC20", "ERC721", "ERC1155", "Permit2"]);

/**
 * Walk a decoded call and every nested call, collecting targets, recipients
 * and outflows. Conservative: a transfer nested in a batch run by another
 * contract still counts as the caller's outflow (overcounting fails closed).
 */
export function callEffects(call: { to: string; value: bigint; data: string }, self: string): CallEffects {
    const out: CallEffects = {
        targets: [],
        tokens: [],
        recipients: [],
        outflows: [],
        spenders: [],
        delegationCalls: [],
        selfCalls: [],
        unresolved: [],
    };
    const me = self.toLowerCase();
    const isMe = (address: string) => address.toLowerCase() === me;
    const addRecipient = (address: string, router?: string) => {
        // SwapRouter02 recipient constants: 1 = msg.sender (the caller), 2 = the router
        // itself; a router multicall swap paid to the router is unwrapped in a later call.
        const routerOwn =
            router !== undefined && (address.toLowerCase() === router.toLowerCase() || BigInt(address) === 2n);
        if (isMe(address) || BigInt(address) === 1n || routerOwn) return;
        if (!out.recipients.some((r) => r.toLowerCase() === address.toLowerCase())) out.recipients.push(address);
    };
    const walk = (to: string, value: bigint, decoded: DecodedCall, routerValue: bigint, inRouter = false) => {
        const target = getAddress(to);
        if (value > 0n) out.outflows.push({ asset: "native", amount: value, recipient: target });
        const contract = decoded.name?.split(".")[0];
        if (!decoded.known) out.unresolved.push(`unknown_function:${decoded.selector}@${target}`);
        if (contract === "DelegationManager") out.delegationCalls.push(decoded.name!);
        if (isMe(target) && decoded.selector !== "0x") out.selfCalls.push(decoded.name ?? decoded.selector);
        if (contract && TOKEN_CONTRACTS.has(contract)) out.tokens.push(target);
        else if (decoded.name !== "native_transfer" || value > 0n) out.targets.push(target);
        if (decoded.spender) out.spenders.push(decoded.spender);
        if (decoded.transfer) {
            const t = decoded.transfer;
            addRecipient(t.to);
            if ((t.from === undefined || isMe(t.from)) && !isMe(t.to))
                out.outflows.push({
                    asset: target,
                    amount: BigInt(t.amount),
                    recipient: t.to,
                    ...(t.standard === "erc20" ? {} : { nft: true }),
                });
        }
        if (decoded.effect) {
            const effect = decoded.effect;
            if (effect.recipient) addRecipient(effect.recipient, inRouter ? target : undefined);
            const leaves = !effect.exit || (effect.recipient !== undefined && !isMe(effect.recipient));
            for (const pay of leaves ? effect.pays : []) {
                const amount = BigInt(pay.amount);
                // A V3 router wraps msg.value for an ETH-in swap: the token leg is that same ETH.
                if (decoded.name === "UniswapV3Router.exactInput" && routerValue >= amount && routerValue > 0n)
                    continue;
                const vaultUnit = pay.token === VAULT_ASSETS || pay.token === VAULT_SHARES;
                out.outflows.push({
                    asset: pay.token,
                    amount,
                    recipient: effect.recipient,
                    ...(vaultUnit ? { vault: target } : {}),
                });
            }
        }
        if (decoded.innerError !== undefined)
            out.unresolved.push(`batch_not_decoded:${decoded.innerError ?? "unknown"}@${target}`);
        const isRouterMulticall = decoded.name === "UniswapV3Router.multicall";
        for (const inner of decoded.inner ?? []) {
            // Router multicall: inner calls run on the router itself and share msg.value.
            walk(
                isRouterMulticall ? target : (inner.target ?? target),
                isRouterMulticall ? 0n : BigInt(inner.value ?? "0"),
                inner,
                isRouterMulticall ? value : 0n,
                isRouterMulticall,
            );
        }
    };
    walk(call.to, call.value, decodeCalldata(call.data), call.value);
    const unique = (list: string[]) => [...new Map(list.map((a) => [a.toLowerCase(), a])).values()];
    return {
        ...out,
        targets: unique(out.targets),
        tokens: unique(out.tokens),
        spenders: unique(out.spenders),
        unresolved: [...new Set(out.unresolved)],
    };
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

/**
 * The struct ethers will actually sign. ethers ignores a payload's
 * `primaryType` field and derives the root type from `types`, so that
 * derivation is the only trustworthy answer. Returns an error when the types
 * have no single root, or when the supplied `primaryType` names another struct
 * (a "Mail" label on a Permit body).
 */
export function signedPrimaryType(payload: TypedDataPayload): { primaryType: string } | { error: string } {
    let derived: string;
    try {
        const { EIP712Domain: _domain, ...types } = payload.types ?? {};
        derived = TypedDataEncoder.getPrimaryType(types);
    } catch (error) {
        return { error: `types have no single primary type (${error instanceof Error ? error.message : error})` };
    }
    if (payload.primaryType !== undefined && payload.primaryType !== derived)
        return {
            error: `primaryType "${String(payload.primaryType)}" does not match the struct that would be signed ("${derived}")`,
        };
    return { primaryType: derived };
}

/** Primary type for display: the signed one, or a placeholder when the types are invalid or mislabelled. */
export function primaryTypeOf(payload: TypedDataPayload): string {
    const result = signedPrimaryType(payload);
    return "primaryType" in result ? result.primaryType : "invalid";
}

export function decodeTypedData(payload: TypedDataPayload): DecodedTypedData {
    const signed = signedPrimaryType(payload);
    const str = (value: unknown) => (value === undefined || value === null ? undefined : String(value));
    const base = {
        verifyingContract: str(payload.domain?.verifyingContract),
        chainId: payload.domain?.chainId !== undefined ? Number(payload.domain.chainId) : undefined,
    };
    if ("error" in signed) {
        return {
            ...base,
            primaryType: "invalid",
            kind: "other",
            risks: ["primary_type_mismatch"],
            summary: `Refused: ${signed.error}`,
        };
    }
    const { primaryType } = signed;
    const m = payload.message ?? {};
    const signedBase = { ...base, primaryType };
    if (primaryType === "Permit") {
        const unlimited = str(m.value) === MaxUint256.toString();
        return {
            ...signedBase,
            kind: "permit",
            risks: ["permit_signature", "token_approval", ...(unlimited ? (["unlimited_approval"] as const) : [])],
            spender: str(m.spender),
            amount: str(m.value),
            deadline: str(m.deadline),
            summary: `Permit: ${str(m.spender)} may spend ${unlimited ? "UNLIMITED" : str(m.value)} of ${signedBase.verifyingContract} until ${str(m.deadline)}`,
        };
    }
    if (primaryType === "PermitSingle" || primaryType === "PermitBatch" || primaryType === "PermitTransferFrom") {
        return {
            ...signedBase,
            kind: "permit2",
            risks: ["permit_signature", "token_approval"],
            spender: str(m.spender),
            deadline: str(m.sigDeadline ?? m.deadline),
            summary: `Permit2 ${primaryType} for ${str(m.spender)}`,
        };
    }
    if (primaryType === "TransferWithAuthorization" || primaryType === "ReceiveWithAuthorization") {
        return {
            ...signedBase,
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
            ...signedBase,
            kind: "delegation",
            risks: ["delegation"],
            spender: str(m.delegate),
            summary: `Delegate authority to ${str(m.delegate)}`,
        };
    }
    if (/order/i.test(primaryType)) {
        return { ...signedBase, kind: "order", risks: [], summary: `Sign a ${primaryType}` };
    }
    return { ...signedBase, kind: "other", risks: [], summary: `Sign a ${primaryType} message` };
}
