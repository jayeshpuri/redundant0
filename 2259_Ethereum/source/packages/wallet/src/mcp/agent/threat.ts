/**
 * Local threat heuristics (stand-in for MetaMask's hosted Blockaid scan).
 *
 * malicious -> refused in every mode.
 * flagged   -> needs the approval window even in beast mode, with the reason shown.
 */
import { getAddress } from "ethers";

import type { DecodedCall, DecodedTypedData } from "./decode.ts";

export type ThreatLevel = "ok" | "flagged" | "malicious";

export interface ThreatResult {
    level: ThreatLevel;
    reasons: string[];
}

export interface CallThreatInput {
    to: string;
    data: string;
    value: bigint;
    decoded: DecodedCall;
    targetHasCode: boolean;
    /** Code presence of the approval spender/operator, when there is one. */
    spenderHasCode?: boolean;
    isAllowed: (address: string) => boolean;
    isDenied: (address: string) => boolean;
}

const norm = (value: string) => {
    try {
        return getAddress(value);
    } catch {
        return value;
    }
};

function combine(malicious: string[], flagged: string[]): ThreatResult {
    if (malicious.length) return { level: "malicious", reasons: [...malicious, ...flagged] };
    if (flagged.length) return { level: "flagged", reasons: flagged };
    return { level: "ok", reasons: [] };
}

export function assessCall(input: CallThreatInput): ThreatResult {
    const malicious: string[] = [];
    const flagged: string[] = [];
    const { decoded } = input;
    const hasData = (input.data ?? "0x").length > 2;

    if (input.isDenied(input.to)) malicious.push(`target_denylisted:${norm(input.to)}`);
    if (hasData && !input.targetHasCode) malicious.push("calldata_to_address_without_code");
    if (decoded.spender && input.isDenied(decoded.spender)) malicious.push(`spender_denylisted:${decoded.spender}`);

    if (decoded.risks.includes("set_approval_for_all")) {
        if (input.spenderHasCode === false) malicious.push("set_approval_for_all_to_eoa");
        else flagged.push("set_approval_for_all");
    }
    if (decoded.risks.includes("unlimited_approval")) {
        if (input.spenderHasCode === false) malicious.push("unlimited_approval_to_eoa");
        else flagged.push("unlimited_approval");
    }
    if (decoded.spender && decoded.risks.includes("token_approval") && !input.isAllowed(decoded.spender)) {
        flagged.push(`approval_spender_not_allowlisted:${decoded.spender}`);
    }
    if (decoded.risks.includes("permit_signature")) flagged.push("permit");
    if (decoded.risks.includes("delegation")) flagged.push("delegation_change");
    if (decoded.risks.includes("batch_call")) flagged.push("batched_calls");
    if (decoded.risks.includes("unknown_selector")) flagged.push("unknown_function");
    if (input.value > 0n && hasData && !decoded.known) flagged.push("value_to_unknown_function");
    return combine(malicious, flagged);
}

export function assessTypedData(
    decoded: DecodedTypedData,
    activeChainId: number,
    isAllowed: (address: string) => boolean,
    isDenied: (address: string) => boolean,
): ThreatResult {
    const malicious: string[] = [];
    const flagged: string[] = [];
    // The card and this check would describe a different struct than the one signed.
    if (decoded.risks.includes("primary_type_mismatch")) malicious.push("typed_data_primary_type_mismatch");
    if (decoded.chainId !== undefined && decoded.chainId !== activeChainId) {
        malicious.push(`typed_data_chain_mismatch:${decoded.chainId}!=${activeChainId}`);
    }
    if (decoded.spender && isDenied(decoded.spender)) malicious.push(`spender_denylisted:${decoded.spender}`);
    if (decoded.verifyingContract && isDenied(decoded.verifyingContract))
        malicious.push("verifying_contract_denylisted");
    if (decoded.risks.includes("unlimited_approval")) flagged.push("unlimited_permit");
    if (decoded.kind === "permit" || decoded.kind === "permit2") {
        flagged.push("permit_signature_grants_spending");
        if (decoded.spender && !isAllowed(decoded.spender))
            flagged.push(`permit_spender_not_allowlisted:${decoded.spender}`);
        if (!decoded.verifyingContract) flagged.push("permit_without_verifying_contract");
    }
    if (decoded.kind === "transfer_authorization") flagged.push("signature_authorizes_token_transfer");
    if (decoded.kind === "delegation") flagged.push("signature_delegates_authority");
    return combine(malicious, flagged);
}
