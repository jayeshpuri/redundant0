/**
 * MetaMask Delegation Framework helpers (Smart Accounts Kit semantics,
 * implemented with ethers): caveat terms, delegation typed data, permission
 * contexts and execution encoding.
 *
 * Permission types follow ERC-7715 names; each maps to a caveat enforcer:
 *   native-token-allowance   -> NativeTokenTransferAmountEnforcer  abi.encode(uint256 allowance)
 *   native-token-periodic    -> NativeTokenPeriodTransferEnforcer  packed(uint256 amount, uint256 period, uint256 start)
 *   erc20-token-allowance    -> ERC20TransferAmountEnforcer        packed(address token, uint256 max)
 *   erc20-token-periodic     -> ERC20PeriodTransferEnforcer        packed(address token, uint256 amount, uint256 period, uint256 start)
 * Extra caveats: allowedTargets (packed addresses), allowedMethods (packed
 * selectors), valueLte (uint256), timestamp (packed uint128 after, uint128
 * before), limitedCalls (uint256).
 */
import { AbiCoder, Interface, getAddress, hexlify, id, randomBytes, solidityPacked, zeroPadValue } from "ethers";
import * as abis from "@metamask/delegation-abis";

export const ROOT_AUTHORITY = "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
export const MODE_SINGLE_DEFAULT = zeroPadValue("0x", 32);
export const MODE_BATCH_DEFAULT = `0x01${"00".repeat(31)}`;

export const DELEGATION_MANAGER = new Interface(abis.DelegationManager as never);
export const STATELESS_DELEGATOR = new Interface(abis.EIP7702StatelessDeleGator as never);

export interface Caveat {
    enforcer: string;
    terms: string;
    args: string;
}

export interface Delegation {
    delegate: string;
    delegator: string;
    authority: string;
    caveats: Caveat[];
    salt: bigint;
    signature: string;
}

export interface DelegationContracts {
    delegationManager: string;
    statelessDeleGator: string;
    enforcers: Record<string, string>;
}

export const DELEGATION_TYPES = {
    Delegation: [
        { name: "delegate", type: "address" },
        { name: "delegator", type: "address" },
        { name: "authority", type: "bytes32" },
        { name: "caveats", type: "Caveat[]" },
        { name: "salt", type: "uint256" },
    ],
    Caveat: [
        { name: "enforcer", type: "address" },
        { name: "terms", type: "bytes" },
    ],
};

export type PermissionType =
    "native-token-allowance" | "native-token-periodic" | "erc20-token-allowance" | "erc20-token-periodic";

export interface PermissionSpec {
    type: PermissionType;
    /** Base units (wei for native). */
    amount: bigint;
    token?: string;
    periodSeconds?: number;
    startTimestamp?: number;
    allowedTargets?: string[];
    allowedMethods?: string[];
    maxValueWei?: bigint;
    validUntil?: number;
    maxCalls?: number;
}

const coder = AbiCoder.defaultAbiCoder();

function enforcer(contracts: DelegationContracts, name: string): string {
    const address = contracts.enforcers[name];
    if (!address) throw new Error(`${name} is not deployed/configured`);
    return getAddress(address);
}

const caveat = (enforcerAddress: string, terms: string): Caveat => ({ enforcer: enforcerAddress, terms, args: "0x" });

export function caveatsFor(
    spec: PermissionSpec,
    contracts: DelegationContracts,
    now = Math.floor(Date.now() / 1000),
): Caveat[] {
    if (spec.amount <= 0n) throw new Error("permission amount must be greater than zero");
    const start = BigInt(spec.startTimestamp ?? now);
    const period = BigInt(spec.periodSeconds ?? 86_400);
    if ((spec.type === "native-token-periodic" || spec.type === "erc20-token-periodic") && period <= 0n)
        throw new Error("period must be positive");
    const out: Caveat[] = [];
    switch (spec.type) {
        case "native-token-allowance":
            out.push(
                caveat(
                    enforcer(contracts, "NativeTokenTransferAmountEnforcer"),
                    coder.encode(["uint256"], [spec.amount]),
                ),
            );
            break;
        case "native-token-periodic":
            out.push(
                caveat(
                    enforcer(contracts, "NativeTokenPeriodTransferEnforcer"),
                    solidityPacked(["uint256", "uint256", "uint256"], [spec.amount, period, start]),
                ),
            );
            break;
        case "erc20-token-allowance":
            if (!spec.token) throw new Error("erc20 permissions need a token");
            out.push(
                caveat(
                    enforcer(contracts, "ERC20TransferAmountEnforcer"),
                    solidityPacked(["address", "uint256"], [getAddress(spec.token), spec.amount]),
                ),
            );
            break;
        case "erc20-token-periodic":
            if (!spec.token) throw new Error("erc20 permissions need a token");
            out.push(
                caveat(
                    enforcer(contracts, "ERC20PeriodTransferEnforcer"),
                    solidityPacked(
                        ["address", "uint256", "uint256", "uint256"],
                        [getAddress(spec.token), spec.amount, period, start],
                    ),
                ),
            );
            break;
    }
    if (spec.allowedTargets?.length) {
        out.push(
            caveat(
                enforcer(contracts, "AllowedTargetsEnforcer"),
                solidityPacked(
                    spec.allowedTargets.map(() => "address"),
                    spec.allowedTargets.map((t) => getAddress(t)),
                ),
            ),
        );
    }
    if (spec.allowedMethods?.length) {
        const selectors = spec.allowedMethods.map((m) => (/^0x[0-9a-fA-F]{8}$/.test(m) ? m : id(m).slice(0, 10)));
        out.push(
            caveat(
                enforcer(contracts, "AllowedMethodsEnforcer"),
                solidityPacked(
                    selectors.map(() => "bytes4"),
                    selectors,
                ),
            ),
        );
    }
    if (spec.maxValueWei !== undefined)
        out.push(caveat(enforcer(contracts, "ValueLteEnforcer"), coder.encode(["uint256"], [spec.maxValueWei])));
    if (spec.validUntil)
        out.push(
            caveat(
                enforcer(contracts, "TimestampEnforcer"),
                solidityPacked(["uint128", "uint128"], [0, spec.validUntil]),
            ),
        );
    if (spec.maxCalls)
        out.push(caveat(enforcer(contracts, "LimitedCallsEnforcer"), coder.encode(["uint256"], [spec.maxCalls])));
    return out;
}

