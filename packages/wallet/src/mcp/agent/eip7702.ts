/**
 * EIP-7702 (type 4, "set code") transactions with ethers 6.13 primitives.
 *
 * ethers is pinned at 6.13.1 because the Railgun SDK shares it (and the Tor
 * gateway patches that single copy), and 6.13 cannot build type-4
 * transactions. This module encodes them directly:
 *   authorization digest = keccak256(0x05 || rlp([chainId, address, nonce]))
 *   tx signing hash      = keccak256(0x04 || rlp([chainId, nonce, maxPriorityFeePerGas,
 *                            maxFeePerGas, gasLimit, to, value, data, accessList,
 *                            authorizationList]))
 *   raw                  = 0x04 || rlp([...fields, yParity, r, s])
 */
import { SigningKey, concat, decodeRlp, encodeRlp, getAddress, keccak256, toBeHex, type BytesLike } from "ethers";

export interface Authorization {
    chainId: bigint;
    address: string;
    nonce: bigint;
    yParity: number;
    r: string;
    s: string;
}

export interface SetCodeTx {
    chainId: bigint;
    nonce: bigint;
    maxPriorityFeePerGas: bigint;
    maxFeePerGas: bigint;
    gasLimit: bigint;
    to: string;
    value: bigint;
    data: string;
    authorizationList: Authorization[];
}

/** RLP integer: minimal big-endian, empty for zero. */
function int(value: bigint | number): string {
    const n = BigInt(value);
    if (n < 0n) throw new Error("negative RLP integer");
    return n === 0n ? "0x" : toBeHex(n);
}

export function authorizationDigest(chainId: bigint, address: string, nonce: bigint): string {
    return keccak256(concat(["0x05", encodeRlp([int(chainId), getAddress(address), int(nonce)])]));
}

export function signAuthorization(key: SigningKey, chainId: bigint, address: string, nonce: bigint): Authorization {
    const sig = key.sign(authorizationDigest(chainId, address, nonce));
    return { chainId, address: getAddress(address), nonce, yParity: sig.yParity, r: sig.r, s: sig.s };
}

function fields(tx: SetCodeTx): Array<string | Array<unknown>> {
    return [
        int(tx.chainId),
        int(tx.nonce),
        int(tx.maxPriorityFeePerGas),
        int(tx.maxFeePerGas),
        int(tx.gasLimit),
        getAddress(tx.to),
        int(tx.value),
        tx.data,
        [], // access list
        tx.authorizationList.map((auth) => [
            int(auth.chainId),
            getAddress(auth.address),
            int(auth.nonce),
            int(auth.yParity),
            int(BigInt(auth.r)),
            int(BigInt(auth.s)),
        ]),
    ];
}

export function signingHash(tx: SetCodeTx): string {
    return keccak256(concat(["0x04", encodeRlp(fields(tx) as never)]));
}

export function signSetCodeTx(key: SigningKey, tx: SetCodeTx): { raw: string; hash: string } {
    const sig = key.sign(signingHash(tx));
    const raw = concat([
        "0x04",
        encodeRlp([...fields(tx), int(sig.yParity), int(BigInt(sig.r)), int(BigInt(sig.s))] as never),
    ]);
    return { raw, hash: keccak256(raw) };
}

/** Decode a raw type-4 transaction back into its fields (for the signed-field check). */
export function decodeSetCodeTx(raw: BytesLike): {
    to: string;
    value: bigint;
    data: string;
    chainId: bigint;
    authorizations: Array<{ chainId: bigint; address: string; nonce: bigint }>;
} {
    const hex = typeof raw === "string" ? raw : `0x${Buffer.from(raw).toString("hex")}`;
    if (!hex.startsWith("0x04")) throw new Error("not a type-4 transaction");
    const list = decodeRlp(`0x${hex.slice(4)}`) as string[] & unknown[];
    const big = (v: unknown) => (v === "0x" ? 0n : BigInt(v as string));
    return {
        chainId: big(list[0]),
        to: getAddress(list[5] as string),
        value: big(list[6]),
        data: list[7] as string,
        authorizations: (list[9] as unknown as string[][]).map((auth) => ({
            chainId: big(auth[0]),
            address: getAddress(auth[1]!),
            nonce: big(auth[2]),
        })),
    };
}

/** Code of an EOA delegated with EIP-7702: 0xef0100 || implementation. */
export function delegatedTo(code: string): string | undefined {
    const lower = code.toLowerCase();
    return lower.startsWith("0xef0100") && lower.length === 48 ? getAddress(`0x${lower.slice(8)}`) : undefined;
}
