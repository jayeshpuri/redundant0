import { join } from "node:path";
import { formatEther } from "ethers";

import { serializedApproval } from "./approval.ts";
import { ContactBookError, fileEnsPins, loadContacts, resolveRecipient, warningValue } from "./contacts.ts";
import { drafts, newDraft, serializeDraft, type Draft } from "./draft.ts";
import { canApprove, canBroadcast } from "./lifecycle.ts";
import { evaluatePolicy, type EvaluationContext, type PaymentProposal, type PolicyDecision } from "./policy.schema.ts";
import { requestPolicyUpdate } from "./policy-update-client.ts";
import { changesForDenial, type PolicyUpdateAction } from "./policy-update.ts";
import type { LoadedPolicy } from "./policy.ts";
import { evaluationContext, tokenFor } from "./selection.ts";
import { notifyTerminal } from "./notify.ts";
import { auditBase, maybeMask, refreshPolicy, runtime, safeAudit } from "./state.ts";
import { amountUnit, SignedFieldMismatchError, type PreparedPayment } from "./wallet.ts";

export { drafts, serializeDraft };
export type { Draft };

let sendQueue: Promise<unknown> = Promise.resolve();

/** Serialize signing/broadcast so two drafts cannot take the same nonce. */
function serializedSend(draft: Draft): Promise<void> {
    const result = sendQueue.then(() => sendDraft(draft));
    sendQueue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

function announce(draft: Draft): void {
    const who = `${draft.amount} ${draft.token} to ${draft.contactName}`;
    if (draft.status === "sent") {
        notifyTerminal("Pi wallet: payment sent", who);
        return;
    }
    if (
        draft.status === "denied" ||
        draft.status === "declined" ||
        draft.status === "expired" ||
        draft.status === "failed"
    ) {
        notifyTerminal(`Pi wallet: payment ${draft.status}`, who);
    }
}

/**
 * A declined update is not offered again until the policy or the action
 * changes, so a repeated model call cannot nag the human into widening a cap.
 */
const declinedUpdates = new Set<string>();

async function offerPolicyUpdate(
    decision: PolicyDecision,
    proposal: PaymentProposal,
    policy: LoadedPolicy,
    context: EvaluationContext,
    action: PolicyUpdateAction,
): Promise<boolean> {
    const changes = changesForDenial(decision, proposal, policy.policy, context);
    if (!changes) return false;
    const key = [
        policy.hash,
        decision.reasons.join(","),
        action.kind,
        action.amount,
        action.chainId,
        action.recipient,
    ].join("|");
    if (declinedUpdates.has(key)) return false;

    const result = await requestPolicyUpdate(
        { changes, reasons: decision.reasons, action },
        runtime.config.approvalTimeoutMs,
    );
    if (result?.applied) {
        declinedUpdates.clear();
        return true;
    }
    declinedUpdates.add(key);
    if (declinedUpdates.size > 200) declinedUpdates.delete(declinedUpdates.values().next().value!);
    return false;
}

export async function handlePreparePayment(args: {
    to: string;
    amount: string;
    token?: string;
    kind?: "transfer_eth" | "transfer_erc20";
    chainId?: number;
    sessionId?: string;
    memo?: string;
    /** Keep the MCP call open until the approval/broadcast task reaches a terminal state. */
    waitForFinal?: boolean;
}): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
    const started = Date.now();
    const wallet = runtime.wallet;
    if (!wallet) {
        return reply(
            { status: "failed", message: `wallet not configured: ${runtime.startupError ?? "unknown error"}` },
            true,
        );
    }
    // /networks switches and RPC edits reach this server through networks.json.
    // Adopt them (wire-verified) BEFORE building a draft: a payment always
    // targets the chain the user chose, never a provider the server happens
    // to still hold from before the edit. Execution additionally refuses any
    // drift between the prepared draft and the active chain.
    await wallet.syncFromDisk();
    if (!wallet.connected) {
        return reply(
            {
                status: "failed",
                reasons: ["network_disconnected"],
                message:
                    wallet.error ??
                    `Wallet is not connected to ${wallet.activeNetwork.name} (chain ${wallet.chainId}).`,
            },
            true,
        );
    }
    if (args.chainId !== undefined && args.chainId !== wallet.chainId) {
        return reply(
            {
                status: "failed",
                reasons: ["network_mismatch"],
                message: `Wallet is on chain ${wallet.chainId} (${wallet.activeNetwork.name}); call wallet_switch_network with chainId ${args.chainId} first.`,
            },
            true,
        );
    }
    const chainId = wallet.chainId;
    const networkName = wallet.activeNetwork.name;
    let policy = refreshPolicy();
    if (!policy) {
        return reply(
            {
                status: "denied",
                reasons: ["policy_unavailable"],
                message: runtime.policyError ?? "Signed policy is unavailable; every payment is denied.",
            },
            true,
        );
    }
    // "send 20" names no asset. Guessing ETH would turn an ambiguous request
    // into a native transfer the user never asked for, so ask instead.
    if (args.token === undefined && args.kind === undefined && amountUnit(args.amount) === undefined) {
        const nativeSymbol = wallet.activeNetwork.nativeSymbol;
        const candidates = [
            nativeSymbol,
            ...policy.policy.tokens.filter((entry) => entry.chainId === chainId).map((entry) => entry.symbol),
        ];
        safeAudit({
            ...auditBase(`clarify-${started}`),
            event: "needs_clarification",
            network: { chainId, name: networkName },
            resolution: { input: args.amount, warnings: ["token_unspecified"] },
        });
        return reply({
            status: "needs_clarification",
            reasons: ["token_unspecified"],
            message: `No token given for amount '${args.amount}'. Ask the user which token to send, then call again with token set (or an amount like '20 USDC').`,
            candidates,
        });
    }
    const selected = tokenFor(
        args.token ?? amountUnit(args.amount),
        args.kind,
        chainId,
        wallet.activeNetwork.nativeSymbol,
    );
    if (!selected) {
        return reply(
            {
                status: "denied",
                reasons: ["token_not_allowed"],
                message: "Token is not in the signed policy allowlist for this chain.",
            },
            true,
        );
    }

    let contacts;
    try {
        contacts = loadContacts(runtime.config.contactbookFile);
    } catch (error) {
        return reply(
            {
                status: "failed",
                message: error instanceof ContactBookError ? error.message : String(error),
            },
            true,
        );
    }

    const resolution = await resolveRecipient(args.to, {
        contacts,
        chainId,
        resolveEns: wallet.resolveName.bind(wallet),
        ensPins: fileEnsPins(join(runtime.config.walletDir, "ens-pins.json")),
        allowNames: false,
        allowRailgun: false,
        addressKind: "evm",
    });

    const draft = newDraft({
        kind: selected.kind,
        chainId,
        networkName,
        token: selected.symbol,
        amount: args.amount,
        recipient: resolution.address ?? args.to,
        contactName: resolution.contactName,
        sessionId: args.sessionId,
        memo: args.memo,
    });
    draft.resolution = resolution;
    draft.warnings = resolution.warnings;
    draft.candidates = resolution.candidates;

    if (resolution.needsClarification || !resolution.address) {
        // A 0zk is not ambiguous, just the wrong route: deny and name the right tool.
        // A saved ENS contact that now resolves elsewhere is refused outright: retrying cannot fix it.
        const ensChanged = resolution.warnings.includes("contact_ens_changed");
        const pinsUnreadable = resolution.warnings.includes("ens_pins_unreadable");
        draft.status =
            resolution.warnings.includes("railgun_address_needs_shield_or_private_transfer") ||
            ensChanged ||
            pinsUnreadable
                ? "denied"
                : "needs_clarification";
        draft.message = ensChanged
            ? `The saved contact ${resolution.contactName}'s ENS name now resolves to ${warningValue(resolution.warnings, "ens_now")}, not ${warningValue(resolution.warnings, "ens_pinned")} as when it was first used. Nothing was prepared: the network's answer may be false, or the name changed hands. Tell the user; if the change is expected, they re-save the contact in /contacts.`
            : pinsUnreadable
              ? "The wallet's ENS pin file could not be read, so a saved ENS contact cannot be checked. Nothing was prepared; tell the user."
              : resolution.warnings.includes("railgun_address_needs_shield_or_private_transfer")
                ? "That is a private 0zk address, which a public transfer cannot pay. From public funds use `shield` with this 0zk as the recipient; from shielded funds use `private_transfer`."
                : resolution.warnings.includes("recipient_must_be_address_or_ens")
                  ? "Recipient must be a 0x address or an ENS name. Contact names are handled by the contact book, not the wallet."
                  : "Recipient is ambiguous or unknown; ask the user to choose.";
        drafts.set(draft.id, draft);
        safeAudit({
            ...auditBase(draft.id),
            event: "needs_clarification",
            resolution: { source: resolution.source, input: resolution.input, warnings: resolution.warnings },
        });
        return reply(serializeDraft(draft));
    }

    let prepared: PreparedPayment;
    try {
        prepared = await wallet.prepare({
            kind: selected.kind,
            to: resolution.address,
            amount: args.amount,
            tokenAddress: selected.token?.address,
            tokenSymbol: selected.symbol,
            tokenDecimals: selected.decimals,
        });
    } catch (error) {
        draft.status = "failed";
        draft.message = error instanceof Error ? error.message : String(error);
        draft.reasons = ["prepare_failed"];
        // An empty or short wallet is normal on a new machine: say how to fix it,
        // and open no approval window.
        // The RPC's own error (gas estimation) is a raw dump of the transaction:
        // replace it with one plain sentence.
        const rpcShortfall =
            (error as { code?: unknown }).code === "INSUFFICIENT_FUNDS" || /insufficient funds/i.test(draft.message);
        if (rpcShortfall && !/^Insufficient /.test(draft.message)) {
            draft.message = `Insufficient ${wallet.activeNetwork.nativeSymbol} in ${wallet.address} for this payment plus network fees`;
        }
        if (/^Insufficient /.test(draft.message)) {
            draft.reasons = ["insufficient_funds"];
            draft.message +=
                chainId === 11155111
                    ? `. Fund ${wallet.address} with Sepolia test ETH (e.g. https://cloud.google.com/application/web3/faucet/ethereum/sepolia; USDC: https://faucet.circle.com), then try again.`
                    : `. Fund ${wallet.address} on ${networkName}, then try again.`;
        }
        drafts.set(draft.id, draft);
        safeAudit({ ...auditBase(draft.id), event: "failure", error: draft.message });
        announce(draft);
        return reply(serializeDraft(draft), true);
    }

    const proposal: PaymentProposal = {
        // prepare() only builds payments; contract_call comes from agent tools.
        kind: prepared.kind as PaymentProposal["kind"],
        token: selected.symbol,
        amountWei: prepared.value,
        recipient: resolution.address,
        sessionId: args.sessionId,
    };
    draft.proposal = proposal;
    draft.prepared = prepared;
    draft.amount = prepared.amount;

    let context: EvaluationContext;
    let decision: PolicyDecision;
    try {
        context = evaluationContext(prepared, resolution, args.sessionId);
        decision = evaluatePolicy(proposal, policy.policy, context);
    } catch (error) {
        runtime.ledger.release(draft.id);
        draft.status = "failed";
        draft.reasons = ["policy_evaluation_failed"];
        draft.message = error instanceof Error ? error.message : String(error);
        safeAudit({ ...auditBase(draft.id), event: "failure", error: draft.message });
        announce(draft);
        return reply(serializeDraft(draft), true);
    }
    if (decision.action === "allow" && resolution.requiresWindow) {
        decision = { action: "clarify", reasons: ["recipient_requires_window"] };
    }

    // A denial is actionable: Pi can offer one human-confirmed, narrowly scoped
    // policy update. If it is signed, re-read and re-evaluate this same proposal
    // instead of making the user repeat the request.
    if (decision.action === "deny") {
        const action: PolicyUpdateAction = {
            kind: proposal.kind,
            amount: draft.amount,
            tokenSymbol: proposal.token,
            recipient: proposal.recipient,
            chainId,
            networkName,
            ...(args.sessionId ? { sessionId: args.sessionId } : {}),
        };
        const updated = await offerPolicyUpdate(decision, proposal, policy, context, action);
        if (updated) {
            const fresh = refreshPolicy();
            if (fresh) {
                policy = fresh;
                try {
                    decision = evaluatePolicy(proposal, fresh.policy, context);
                } catch {
                    decision = { action: "deny", reasons: ["policy_evaluation_failed"] };
                }
                if (decision.action === "allow" && resolution.requiresWindow) {
                    decision = { action: "clarify", reasons: ["recipient_requires_window"] };
                }
                safeAudit({ ...auditBase(draft.id), event: "policy_updated" });
            }
        }
    }
    draft.decision = decision;
    draft.reasons = decision.reasons;

    if (decision.action === "deny") {
        draft.status = "denied";
        draft.message = "Denied by the signed policy. Adjust it with /policy edit in Pi.";
        drafts.set(draft.id, draft);
        safeAudit({
            ...auditBase(draft.id),
            event: "policy_denied",
            proposal: { kind: proposal.kind, token: proposal.token, amountWei: proposal.amountWei.toString() },
            decision,
            elapsedMs: Date.now() - started,
        });
        announce(draft);
        return reply(serializeDraft(draft));
    }

    runtime.ledger.reserve(draft.id, prepared.value, prepared.tokenSymbol, prepared.chainId, args.sessionId);
    draft.status = "pending_approval";
    draft.disclosure.rpc = {
        chainId: prepared.chainId,
        networkName: draft.networkName,
        to: prepared.kind === "transfer_erc20" ? maybeMask(prepared.tokenAddress) : maybeMask(prepared.to),
        value: prepared.value.toString(),
        data: prepared.data,
        gasLimit: prepared.gasLimit.toString(),
        maxFeePerGas: prepared.maxFeePerGas.toString(),
    };
    draft.disclosure.remote = {
        avatar: policy.policy.disclosure.fetchAvatars ? "effigy.im (opt-in by policy)" : "none (local artwork)",
    };
    draft.disclosure.model = serializeDraft(draft);
    drafts.set(draft.id, draft);

    safeAudit({
        ...auditBase(draft.id),
        event: "prepare",
        proposal: {
            kind: proposal.kind,
            chainId: chainId,
            networkName,
            token: proposal.token,
            amountWei: proposal.amountWei.toString(),
            recipient: resolution.source,
        },
        decision,
        resolution: {
            source: resolution.source,
            address: resolution.address,
            warnings: resolution.warnings,
        },
        elapsedMs: Date.now() - started,
    });

    if (decision.action === "allow") {
        draft.approvedBy = "session";
        await serializedSend(draft);
        return reply(serializeDraft(draft));
    }

    const approvalTask = runApproval(draft, prepared, decision).catch((error: unknown) => {
        runtime.ledger.release(draft.id);
        draft.status = "failed";
        draft.message = error instanceof Error ? error.message : String(error);
        draft.reasons = ["internal_error"];
        safeAudit({ ...auditBase(draft.id), event: "failure", error: draft.message });
    });
    // Default: keep the call open through the user's decision so the agent can
    // report sent/declined in the same reply instead of asking whether they approved.
    if (args.waitForFinal !== false) await approvalTask;
    else void approvalTask;
    return reply(serializeDraft(draft));
}

