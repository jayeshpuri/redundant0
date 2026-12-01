/**
 * Decode what a populated Railgun transaction actually does, from its
 * calldata, so the signer can compare it with what the user approved.
 *
 * Before this existed the real backend echoed the draft back as the "effect",
 * which made the built-tx-matches-approval check a no-op.
 *
 * What can be checked from calldata:
 * - shield (ERC-20): target = Railgun proxy, token, amount. Recipient is
 *   encrypted (npk + ciphertext) and stays bound to the SDK input.
 * - shield (ETH): target = RelayAdapt multicall [wrapBase(n), shield(...)],
 *   tx.value = n, shielded token = wrapped base, amount = n.
 * - unshield (ERC-20): target = proxy, exactly one NORMAL unshield preimage:
 *   recipient (npk), token, amount, chain id.
 * - unshield (ETH): target = RelayAdapt relay: unshield of wrapped base to
 *   RelayAdapt, then unwrapBase + transfer(ETH -> recipient).
 * - private transfer: target = proxy, no unshield, chain id. Token, amount
 *   and recipient are encrypted on-chain and stay bound to the SDK input.
 * - private swap: target = RelayAdapt relay: unshield token A to RelayAdapt,
 *   approve(router, n) on A, router.swapExactTokensForTokens(n, minOut,
 *   [A..B], RelayAdapt, deadline), RelayAdapt.shield([B]). The reshield npk
 *   is encrypted and stays bound to the SDK input (your own 0zk).
 */
import { getAddress, Interface, dataSlice, ZeroAddress, type Result } from "ethers";
import { ABIRailgunSmartWallet, ABIRelayAdapt } from "@railgun-community/engine";

import type { Action } from "../intent.ts";
import type { TxEffect } from "./backend.ts";

const SMART_WALLET = new Interface(ABIRailgunSmartWallet as never);
const SWAP_LEGS = new Interface([
    "function approve(address spender, uint256 amount) returns (bool)",
    "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline) returns (uint256[] amounts)",
]);

type SwapLeg =
    | { kind: "approve"; spender: string; amount: bigint }
    | { kind: "swap"; amountIn: bigint; minOut: bigint; path: string[]; to: string };

function decodeSwapLeg(data: string): SwapLeg | undefined {
    try {
        const parsed = SWAP_LEGS.parseTransaction({ data });
        if (!parsed) return undefined;
        if (parsed.name === "approve")
            return { kind: "approve", spender: lower(parsed.args[0]), amount: big(parsed.args[1]) };
        return {
            kind: "swap",
            amountIn: big(parsed.args[0]),
            minOut: big(parsed.args[1]),
            path: [...(parsed.args[2] as string[])].map(lower),
            to: lower(parsed.args[3]),
        };
    } catch {
        return undefined;
    }
}
const RELAY_ADAPT = new Interface(ABIRelayAdapt as never);

/** UnshieldType in RailgunSmartWallet: 0 NONE, 1 NORMAL, 2 REDIRECT. */
const UNSHIELD_NONE = 0n;
const UNSHIELD_NORMAL = 1n;
/** TokenType: 0 ERC20. */
const TOKEN_ERC20 = 0n;

export interface RailgunContracts {
    chainId: number;
    proxy: string;
    relayAdapt: string;
    wrappedBase: string;
}

export interface RawTx {
    to?: string | null;
    data?: string | null;
    value?: bigint | string | number | null;
    gasLimit?: bigint | string | number | null;
    maxFeePerGas?: bigint | string | number | null;
    gasPrice?: bigint | string | number | null;
}

/** What the signer approved, for the fields Railgun encrypts on-chain. */
export interface SdkBoundFields {
    action: Action;
    tokenAddress: string;
    amountBase: bigint;
    recipientAddress: string;
    native: boolean;
}

export class EffectDecodeError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "EffectDecodeError";
    }
}

const lower = (value: string) => value.toLowerCase();
const big = (value: unknown): bigint =>
    value === undefined || value === null || value === "" ? 0n : BigInt(value as never);

