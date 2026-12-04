/**
 * Narrow, machine-readable edits to the signed wallet policy.
 *
 * A denied payment carries structured reasons (see evaluatePolicy). Those
 * reasons map to a small allowlist of changes here: raise a cap, or add a
 * known chain. Nothing in this module can loosen a denylist, switch the agent
 * to beast mode, change disclosure, or invent a token address. The Pi host
 * re-applies the changes to the policy it just verified and signs it only
 * after one human confirmation.
 */
import { isKnownChain } from "../chains.ts";
import {
    PolicySchema,
    type EvaluationContext,
    type PaymentProposal,
    type Policy,
    type PolicyDecision,
} from "./policy.schema.ts";

const WEI = /^\d+$/;
const SYMBOL = /^[A-Za-z0-9._-]{1,16}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_CHANGES = 12;
const MAX_DIFF_LINES = 40;

export type CapField = "perTxCapWei" | "dailyCapWei" | "feeCapWei";

export type PolicyUpdateChange =
    | { kind: "add_chain"; chainId: number }
    | { kind: "raise_cap"; field: CapField; valueWei: string }
    | {
          kind: "raise_token_cap";
          chainId: number;
          symbol: string;
          maxPerTx?: string;
          maxDaily?: string;
      }
    | {
          kind: "raise_session_cap";
          sessionId: string;
          perTxCapWei?: string;
          capWei?: string;
      };

/** Display-only context shown on the confirmation card. Never used to sign. */
export interface PolicyUpdateAction {
    kind: PaymentProposal["kind"];
    amount: string;
    tokenSymbol: string;
    recipient: string;
    chainId: number;
    networkName: string;
    sessionId?: string;
}

/** The wire format between the MCP denial and the Pi approval bridge. */
export interface PolicyUpdateRequest {
    changes: PolicyUpdateChange[];
    reasons: string[];
    action: PolicyUpdateAction;
}

export interface PolicyUpdateResult {
    applied: boolean;
    hash?: string;
    reason?: string;
}

export class PolicyUpdateError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PolicyUpdateError";
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Unknown fields are refused so a request cannot smuggle policy fields through. */
function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
    return Object.keys(value).every((key) => keys.includes(key));
}

function wei(value: unknown): value is string {
    return typeof value === "string" && WEI.test(value) && BigInt(value) <= BigInt(2) ** BigInt(256);
}

