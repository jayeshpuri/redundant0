/**
 * The canonical digest that binds an approval to exactly one signing payload.
 *
 * Two kinds of field are distinguished, because they behave differently while
 * an approval card is open:
 *
 * - Immutable fields (account, chain, destination, value, calldata, nonce,
 *   typed-data digest) go into the digest. If any of them differs at signing
 *   time the digest differs and the draft is discarded.
 * - The fee is approved as an upper BOUND. Gas can be re-estimated while the
 *   user reads the card; the final transaction must stay at or below every
 *   component of the bound the user saw. Anything above it needs a new
 *   approval.
 *
 * Encoding is ABI encoding, not packed encoding: every field is
 * length-prefixed, so no two different requests can produce the same
 * preimage.
 */
import { AbiCoder, TypedDataEncoder, getAddress, keccak256, toUtf8Bytes } from "ethers";

const coder = AbiCoder.defaultAbiCoder();

/** Bumped if the encoding below ever changes, so old digests cannot be replayed. */
export const DIGEST_DOMAIN = "pi-wallet/approved-signing-request/v1";

export interface FeeBound {
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  /** gasLimit * maxFeePerGas, i.e. the worst case the user was shown. */
  maxFeeWei: bigint;
}

export type SigningRequest =
  | {
      kind: "transaction";
      account: string;
      chainId: number;
      /** The actual transaction target (token contract for an ERC-20 transfer). */
      to: string;
      value: bigint;
      data: string;
      /** Assigned at send time; bound once known. */
      nonce?: number;
      feeBound: FeeBound;
    }
  | {
      kind: "message";
      account: string;
      chainId: number;
      /** 0x-prefixed hex of the exact bytes to be signed. */
      message: string;
    }
  | {
      kind: "typed_data";
      account: string;
      chainId: number;
      /** EIP-712 digest: exactly the 32 bytes that will be signed. */
      digest: string;
    }
  | {
      kind: "authorization";
      account: string;
      chainId: number;
      /** EIP-7702 implementation the account delegates to (zero clears it). */
      implementation: string;
      nonce: number;
    };

export type SigningKind = SigningRequest["kind"];

function address(value: string): string {
  return getAddress(value);
}

function hex(value: string, label: string): string {
  const normalized = (value || "0x").toLowerCase();
  if (!/^0x([0-9a-f]{2})*$/.test(normalized)) {
    throw new Error(`${label} must be 0x-prefixed hex bytes`);
  }
  return normalized;
}

/**
 * The 32-byte commitment stored with the pending draft and recomputed before
 * signing. The fee bound is deliberately NOT part of it; `withinFeeBound`
 * enforces that separately.
 */
export function canonicalDigest(request: SigningRequest): string {
  const domain = keccak256(toUtf8Bytes(DIGEST_DOMAIN));
  switch (request.kind) {
    case "transaction":
      return keccak256(
        coder.encode(
          ["bytes32", "string", "address", "uint256", "address", "uint256", "bytes", "int256"],
          [
            domain,
            "transaction",
            address(request.account),
            BigInt(request.chainId),
            address(request.to),
            request.value,
            hex(request.data, "calldata"),
            // -1 until the nonce is assigned, so an unassigned nonce can never
            // be confused with nonce 0.
            request.nonce === undefined ? -1n : BigInt(request.nonce),
          ],
        ),
      );
    case "message":
      return keccak256(
        coder.encode(
          ["bytes32", "string", "address", "uint256", "bytes"],
          [domain, "message", address(request.account), BigInt(request.chainId), hex(request.message, "message")],
        ),
      );
    case "typed_data":
      return keccak256(
        coder.encode(
          ["bytes32", "string", "address", "uint256", "bytes32"],
          [domain, "typed_data", address(request.account), BigInt(request.chainId), request.digest],
        ),
      );
    case "authorization":
      return keccak256(
        coder.encode(
          ["bytes32", "string", "address", "uint256", "address", "uint256"],
          [
            domain,
            "authorization",
            address(request.account),
            BigInt(request.chainId),
            address(request.implementation),
            BigInt(request.nonce),
          ],
        ),
      );
  }
}

/** The EIP-712 digest a typed-data request must commit to. */
export function typedDataDigest(
  domain: Record<string, unknown>,
  types: Record<string, Array<{ name: string; type: string }>>,
  message: Record<string, unknown>,
): string {
  const { EIP712Domain: _ignored, ...rest } = types;
  return TypedDataEncoder.hash(domain as never, rest, message);
}

/** Same request with the nonce filled in; used once the nonce is assigned. */
export function withNonce(request: SigningRequest, nonce: number): SigningRequest {
  if (request.kind === "transaction") return { ...request, nonce };
  if (request.kind === "authorization") return { ...request, nonce };
  return request;
}

export function feeBoundFor(
  gasLimit: bigint,
  maxFeePerGas: bigint,
  maxPriorityFeePerGas: bigint | undefined,
): FeeBound {
  return {
    gasLimit,
    maxFeePerGas,
    maxPriorityFeePerGas: maxPriorityFeePerGas ?? 0n,
    maxFeeWei: gasLimit * maxFeePerGas,
  };
}

export interface FeeCheck {
  ok: boolean;
  /** The component that exceeded the approved bound, for the refusal message. */
  exceeded?: "gasLimit" | "maxFeePerGas" | "maxPriorityFeePerGas" | "maxFeeWei";
}

/** True when `actual` costs no more than the bound on every axis. */
export function withinFeeBound(actual: FeeBound, bound: FeeBound): FeeCheck {
  if (actual.gasLimit > bound.gasLimit) return { ok: false, exceeded: "gasLimit" };
  if (actual.maxFeePerGas > bound.maxFeePerGas) return { ok: false, exceeded: "maxFeePerGas" };
  if (actual.maxPriorityFeePerGas > bound.maxPriorityFeePerGas) {
    return { ok: false, exceeded: "maxPriorityFeePerGas" };
  }
  if (actual.maxFeeWei > bound.maxFeeWei) return { ok: false, exceeded: "maxFeeWei" };
  return { ok: true };
}

/**
 * A request the user has approved: the payload, its digest, and the one-time
 * id that the password prompt for this payload must quote.
 */
export interface ApprovedRequest {
  id: string;
  request: SigningRequest;
  digest: string;
  approvedAt: number;
  /** Human-readable summary shown in the password prompt. Never secret. */
  summary: string;
}

export class PayloadMismatchError extends Error {
  readonly field: string;

  constructor(field: string) {
    super(
      `The transaction to be signed no longer matches what you approved (${field}); nothing was signed or broadcast.`,
    );
    this.name = "PayloadMismatchError";
    this.field = field;
  }
}