function addressFromNpk(npk: string): string {
    // Unshield preimages carry the recipient left-padded into bytes32.
    return getAddress(dataSlice(npk, 12));
}

function parse(iface: Interface, data: string, where: string) {
    try {
        const parsed = iface.parseTransaction({ data });
        if (!parsed) throw new Error("no matching function");
        return parsed;
    } catch (error) {
        throw new EffectDecodeError(`${where}: calldata is not a known Railgun call (${(error as Error).message})`);
    }
}

interface DecodedTransact {
    chainIds: Set<bigint>;
    adaptContracts: Set<string>;
    unshields: { npk: string; token: string; tokenType: bigint; value: bigint }[];
    nullifierCount: number;
}

function decodeTransactions(transactions: Result): DecodedTransact {
    const out: DecodedTransact = { chainIds: new Set(), adaptContracts: new Set(), unshields: [], nullifierCount: 0 };
    for (const tx of transactions) {
        const bound = tx.boundParams;
        out.chainIds.add(big(bound.chainID));
        out.adaptContracts.add(lower(bound.adaptContract));
        out.nullifierCount += tx.nullifiers.length;
        const unshield = big(bound.unshield);
        if (unshield === UNSHIELD_NONE) continue;
        if (unshield !== UNSHIELD_NORMAL) throw new EffectDecodeError(`unsupported unshield type ${unshield}`);
        const pre = tx.unshieldPreimage;
        out.unshields.push({
            npk: pre.npk,
            token: lower(pre.token.tokenAddress),
            tokenType: big(pre.token.tokenType),
            value: big(pre.value),
        });
    }
    return out;
}

function singleChainId(decoded: DecodedTransact): number {
    if (decoded.chainIds.size !== 1) throw new EffectDecodeError("transactions disagree on chain id");
    return Number([...decoded.chainIds][0]);
}

function decodeShieldRequests(requests: Result) {
    return [...requests].map((request) => ({
        token: lower(request.preimage.token.tokenAddress),
        tokenType: big(request.preimage.token.tokenType),
        value: big(request.preimage.value),
    }));
}

/**
 * Decode `raw` into an effect. Unknown targets or selectors are reported in
 * `contractsTouched` (so the signer refuses them) or thrown as
 * EffectDecodeError when the calldata cannot be read at all.
 */