export function newDelegation(delegator: string, delegate: string, caveats: Caveat[]): Delegation {
    return {
        delegate: getAddress(delegate),
        delegator: getAddress(delegator),
        authority: ROOT_AUTHORITY,
        caveats,
        salt: BigInt(hexlify(randomBytes(8))),
        signature: "0x",
    };
}

export function delegationDomain(chainId: number, delegationManager: string) {
    return { name: "DelegationManager", version: "1", chainId, verifyingContract: getAddress(delegationManager) };
}

/** Message for EIP-712 signing (caveat `args` are not signed). */
export function delegationMessage(delegation: Delegation) {
    return {
        delegate: delegation.delegate,
        delegator: delegation.delegator,
        authority: delegation.authority,
        caveats: delegation.caveats.map((c) => ({ enforcer: c.enforcer, terms: c.terms })),
        salt: delegation.salt,
    };
}

const DELEGATION_TUPLE =
    "tuple(address delegate, address delegator, bytes32 authority, tuple(address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature)";

function tupleOf(d: Delegation) {
    return [
        d.delegate,
        d.delegator,
        d.authority,
        d.caveats.map((c) => [c.enforcer, c.terms, c.args]),
        d.salt,
        d.signature,
    ];
}

/** Permission context for redeemDelegations: abi.encode(Delegation[]), leaf first. */
export function encodePermissionContext(chain: Delegation[]): string {
    return coder.encode([`${DELEGATION_TUPLE}[]`], [chain.map(tupleOf)]);
}

export function decodePermissionContext(context: string): Delegation[] {
    const [list] = coder.decode([`${DELEGATION_TUPLE}[]`], context);
    return (list as unknown[][]).map((d) => ({
        delegate: getAddress(d[0] as string),
        delegator: getAddress(d[1] as string),
        authority: d[2] as string,
        caveats: (d[3] as unknown[][]).map((c) => ({
            enforcer: getAddress(c[0] as string),
            terms: c[1] as string,
            args: c[2] as string,
        })),
        salt: BigInt(d[4] as bigint),
        signature: d[5] as string,
    }));
}

/** ExecutionLib.encodeSingle: packed(target, value, callData). */
export function encodeSingleExecution(target: string, value: bigint, data: string): string {
    return solidityPacked(["address", "uint256", "bytes"], [getAddress(target), value, data]);
}

/** ExecutionLib.encodeBatch: abi.encode(Execution[]). */
export function encodeBatchExecution(calls: Array<{ to: string; value: bigint; data: string }>): string {
    return coder.encode(
        ["tuple(address target, uint256 value, bytes callData)[]"],
        [calls.map((c) => [getAddress(c.to), c.value, c.data])],
    );
}

/** Self-call that runs `calls` atomically from a 7702-delegated EOA (ERC-7821 style batch mode). */
export function batchCalldata(calls: Array<{ to: string; value: bigint; data: string }>): string {
    return STATELESS_DELEGATOR.encodeFunctionData("execute(bytes32,bytes)", [
        MODE_BATCH_DEFAULT,
        encodeBatchExecution(calls),
    ]);
}

export function redeemCalldata(chain: Delegation[], target: string, value: bigint, data: string): string {
    return DELEGATION_MANAGER.encodeFunctionData("redeemDelegations", [
        [encodePermissionContext(chain)],
        [MODE_SINGLE_DEFAULT],
        [encodeSingleExecution(target, value, data)],
    ]);
}

export function disableCalldata(delegation: Delegation): string {
    return DELEGATION_MANAGER.encodeFunctionData("disableDelegation", [tupleOf(delegation)]);
}

export function serializeDelegation(d: Delegation) {
    return { ...d, salt: d.salt.toString() };
}

export function parseDelegation(value: unknown): Delegation {
    const v = value as Record<string, unknown>;
    if (!v || typeof v !== "object") throw new Error("delegation must be an object");
    const caveats = Array.isArray(v.caveats) ? v.caveats : [];
    return {
        delegate: getAddress(String(v.delegate)),
        delegator: getAddress(String(v.delegator)),
        authority: String(v.authority ?? ROOT_AUTHORITY),
        caveats: caveats.map((c) => {
            const cc = c as Record<string, unknown>;
            return {
                enforcer: getAddress(String(cc.enforcer)),
                terms: String(cc.terms),
                args: String(cc.args ?? "0x"),
            };
        }),
        salt: BigInt(String(v.salt)),
        signature: String(v.signature),
    };
}
