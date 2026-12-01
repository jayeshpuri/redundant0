import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { PolicyDecision } from "./policy.schema.ts";

export type AuditEvent =
    | "prepare"
    | "policy_denied"
    | "policy_updated"
    | "needs_clarification"
    | "approval"
    | "broadcast"
    | "network_switch"
    | "failure"
    | "agent_request"
    | "agent_denied"
    | "agent_approval"
    | "agent_broadcast"
    | "agent_signed"
    | "mode_change"
    | "account_change";

export interface AuditEntry {
    ts: number;
    id: string;
    event: AuditEvent;
    policyHash?: string;
    network?: { chainId: number; name: string };
    /** Memo is deliberately excluded: it never leaves this machine's draft. */
    proposal?: Record<string, unknown>;
    decision?: PolicyDecision;
    resolution?: Record<string, unknown>;
    approval?: string;
    signedCheck?: "match" | "mismatch" | "skipped";
    elapsedMs?: number;
    txHash?: string;
    error?: string;
}

export function appendAudit(file: string, entry: AuditEntry): void {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

/**
 * Patterns that must never appear in the ledger, audit file, or stderr.
 * Used by the leakage attack test, not as a runtime redactor.
 *
 * The first pattern requires a secret-looking field name because a transaction
 * hash is also 32 bytes of hex and must not false-positive.
 */
export const SECRET_PATTERNS: RegExp[] = [
    /"(?:privateKey|private_key|secretKey|secret_key|seed|mnemonic)"\s*:\s*"0x[0-9a-fA-F]{64}"/i,
    /\b(?:private key|secret key|mnemonic|seed phrase)\b/i,
    /-----BEGIN (?:EC |RSA |OPENSSH )?PRIVATE KEY-----/,
];