/** The MCP call returns immediately; the window and broadcast run in the background. */
async function runApproval(draft: Draft, prepared: PreparedPayment, decision: PolicyDecision): Promise<void> {
    const approval = await serializedApproval({
        approvalMode: runtime.config.approvalMode,
        kind: draft.kind,
        amount: draft.amount,
        tokenSymbol: draft.token,
        tokenAddress: prepared.tokenAddress,
        calldataSummary: prepared.kind === "transfer_erc20" ? "transfer(address,uint256)" : "native transfer",
        requestedAt: draft.createdAt,
        recipient: draft.recipient,
        contactName: draft.contactName,
        recipientSource:
            draft.contactName === "Unknown recipient"
                ? undefined
                : draft.resolution?.source === "ens"
                  ? "ENS"
                  : "contact book",
        chainId: prepared.chainId,
        networkName: draft.networkName,
        feeEth: formatEther(prepared.feeWei),
        feeSymbol: prepared.nativeSymbol,
        payloadHash: prepared.payloadHash,
        memo: draft.memo,
        policyReasons: decision.reasons,
        warnings: draft.warnings,
        timeoutMs: runtime.config.approvalTimeoutMs,
    }).catch((error: unknown) => ({
        allowed: false as const,
        reason: "window_error" as const,
        details: error instanceof Error ? error.message : String(error),
    }));

    if (draft.status !== "pending_approval") return;

    if (!approval.allowed) {
        runtime.ledger.release(draft.id);
        draft.status = approval.reason === "timeout" ? "expired" : "declined";
        draft.message =
            approval.reason === "timeout"
                ? "Approval timed out."
                : approval.reason === "denied"
                  ? "The user declined the payment."
                  : `Confirmation failed: ${approval.details ?? approval.reason}`;
        draft.reasons = [approval.reason];
        safeAudit({ ...auditBase(draft.id), event: "approval", approval: approval.reason });
        announce(draft);
        return;
    }

    safeAudit({ ...auditBase(draft.id), event: "approval", approval: "approved" });
    draft.approvedBy = "window";
    await serializedSend(draft);
}

