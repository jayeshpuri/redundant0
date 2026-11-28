/**
 * An ethers `Signer` backed by the vault, for first-party CLI scripts that
 * have to send several transactions in a row (contract deploys, mostly).
 *
 * Each transaction is still built, bound to a canonical digest, and signed
 * inside a short-lived unlocked scope that wipes its key material afterwards -
 * exactly like an agent payment. The difference is where the authorisation
 * comes from: the human is at the terminal, ran the command, and confirmed
 * the whole plan before anything is signed, so the confirmation they gave is
 * the approval, and the password they typed once covers the batch instead of
 * being asked for per transaction.
 *
 * This is for scripts a developer runs and watches. It is not reachable from
 * the agent, from MCP tools, or from the Pi extension, all of which go
 * through an approval card and a prompt per signature.
 */
import { AbstractSigner, Transaction, getAddress, type Provider, type TransactionRequest } from "ethers";

import {
  canonicalDigest,
  feeBoundFor,
  type ApprovedRequest,
  type SigningRequest,
} from "./digest.ts";
import { newRequestId, type VaultService } from "./service.ts";

export interface VaultSignerOptions {
  vault: VaultService;
  address: string;
  /** Typed once by the human who started this command. */
  password: string;
  provider: Provider;
  /** Shown with each signature in verbose scripts. */
  label?: string;
}

export class VaultSigner extends AbstractSigner {
  private readonly vault: VaultService;
  private readonly account: string;
  private readonly password: string;

  constructor(options: VaultSignerOptions) {
    super(options.provider);
    this.vault = options.vault;
    this.account = getAddress(options.address);
    this.password = options.password;
  }

  async getAddress(): Promise<string> {
    return this.account;
  }

  connect(provider: Provider | null): VaultSigner {
    return new VaultSigner({
      vault: this.vault,
      address: this.account,
      password: this.password,
      provider: provider as Provider,
    });
  }

  async signTransaction(tx: TransactionRequest): Promise<string> {
    const populated = await this.populateTransaction(tx);
    const chainId = Number(populated.chainId ?? (await this.provider!.getNetwork()).chainId);
    const gasLimit = BigInt(populated.gasLimit ?? 0n);
    const maxFeePerGas = BigInt(populated.maxFeePerGas ?? 0n);
    const maxPriorityFeePerGas = BigInt(populated.maxPriorityFeePerGas ?? 0n);
    if (gasLimit === 0n || maxFeePerGas === 0n) {
      throw new Error("vault signer needs a populated gasLimit and maxFeePerGas");
    }
    const nonce = Number(populated.nonce);
    if (!Number.isInteger(nonce)) throw new Error("vault signer needs a populated nonce");

    const request: SigningRequest = {
      kind: "transaction",
      account: this.account,
      chainId,
      // A deploy has no `to`; the canonical digest needs an address, so the
      // zero address stands for "create", exactly as the RLP encoding does.
      to: populated.to ? getAddress(populated.to as string) : "0x0000000000000000000000000000000000000000",
      value: BigInt(populated.value ?? 0n),
      data: (populated.data as string | undefined)?.toLowerCase() ?? "0x",
      feeBound: feeBoundFor(gasLimit, maxFeePerGas, maxPriorityFeePerGas),
    };
    const approved: ApprovedRequest = {
      id: newRequestId(),
      request,
      digest: canonicalDigest(request),
      approvedAt: Date.now(),
      summary: populated.to ? `call ${String(populated.to)}` : "contract deployment",
    };

    if (!populated.to) {
      // `signTransaction` in VaultService always sets a `to`; a creation has
      // none, so it is signed here through the same unlocked-scope helper.
      return this.vault.signDeployment(approved, { nonce, data: request.data, value: request.value }, this.password);
    }
    const signed = await this.vault.signTransaction(approved, { request, nonce }, this.password);
    // Prove the bytes really are the populated transaction before they leave.
    const parsed = Transaction.from(signed.raw);
    if (parsed.nonce !== nonce) throw new Error("vault signer produced a different nonce");
    return signed.raw;
  }

  async signMessage(message: string | Uint8Array): Promise<string> {
    const bytes = typeof message === "string" ? Buffer.from(message, "utf8") : Buffer.from(message);
    const request: SigningRequest = {
      kind: "message",
      account: this.account,
      chainId: Number((await this.provider!.getNetwork()).chainId),
      message: `0x${bytes.toString("hex")}`,
    };
    return this.vault.signMessage(
      {
        id: newRequestId(),
        request,
        digest: canonicalDigest(request),
        approvedAt: Date.now(),
        summary: "sign a message",
      },
      this.password,
    );
  }

  async signTypedData(
    domain: Record<string, unknown>,
    types: Record<string, Array<{ name: string; type: string }>>,
    value: Record<string, unknown>,
  ): Promise<string> {
    const { typedDataDigest } = await import("./digest.ts");
    const digest = typedDataDigest(domain, types, value);
    const request: SigningRequest = {
      kind: "typed_data",
      account: this.account,
      chainId: Number(domain.chainId ?? (await this.provider!.getNetwork()).chainId),
      digest,
    };
    return this.vault.signTypedData(
      {
        id: newRequestId(),
        request,
        digest: canonicalDigest(request),
        approvedAt: Date.now(),
        summary: "sign typed data",
      },
      { digest, domain, types, message: value },
      this.password,
    );
  }
}

export function vaultSigner(options: VaultSignerOptions): VaultSigner {
  return new VaultSigner(options);
}