function positiveInt(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function text(value: unknown, pattern: RegExp, max: number): value is string {
    return typeof value === "string" && value.length <= max && pattern.test(value);
}

export function validPolicyUpdateChange(value: unknown): value is PolicyUpdateChange {
    if (!isRecord(value)) return false;
    if (value.kind === "add_chain") {
        return hasOnlyKeys(value, ["kind", "chainId"]) && positiveInt(value.chainId);
    }
    if (value.kind === "raise_cap") {
        return (
            hasOnlyKeys(value, ["kind", "field", "valueWei"]) &&
            (value.field === "perTxCapWei" || value.field === "dailyCapWei" || value.field === "feeCapWei") &&
            wei(value.valueWei)
        );
    }
    if (value.kind === "raise_token_cap") {
        return (
            hasOnlyKeys(value, ["kind", "chainId", "symbol", "maxPerTx", "maxDaily"]) &&
            positiveInt(value.chainId) &&
            text(value.symbol, SYMBOL, 16) &&
            (value.maxPerTx === undefined || wei(value.maxPerTx)) &&
            (value.maxDaily === undefined || wei(value.maxDaily)) &&
            (value.maxPerTx !== undefined || value.maxDaily !== undefined)
        );
    }
    if (value.kind === "raise_session_cap") {
        return (
            hasOnlyKeys(value, ["kind", "sessionId", "perTxCapWei", "capWei"]) &&
            text(value.sessionId, SESSION_ID, 64) &&
            (value.perTxCapWei === undefined || wei(value.perTxCapWei)) &&
            (value.capWei === undefined || wei(value.capWei)) &&
            (value.perTxCapWei !== undefined || value.capWei !== undefined)
        );
    }
    return false;
}

/** Strict validation at the bridge boundary: only the fields above are allowed. */
export function validPolicyUpdateRequest(value: unknown): value is PolicyUpdateRequest {
    if (!isRecord(value) || !hasOnlyKeys(value, ["changes", "reasons", "action"])) return false;
    if (!Array.isArray(value.changes) || value.changes.length === 0 || value.changes.length > MAX_CHANGES) {
        return false;
    }
    if (!value.changes.every(validPolicyUpdateChange)) return false;
    if (
        !Array.isArray(value.reasons) ||
        value.reasons.length > MAX_CHANGES ||
        !value.reasons.every((reason) => typeof reason === "string" && reason.length <= 80)
    ) {
        return false;
    }
    const action = value.action;
    if (
        !isRecord(action) ||
        !hasOnlyKeys(action, ["kind", "amount", "tokenSymbol", "recipient", "chainId", "networkName", "sessionId"])
    ) {
        return false;
    }
    return (
        (action.kind === "transfer_eth" || action.kind === "transfer_erc20") &&
        text(action.amount, /^(?:\d+(?:\.\d*)?|\.\d+)$/, 48) &&
        text(action.tokenSymbol, SYMBOL, 16) &&
        typeof action.recipient === "string" &&
        action.recipient.length <= 200 &&
        positiveInt(action.chainId) &&
        typeof action.networkName === "string" &&
        action.networkName.length <= 80 &&
        (action.sessionId === undefined || text(action.sessionId, SESSION_ID, 64))
    );
}

/** Reasons that cannot be fixed without a deliberate human edit of the policy. */
const UNSUPPORTED_REASONS = new Set(["bad_amount", "session_invalid", "token_not_allowed", "policy_unavailable"]);

function mergeTokenChange(
    changes: PolicyUpdateChange[],
    chainId: number,
    symbol: string,
    fields: Partial<Pick<Extract<PolicyUpdateChange, { kind: "raise_token_cap" }>, "maxPerTx" | "maxDaily">>,
): void {
    const existing = changes.find(
        (change) => change.kind === "raise_token_cap" && change.chainId === chainId && change.symbol === symbol,
    ) as Extract<PolicyUpdateChange, { kind: "raise_token_cap" }> | undefined;
    if (existing) Object.assign(existing, fields);
    else changes.push({ kind: "raise_token_cap", chainId, symbol, ...fields });
}

function mergeSessionChange(
    changes: PolicyUpdateChange[],
    sessionId: string,
    fields: Partial<Pick<Extract<PolicyUpdateChange, { kind: "raise_session_cap" }>, "perTxCapWei" | "capWei">>,
): void {
    const existing = changes.find((change) => change.kind === "raise_session_cap" && change.sessionId === sessionId) as
        Extract<PolicyUpdateChange, { kind: "raise_session_cap" }> | undefined;
    if (existing) Object.assign(existing, fields);
    else changes.push({ kind: "raise_session_cap", sessionId, ...fields });
}

/**
 * Turn a policy denial into the smallest set of changes that would allow this
 * exact action. Returns undefined when any reason is not safely expressible
 * (e.g. a bad amount or an invalid session) so the UI never offers a misleading
 * "one click to allow" for something a cap change cannot fix.
 */
export function changesForDenial(
    decision: PolicyDecision,
    proposal: PaymentProposal,
    policy: Policy,
    ctx: EvaluationContext,
): PolicyUpdateChange[] | undefined {
    if (decision.action !== "deny") return undefined;

    const changes: PolicyUpdateChange[] = [];
    const dailyNeed = (ctx.spentTodayWei + ctx.reservedWei + proposal.amountWei).toString();
    const sessionNeed = (ctx.sessionSpentWei + ctx.sessionReservedWei + proposal.amountWei).toString();
    const isErc20 = proposal.kind === "transfer_erc20";
    const tokenFields = (perTx?: string, daily?: string) => {
        if (perTx === undefined && daily === undefined) return;
        mergeTokenChange(changes, ctx.chainId, proposal.token, {
            ...(perTx === undefined ? {} : { maxPerTx: perTx }),
            ...(daily === undefined ? {} : { maxDaily: daily }),
        });
    };
    const sessionFields = (perTx?: string, cap?: string) => {
        if (!proposal.sessionId || (perTx === undefined && cap === undefined)) return;
        mergeSessionChange(changes, proposal.sessionId, {
            ...(perTx === undefined ? {} : { perTxCapWei: perTx }),
            ...(cap === undefined ? {} : { capWei: cap }),
        });
    };

    for (const reason of decision.reasons) {
        switch (reason) {
            case "chain_not_allowed":
                if (!changes.some((change) => change.kind === "add_chain")) {
                    changes.push({ kind: "add_chain", chainId: ctx.chainId });
                }
                break;
            case "per_tx_cap":
                if (isErc20) tokenFields(proposal.amountWei.toString());
                else changes.push({ kind: "raise_cap", field: "perTxCapWei", valueWei: proposal.amountWei.toString() });
                break;
            case "daily_cap":
                if (isErc20) tokenFields(undefined, dailyNeed);
                else changes.push({ kind: "raise_cap", field: "dailyCapWei", valueWei: dailyNeed });
                break;
            case "token_disabled":
                tokenFields(proposal.amountWei.toString(), dailyNeed);
                break;
            case "fee_cap":
                changes.push({ kind: "raise_cap", field: "feeCapWei", valueWei: ctx.feeWei.toString() });
                break;
            case "session_per_tx_cap":
                sessionFields(proposal.amountWei.toString());
                break;
            case "session_cap":
                sessionFields(undefined, sessionNeed);
                break;
            default:
                if (UNSUPPORTED_REASONS.has(reason) || reason.startsWith("policy_")) return undefined;
                // Unknown future deny reason: never guess at a fix.
                return undefined;
        }
    }

    if (isErc20) {
        // The existing cap-update wire format selects the first entry by symbol.
        // Don't offer to raise another contract's cap for an address-selected draft.
        const token = policy.tokens.find(
            (entry) => entry.chainId === ctx.chainId && entry.symbol.toUpperCase() === proposal.token.toUpperCase(),
        );
        if (!token) return undefined;
        if (
            ctx.preparedToken &&
            changes.some((change) => change.kind === "raise_token_cap") &&
            (token.address.toLowerCase() !== ctx.preparedToken.address.toLowerCase() ||
                token.decimals !== ctx.preparedToken.decimals)
        ) {
            return undefined;
        }
    }
    return changes.length > 0 && changes.every(validPolicyUpdateChange) ? changes : undefined;
}

function maxWei(before: string, after: string): string {
    return BigInt(after) > BigInt(before) ? after : before;
}

/**
 * Apply only allowlisted changes to a freshly verified policy. Every cap is
 * raised to at least the requested value, never lowered. Unknown chains,
 * unknown tokens and unknown sessions are ignored rather than invented.
 */
export function applyPolicyUpdate(
    policy: Policy,
    changes: PolicyUpdateChange[],
    allowChain: (chainId: number) => boolean = isKnownChain,
): { policy: Policy; lines: string[]; changed: boolean } {
    if (!changes.every(validPolicyUpdateChange)) {
        throw new PolicyUpdateError("Refusing to apply an invalid policy change.");
    }
    const next = JSON.parse(JSON.stringify(policy)) as Policy;

    for (const change of changes) {
        switch (change.kind) {
            case "add_chain":
                if (allowChain(change.chainId) && !next.chains.includes(change.chainId)) {
                    next.chains = [...next.chains, change.chainId].sort((a, b) => a - b);
                }
                break;
            case "raise_cap":
                next[change.field] = maxWei(next[change.field], change.valueWei);
                break;
            case "raise_token_cap": {
                const token = next.tokens.find(
                    (entry) =>
                        entry.chainId === change.chainId && entry.symbol.toUpperCase() === change.symbol.toUpperCase(),
                );
                if (token) {
                    if (change.maxPerTx !== undefined) token.maxPerTx = maxWei(token.maxPerTx, change.maxPerTx);
                    if (change.maxDaily !== undefined) token.maxDaily = maxWei(token.maxDaily, change.maxDaily);
                }
                break;
            }
            case "raise_session_cap": {
                const session = next.sessions.find((entry) => entry.id === change.sessionId);
                if (session) {
                    if (change.perTxCapWei !== undefined) {
                        session.perTxCapWei = maxWei(session.perTxCapWei, change.perTxCapWei);
                    }
                    if (change.capWei !== undefined) session.capWei = maxWei(session.capWei, change.capWei);
                }
                break;
            }
        }
    }

    const parsed = PolicySchema.safeParse(next);
    if (!parsed.success) {
        throw new PolicyUpdateError(
            `Updated policy is invalid: ${parsed.error.issues.map((issue) => issue.path.join(".") || "<root>").join(", ")}`,
        );
    }
    const lines = diffPolicyValues(policy, parsed.data);
    return { policy: parsed.data, lines, changed: lines.length > 0 };
}

function format(value: unknown): string {
    if (value === undefined) return "(absent)";
    return typeof value === "string" ? `"${value}"` : JSON.stringify(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A small field-level diff for confirmation cards. Arrays use [index] paths;
 * long policies are truncated with an explicit "and N more" line.
 */
export function diffPolicyValues(before: unknown, after: unknown, maxLines = MAX_DIFF_LINES): string[] {
    const lines: string[] = [];
    const walk = (left: unknown, right: unknown, path: string): void => {
        if (lines.length >= maxLines) return;
        if (isPlainObject(left) && isPlainObject(right)) {
            for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()) {
                walk(left[key], right[key], path ? `${path}.${key}` : key);
                if (lines.length >= maxLines) return;
            }
            return;
        }
        if (Array.isArray(left) && Array.isArray(right)) {
            for (let i = 0; i < Math.max(left.length, right.length); i++) {
                walk(left[i], right[i], `${path}[${i}]`);
                if (lines.length >= maxLines) return;
            }
            return;
        }
        if (JSON.stringify(left) !== JSON.stringify(right)) {
            lines.push(`${path || "<root>"}: ${format(left)} → ${format(right)}`);
        }
    };
    walk(before, after, "");

    let omitted = 0;
    const collect = (left: unknown, right: unknown, path: string): void => {
        if (isPlainObject(left) && isPlainObject(right)) {
            for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
                collect(left[key], right[key], path ? `${path}.${key}` : key);
            }
        } else if (Array.isArray(left) && Array.isArray(right)) {
            for (let i = 0; i < Math.max(left.length, right.length); i++) collect(left[i], right[i], `${path}[${i}]`);
        } else if (JSON.stringify(left) !== JSON.stringify(right)) {
            omitted += 1;
        }
    };
    if (lines.length >= maxLines) {
        collect(before, after, "");
        if (omitted > lines.length) lines.push(`… and ${omitted - lines.length} more change(s)`);
    }
    return lines;
}