export async function sendDraft(draft: Draft): Promise<void> {
    const wallet = runtime.wallet;
    const loaded = refreshPolicy();
    if (!wallet || !loaded || !draft.prepared || !draft.proposal || !draft.resolution) {
        draft.status = "failed";
        draft.message = "Internal draft state is incomplete.";
        draft.reasons = ["draft_incomplete"];
        return;
    }
    if (!canApprove(draft.status)) {
        draft.status = "superseded";
        draft.message = "This draft is no longer pending; it cannot be replayed.";
        draft.reasons = ["superseded"];
        safeAudit({ ...auditBase(draft.id), event: "failure", error: "replay_attempt" });
        return;
    }
    if (draft.prepared.chainId !== wallet.chainId) {
        runtime.ledger.release(draft.id);
        draft.status = "failed";
        draft.reasons = ["network_changed"];
        draft.message = `Draft was prepared on chain ${draft.prepared.chainId}, but the wallet is now on chain ${wallet.chainId}.`;
        safeAudit({ ...auditBase(draft.id), event: "failure", error: "network_changed" });
        return;
    }
    if (draft.prepared.from.toLowerCase() !== wallet.address.toLowerCase()) {
        runtime.ledger.release(draft.id);
        draft.status = "failed";
        draft.reasons = ["account_changed"];
        draft.message = `Draft was approved for account ${draft.prepared.from}, but the active account is now ${wallet.address}; it was not sent.`;
        safeAudit({ ...auditBase(draft.id), event: "failure", error: "account_changed" });
        announce(draft);
        return;
    }
    if (Date.now() > draft.expiresAt) {
        runtime.ledger.release(draft.id);
        draft.status = "expired";
        draft.message = "Draft expired before broadcast.";
        draft.reasons = ["expired"];
        return;
    }

    let decision: PolicyDecision;
    try {
        decision = evaluatePolicy(
            draft.proposal,
            loaded.policy,
            evaluationContext(draft.prepared, draft.resolution!, draft.sessionId, draft.id),
        );
    } catch (error) {
        runtime.ledger.release(draft.id);
        draft.status = "failed";
        draft.reasons = ["policy_evaluation_failed"];
        draft.message = error instanceof Error ? error.message : String(error);
        safeAudit({ ...auditBase(draft.id), event: "failure", error: draft.message });
        announce(draft);
        return;
    }
    if (!canBroadcast(decision, draft.approvedBy)) {
        runtime.ledger.release(draft.id);
        draft.status = decision.action === "deny" ? "denied" : "failed";
        draft.decision = decision;
        draft.reasons = decision.action === "deny" ? decision.reasons : ["needs_approval"];
        draft.message =
            decision.action === "deny"
                ? "Denied by the signed policy at broadcast time."
                : "Policy now requires a human approval window; this session draft was not sent.";
        safeAudit({ ...auditBase(draft.id), event: "policy_denied", decision });
        announce(draft);
        return;
    }

    const { prepared, proposal, resolution } = draft;
    let txHash: string;
    let chargeStarted = false;
    let charged = false;
    try {
        txHash = await wallet.sendApproved(prepared, (hash) => {
            chargeStarted = true;
            runtime.ledger.locked(() => {
                if (
                    Date.now() > draft.expiresAt ||
                    runtime.wallet !== wallet ||
                    wallet.chainId !== prepared.chainId ||
                    wallet.address.toLowerCase() !== prepared.from.toLowerCase()
                )
                    throw new Error("Draft expired or the wallet changed; nothing was sent.");
                const latest = refreshPolicy();
                if (!latest) throw new Error("Signed policy is unavailable; nothing was sent.");
                decision = evaluatePolicy(
                    proposal,
                    latest.policy,
                    evaluationContext(prepared, resolution, draft.sessionId, draft.id),
                );
                if (!canBroadcast(decision, draft.approvedBy)) throw new Error("Policy changed before broadcast.");
                runtime.ledger.recordLocked({
                    ts: Date.now(),
                    id: draft.id,
                    kind: draft.kind,
                    chainId: prepared.chainId,
                    token: draft.token,
                    to: draft.recipient,
                    value: prepared.value.toString(),
                    fee: prepared.feeWei.toString(),
                    txHash: hash,
                    sessionId: draft.sessionId,
                });
            });
            charged = true;
        });
    } catch (error) {
        runtime.ledger.release(draft.id);
        draft.status = decision.action === "deny" ? "denied" : "failed";
        draft.reasons =
            decision.action === "deny"
                ? decision.reasons
                : [
                      error instanceof SignedFieldMismatchError
                          ? "signed_field_mismatch"
                          : chargeStarted && !charged
                            ? "spend_claim_failed"
                            : "broadcast_failed",
                  ];
        draft.message = error instanceof Error ? error.message : String(error);
        safeAudit({
            ...auditBase(draft.id),
            event: "failure",
            signedCheck: error instanceof SignedFieldMismatchError ? "mismatch" : "skipped",
            error: draft.message,
        });
        announce(draft);
        return;
    }

    draft.status = "sent";
    draft.txHash = txHash;
    draft.message = "Sent.";
    draft.disclosure.chain = {
        txHash,
        chainId: draft.prepared.chainId,
        networkName: draft.networkName,
        to: maybeMask(draft.recipient),
        value: draft.prepared.value.toString(),
        data: draft.prepared.data,
    };

    safeAudit({ ...auditBase(draft.id), event: "broadcast", signedCheck: "match", txHash });
    announce(draft);
}

export function settleDraft(id: string): Draft | undefined {
    const draft = drafts.get(id);
    if (!draft) return undefined;
    if (draft.status === "pending_approval" && Date.now() > draft.expiresAt) {
        runtime.ledger.release(draft.id);
        draft.status = "expired";
        draft.message = "Draft expired.";
        draft.reasons = ["expired"];
        safeAudit({ ...auditBase(draft.id), event: "failure", error: "expired" });
        announce(draft);
    }
    return draft;
}

function reply(value: unknown, isError = false) {
    return {
        content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
        ...(isError ? { isError: true } : {}),
    };
}
