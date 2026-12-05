import { privateWalletConnection, policyReply, UPDATE_POLICY } from "./private-channel.ts";
import { validPolicyUpdateRequest, type PolicyUpdateRequest, type PolicyUpdateResult } from "./policy-update.ts";

/** Only ask the parent Pi process. A failure leaves the original denial in place. */
export async function requestPolicyUpdate(
    request: PolicyUpdateRequest,
    timeoutMs: number,
): Promise<PolicyUpdateResult | undefined> {
    const connection = privateWalletConnection(UPDATE_POLICY);
    if (!connection || !validPolicyUpdateRequest(request)) return undefined;
    try {
        return await connection.request({ method: UPDATE_POLICY, params: { ...request } }, policyReply, {
            timeout: timeoutMs,
        });
    } catch {
        return undefined;
    }
}
