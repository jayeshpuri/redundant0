/**
 * MCP-side client for the Pi policy-update prompt. The wallet server cannot
 * show a TUI, so it asks the local token-protected approval bridge to show the
 * diff and sign. No bridge (or any error) means the original denial stands:
 * a policy update is an opt-in refinement, never a way around the policy.
 */
import { existsSync, readFileSync } from "node:fs";

import { approvalBridgeFile, type ApprovalBridgeInfo } from "../bridge.ts";
import { validPolicyUpdateRequest, type PolicyUpdateRequest, type PolicyUpdateResult } from "./policy-update.ts";

export async function requestPolicyUpdate(
    request: PolicyUpdateRequest,
    timeoutMs: number,
): Promise<PolicyUpdateResult | undefined> {
    if (!validPolicyUpdateRequest(request)) return undefined;
    const file = approvalBridgeFile();
    if (!existsSync(file)) return undefined;

    let bridge: ApprovalBridgeInfo;
    try {
        bridge = JSON.parse(readFileSync(file, "utf8")) as ApprovalBridgeInfo;
        if (!bridge.url || !bridge.token) return undefined;
    } catch {
        return undefined;
    }

    try {
        const response = await fetch(`${bridge.url}/policy-update`, {
            method: "POST",
            headers: {
                authorization: `Bearer ${bridge.token}`,
                "content-type": "application/json",
            },
            body: JSON.stringify(request),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) return undefined;
        const body = (await response.json()) as Partial<PolicyUpdateResult>;
        if (typeof body.applied !== "boolean") return undefined;
        return {
            applied: body.applied,
            ...(typeof body.hash === "string" ? { hash: body.hash } : {}),
            ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        };
    } catch {
        return undefined;
    }
}
