import { randomBytes } from "node:crypto";
import { formatEther } from "ethers";

import type { RecipientResolution } from "./contacts.ts";
import type { ApprovalChannel, DraftStatus } from "./lifecycle.ts";
import { shouldPrune } from "./lifecycle.ts";
import type { PaymentProposal, PolicyDecision } from "./policy.schema.ts";
import { maybeMask, runtime } from "./state.ts";
import type { PreparedPayment } from "./wallet.ts";

export interface Draft {
    id: string;
    status: DraftStatus;
    createdAt: number;
    expiresAt: number;
    message: string;
    kind: "transfer_eth" | "transfer_erc20";
    chainId: number;
    networkName: string;
    token: string;
    amount: string;
    recipient: string;
    contactName: string;
    approvedBy: ApprovalChannel;
    sessionId?: string;
    memo?: string;
    prepared?: PreparedPayment;
    proposal?: PaymentProposal;
    resolution?: RecipientResolution;
    decision?: PolicyDecision;
    reasons: string[];
    warnings: string[];
    candidates: Array<{ id: string; name: string; address: string }>;
    txHash?: string;
    disclosure: {
        model: Record<string, unknown>;
        rpc: Record<string, unknown>;
        chain: Record<string, unknown>;
        remote: Record<string, unknown>;
    };
}

export const drafts = new Map<string, Draft>();

export function pruneDrafts(now: number = Date.now(), maxAgeMs = 60 * 60 * 1000): void {
    for (const [id, draft] of drafts) {
        if (shouldPrune(draft.status, draft.createdAt, now, maxAgeMs)) {
            drafts.delete(id);
        }
    }
}

export function serializeDraft(draft: Draft): Record<string, unknown> {
    return {
        id: draft.id,
        status: draft.status,
        createdAt: draft.createdAt,
        expiresAt: draft.expiresAt,
        message: draft.message,
        kind: draft.kind,
        chainId: draft.chainId,
        networkName: draft.networkName,
        token: draft.token,
        amount: draft.amount,
        recipient: maybeMask(draft.recipient),
        contactName: draft.contactName,
        sessionId: draft.sessionId,
        memo: draft.memo,
        payloadHash: draft.prepared?.payloadHash,
        feeWei: draft.prepared?.feeWei.toString(),
        feeEth: draft.prepared ? formatEther(draft.prepared.feeWei) : undefined,
        decision: draft.decision,
        reasons: draft.reasons,
        warnings: draft.warnings,
        candidates: draft.candidates.map((candidate) => ({
            ...candidate,
            address: maybeMask(candidate.address),
        })),
        txHash: draft.txHash,
    };
}

export function newDraft(input: {
    kind: "transfer_eth" | "transfer_erc20";
    chainId: number;
    networkName: string;
    token: string;
    amount: string;
    recipient: string;
    contactName: string;
    sessionId?: string;
    memo?: string;
}): Draft {
    pruneDrafts();
    return {
        id: randomBytes(8).toString("hex"),
        status: "pending_approval",
        createdAt: Date.now(),
        expiresAt: Date.now() + runtime.config.draftTtlMs,
        message: "Waiting for the user to confirm in Pi.",
        kind: input.kind,
        chainId: input.chainId,
        networkName: input.networkName,
        token: input.token,
        amount: input.amount,
        recipient: input.recipient,
        contactName: input.contactName,
        approvedBy: "none",
        sessionId: input.sessionId,
        memo: input.memo,
        reasons: [],
        warnings: [],
        candidates: [],
        disclosure: { model: {}, rpc: {}, chain: {}, remote: {} },
    };
}
