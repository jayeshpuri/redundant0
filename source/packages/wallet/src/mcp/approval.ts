import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ApprovalMode } from "./config.ts";
import { APPROVE, approvalReply, privateWalletConnection } from "./private-channel.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const TTY_PATH = join(HERE, "tty-approval.mjs");

export interface ApprovalRequest {
    approvalMode: ApprovalMode;
    /** agent_action: signatures, raw transactions, swaps, x402, delegations, mode/account changes. */
    kind: "transfer_eth" | "transfer_erc20" | "agent_action";
    /** agent_action only: window title and one line per fact the user must see. */
    actionTitle?: string;
    actionLines?: string[];
    amount: string;
    tokenSymbol: string;
    tokenAddress?: string;
    calldataSummary?: string;
    requestedAt: number;
    recipient: string;
    contactName: string;
    recipientSource?: string;
    chainId: number;
    networkName: string;
    /** Native gas cap for shielded actions; token broadcaster fee goes in tokenFee. */
    feeEth: string;
    feeSymbol: string;
    tokenFee?: string;
    simulation?: string;
    payloadHash: string;
    memo?: string;
    policyReasons: string[];
    warnings: string[];
    timeoutMs: number;
}

export interface ApprovalResult {
    allowed: boolean;
    reason: "approved" | "denied" | "timeout" | "window_error" | "invalid_response";
    details?: string;
}

/** The JSON the approval child reads on stdin (exported so tests pin the wire format). */
export function approvalPayload(request: ApprovalRequest): string {
    return JSON.stringify({
        kind: request.kind,
        actionTitle: request.actionTitle,
        actionLines: request.actionLines,
        amount: request.amount,
        tokenSymbol: request.tokenSymbol,
        tokenAddress: request.tokenAddress,
        calldataSummary: request.calldataSummary,
        requestedAt: request.requestedAt,
        requestedRecipient: request.recipient,
        contactName: request.contactName,
        recipientSource: request.recipientSource,
        address: request.recipient,
        chain: `eip155:${request.chainId}`,
        networkName: request.networkName,
        feeEth: request.feeEth,
        feeSymbol: request.feeSymbol,
        tokenFee: request.tokenFee,
        simulation: request.simulation,
        payloadHash: request.payloadHash,
        memo: request.memo,
        policyReasons: request.policyReasons,
        warnings: request.warnings,
    });
}

function runApprovalChild(script: string, request: ApprovalRequest): Promise<ApprovalResult> {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [script], {
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
        });
        let stdout = "";
        let stderr = "";
        let settled = false;

        const finish = (result: ApprovalResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };

        const readDecision = (): boolean => {
            for (const line of stdout.split(/\r?\n/)) {
                if (!line.trim()) continue;
                try {
                    const parsed = JSON.parse(line) as { allowed?: unknown };
                    if (typeof parsed.allowed === "boolean") {
                        finish({
                            allowed: parsed.allowed,
                            reason: parsed.allowed ? "approved" : "denied",
                        });
                        return true;
                    }
                } catch {
                    // Wait for a complete protocol line.
                }
            }
            return false;
        };

        const timer = setTimeout(() => {
            child.kill();
            finish({ allowed: false, reason: "timeout" });
        }, request.timeoutMs);

        child.stdout?.on("data", (chunk) => {
            stdout += chunk.toString();
            readDecision();
        });
        child.stderr?.on("data", (chunk) => {
            stderr = `${stderr}${chunk.toString()}`.slice(-1_000);
        });
        child.stdin?.on("error", (error) => {
            finish({ allowed: false, reason: "window_error", details: error.message });
        });
        child.on("error", (error) => {
            finish({ allowed: false, reason: "window_error", details: error.message });
        });
        child.on("exit", (code) => {
            if (readDecision()) return;
            finish({
                allowed: false,
                reason: code === 0 ? "invalid_response" : "window_error",
                details: stderr.trim() || `approval process exited with code ${String(code)}`,
            });
        });
        child.stdin?.end(approvalPayload(request));
    });
}

export async function requestApproval(request: ApprovalRequest): Promise<ApprovalResult> {
    if (request.approvalMode === "tty") return runApprovalChild(TTY_PATH, request);
    const connection = privateWalletConnection(APPROVE);
    if (!connection) {
        return { allowed: false, reason: "window_error", details: "No private approval connection to Pi." };
    }
    try {
        const { allowed } = await connection.request(
            { method: APPROVE, params: { ...request } },
            approvalReply,
            { timeout: request.timeoutMs },
        );
        return { allowed, reason: allowed ? "approved" : "denied" };
    } catch {
        return { allowed: false, reason: "window_error", details: "Pi approval failed or timed out." };
    }
}

let approvalQueue: Promise<unknown> = Promise.resolve();

/** Serialize windows so two payments cannot ask for approval at the same time. */
export function serializedApproval(request: ApprovalRequest): Promise<ApprovalResult> {
    const result = approvalQueue.then(() => requestApproval(request));
    approvalQueue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}