export function decodeRailgunEffect(
    raw: RawTx,
    contracts: RailgunContracts,
    bound: SdkBoundFields,
    feeBase: bigint,
): TxEffect {
    const to = raw.to ? lower(raw.to) : "";
    const data = raw.data ?? "0x";
    const value = big(raw.value);
    const gasWei = big(raw.gasLimit) * big(raw.maxFeePerGas ?? raw.gasPrice);
    const proxy = lower(contracts.proxy);
    const relayAdapt = lower(contracts.relayAdapt);
    const wrapped = lower(contracts.wrappedBase);

    const base = {
        feeBase,
        gasWei,
        nativeValueWei: value,
    };

    if (to !== proxy && to !== relayAdapt) {
        // Not a Railgun contract: report the real target so the signer refuses it.
        return {
            ...base,
            action: bound.action,
            chainId: contracts.chainId,
            tokenAddress: bound.tokenAddress,
            amountBase: bound.amountBase,
            recipientAddress: bound.recipientAddress,
            contractsTouched: [to || "contract-creation"],
            native: bound.native,
            verified: { target: false, token: false, amount: false, recipient: false },
        };
    }

    if (to === proxy) {
        const call = parse(SMART_WALLET, data, "Railgun proxy");
        if (call.name === "shield") {
            const requests = decodeShieldRequests(call.args[0]);
            if (requests.length !== 1)
                throw new EffectDecodeError(`expected one shield request, found ${requests.length}`);
            const [request] = requests;
            if (request.tokenType !== TOKEN_ERC20) throw new EffectDecodeError("shield of a non-ERC-20 token");
            return {
                ...base,
                action: "shield",
                chainId: contracts.chainId,
                tokenAddress: request.token,
                amountBase: request.value,
                recipientAddress: bound.recipientAddress, // encrypted npk: bound to SDK input
                contractsTouched: ["railgun", request.token],
                native: false,
                verified: { target: true, token: true, amount: true, recipient: false },
            };
        }
        if (call.name === "transact") {
            const decoded = decodeTransactions(call.args[0]);
            const chainId = singleChainId(decoded);
            if (decoded.nullifierCount === 0) throw new EffectDecodeError("transaction spends no notes");
            const touched = ["railgun", ...[...decoded.adaptContracts].filter((a) => a !== lower(ZeroAddress))];
            if (decoded.unshields.length === 0) {
                return {
                    ...base,
                    action: "private_transfer",
                    chainId,
                    tokenAddress: bound.tokenAddress, // encrypted: bound to SDK input
                    amountBase: bound.amountBase,
                    recipientAddress: bound.recipientAddress,
                    contractsTouched: touched,
                    native: false,
                    verified: { target: true, token: false, amount: false, recipient: false },
                };
            }
            if (decoded.unshields.length !== 1)
                throw new EffectDecodeError(`expected one unshield, found ${decoded.unshields.length}`);
            const [unshield] = decoded.unshields;
            if (unshield.tokenType !== TOKEN_ERC20) throw new EffectDecodeError("unshield of a non-ERC-20 token");
            return {
                ...base,
                action: "unshield",
                chainId,
                tokenAddress: unshield.token,
                amountBase: unshield.value,
                recipientAddress: addressFromNpk(unshield.npk),
                contractsTouched: touched,
                native: false,
                verified: { target: true, token: true, amount: true, recipient: true },
            };
        }
        throw new EffectDecodeError(`unexpected Railgun proxy call ${call.name}`);
    }

    // RelayAdapt: native ETH shield (multicall) or unshield (relay).
    const call = parse(RELAY_ADAPT, data, "RelayAdapt");
    if (call.name === "multicall") {
        const calls = [...call.args[1]] as Result[];
        const touched = new Set<string>(["railgun"]);
        let wrapAmount: bigint | undefined;
        let requests: ReturnType<typeof decodeShieldRequests> = [];
        for (const inner of calls) {
            if (lower(inner.to) !== relayAdapt) {
                touched.add(lower(inner.to));
                continue;
            }
            const innerCall = parse(RELAY_ADAPT, inner.data, "RelayAdapt multicall");
            if (innerCall.name === "wrapBase") wrapAmount = big(innerCall.args[0]);
            else if (innerCall.name === "shield") requests = decodeShieldRequests(innerCall.args[0]);
            else touched.add(`relay-call:${innerCall.name}`);
        }
        if (wrapAmount === undefined || requests.length !== 1) {
            throw new EffectDecodeError("RelayAdapt multicall is not wrapBase + one shield");
        }
        const [request] = requests;
        if (request.token !== wrapped) touched.add(request.token);
        if (request.value !== wrapAmount) touched.add("relay-call:wrap-amount-mismatch");
        return {
            ...base,
            action: "shield",
            chainId: contracts.chainId,
            tokenAddress: request.token,
            amountBase: request.value,
            recipientAddress: bound.recipientAddress, // encrypted npk: bound to SDK input
            contractsTouched: [...touched],
            native: true,
            verified: { target: true, token: true, amount: true, recipient: false },
        };
    }
    if (call.name === "relay") {
        const decoded = decodeTransactions(call.args[0]);
        const chainId = singleChainId(decoded);
        if (decoded.nullifierCount === 0) throw new EffectDecodeError("transaction spends no notes");
        if (decoded.unshields.length !== 1)
            throw new EffectDecodeError(`expected one unshield, found ${decoded.unshields.length}`);
        const [unshield] = decoded.unshields;
        const touched = new Set<string>(["railgun"]);
        if (addressFromNpk(unshield.npk).toLowerCase() !== relayAdapt)
            touched.add("relay-call:unshield-not-to-relay-adapt");
        for (const adapt of decoded.adaptContracts) if (adapt !== relayAdapt) touched.add(adapt);
        let recipient: string | undefined;
        let unwrapped = false;
        let swap: NonNullable<TxEffect["swap"]> | undefined;
        let approve: { token: string; spender: string; amount: bigint } | undefined;
        const reshieldTokens: string[] = [];
        for (const inner of [...call.args[1].calls] as Result[]) {
            const target = lower(inner.to);
            if (target !== relayAdapt) {
                // Private swap legs: an ERC-20 approve on the input token, then the router swap.
                const leg = decodeSwapLeg(inner.data);
                if (leg?.kind === "approve" && !approve) {
                    approve = { token: target, spender: leg.spender, amount: leg.amount };
                    touched.add(target);
                } else if (leg?.kind === "swap" && !swap) {
                    swap = {
                        router: target,
                        path: leg.path,
                        amountIn: leg.amountIn,
                        minOut: leg.minOut,
                        recipient: leg.to,
                        reshieldTokens,
                    };
                    touched.add(target);
                } else {
                    touched.add(target);
                    if (leg) touched.add(`relay-call:extra-${leg.kind}`);
                }
                continue;
            }
            const innerCall = parse(RELAY_ADAPT, inner.data, "RelayAdapt relay");
            if (innerCall.name === "unwrapBase") {
                unwrapped = true;
            } else if (innerCall.name === "transfer") {
                for (const transfer of [...innerCall.args[0]] as Result[]) {
                    if (lower(transfer.token.tokenAddress) !== lower(ZeroAddress))
                        touched.add(lower(transfer.token.tokenAddress));
                    if (recipient && lower(recipient) !== lower(transfer.to))
                        touched.add("relay-call:multiple-recipients");
                    recipient = getAddress(transfer.to);
                }
            } else if (innerCall.name === "shield") {
                for (const request of decodeShieldRequests(innerCall.args[0])) {
                    if (request.tokenType !== TOKEN_ERC20)
                        throw new EffectDecodeError("reshield of a non-ERC-20 token");
                    reshieldTokens.push(request.token);
                }
            } else {
                touched.add(`relay-call:${innerCall.name}`);
            }
        }

        if (swap) {
            // Private swap: unshield A to RelayAdapt -> approve router -> swap A->B to RelayAdapt -> reshield B.
            if (unwrapped || recipient) touched.add("relay-call:swap-mixed-with-unshield");
            if (!approve) touched.add("relay-call:swap-without-approve");
            else {
                swap.approveSpender = approve.spender;
                swap.approveAmount = approve.amount;
                if (approve.token !== unshield.token) touched.add("relay-call:approve-wrong-token");
            }
            if (swap.path[0] !== unshield.token) touched.add("relay-call:swap-path-not-from-unshielded-token");
            if (lower(swap.recipient) !== relayAdapt) touched.add("relay-call:swap-output-not-to-relay-adapt");
            if (!reshieldTokens.includes(swap.path[swap.path.length - 1]!))
                touched.add("relay-call:swap-output-not-reshielded");
            return {
                ...base,
                action: "private_swap",
                chainId,
                tokenAddress: unshield.token,
                amountBase: unshield.value,
                recipientAddress: bound.recipientAddress, // reshield npk is encrypted: bound to SDK input
                contractsTouched: [...touched],
                native: false,
                swap,
                verified: { target: true, token: true, amount: true, recipient: false },
            };
        }

        if (!unwrapped || !recipient)
            throw new EffectDecodeError("RelayAdapt relay is neither unwrapBase + transfer nor a swap");
        if (reshieldTokens.length) touched.add("relay-call:shield-in-unshield");
        return {
            ...base,
            action: "unshield",
            chainId,
            tokenAddress: unshield.token,
            amountBase: unshield.value,
            recipientAddress: recipient,
            contractsTouched: [...touched],
            native: true,
            verified: { target: true, token: true, amount: true, recipient: true },
        };
    }
    throw new EffectDecodeError(`unexpected RelayAdapt call ${call.name}`);
}
