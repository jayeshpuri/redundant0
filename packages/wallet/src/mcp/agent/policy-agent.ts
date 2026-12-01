/**
 * Guard/Beast trading modes, allowlists, local prices and the rolling USD
 * outflow limit (MetaMask Agent Wallet parity).
 *
 * Semantics:
 * - malicious (threat check) -> always refused, in every mode.
 * - guard: a network, address or token-recipient outside the allowlists, an
 *   outflow above the rolling limit, or an unpriced outflow -> refused. To go
 *   beyond, the user edits the policy (/policy) or switches to beast mode
 *   (which itself needs approval).
 * - beast: the same findings become warnings shown in the approval window.
 * - Every money-moving or signing action still opens the approval window.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { formatUnits, getAddress } from "ethers";

import type { AgentPolicy, Policy } from "../policy.schema.ts";

export const DEFAULT_AGENT_POLICY: AgentPolicy = {
    mode: "guard",
    allowlists: { addresses: [], tokenRecipients: [] },
    outflow: { windowHours: 24, limitUsd: "0" },
    prices: {},
};

export function agentPolicy(policy: Policy | undefined): AgentPolicy {
    return policy?.agent ?? DEFAULT_AGENT_POLICY;
}

export interface OutflowItem {
    symbol: string;
    /** Base units. */
    amount: bigint;
    decimals: number;
    /**
     * Value this outflow as another (priced) amount instead, e.g. selling an
     * unpriced token is valued by the listed token received. Priced from the
     * same live table as everything else, so the send-time re-check sees a feed
     * move; never a fixed USD number captured earlier.
     */
    valueAs?: { symbol: string; amount: bigint; decimals: number };
}

export interface AgentCheckInput {
    chainId: number;
    /** Addresses the action sends value to or calls (excluding token contracts in `tokens`). */
    targets: string[];
    /** ERC-20 recipients (transfer/transferFrom targets). */
    tokenRecipients: string[];
    /** Token contracts touched, allowed when they are in the signed policy token list. */
    tokens: string[];
    outflows: OutflowItem[];
    /** Addresses of verified contacts (always allowed). */
    savedContacts: string[];
    /** Tool-specific findings (e.g. buy-any-token checks): refused in guard, warnings in beast. */
    extraFindings?: string[];
    /** Contracts the calling tool already vetted (e.g. the token being sold), treated as allowlisted. */
    extraAllowed?: string[];
}

export interface AgentCheckResult {
    mode: AgentPolicy["mode"];
    deny: string[];
    warnings: string[];
    outflowUsd: number | undefined;
    windowUsd: number;
    limitUsd: number;
}

const lower = (value: string) => {
    try {
        return getAddress(value).toLowerCase();
    } catch {
        return value.toLowerCase();
    }
};

export function usdValue(item: OutflowItem, prices: Record<string, string>): number | undefined {
    const priced = item.valueAs ?? item;
    const price = prices[priced.symbol.toUpperCase()] ?? prices[priced.symbol];
    if (price === undefined) return undefined;
    return Number(formatUnits(priced.amount, priced.decimals)) * Number(price);
}

export class OutflowLedger {
    private readonly file: string;
    /**
     * In-flight outflow, keyed by request id: reserved synchronously right after
     * the policy check passes and released on failure (or turned into a record on
     * success), so two concurrent actions cannot both fit under the same cap.
     */
    private readonly reserved = new Map<string, { ts: number; usd: number }>();

    constructor(file: string) {
        this.file = file;
    }

    reserve(id: string, usd: number, now = Date.now()): void {
        if (usd > 0) this.reserved.set(id, { ts: now, usd });
    }

    release(id: string): void {
        this.reserved.delete(id);
    }

    reservedUsd(exceptId?: string): number {
        let sum = 0;
        for (const [id, entry] of this.reserved) if (id !== exceptId) sum += entry.usd;
        return sum;
    }

    entries(): Array<{ ts: number; usd: number; id: string }> {
        if (!existsSync(this.file)) return [];
        return readFileSync(this.file, "utf8")
            .split("\n")
            .filter(Boolean)
            .flatMap((line) => {
                try {
                    const parsed = JSON.parse(line) as { ts: number; usd: number; id: string };
                    return typeof parsed.ts === "number" && typeof parsed.usd === "number" ? [parsed] : [];
                } catch {
                    return [];
                }
            });
    }

    /** Recorded outflow in the window plus every in-flight reservation (except `exceptId`). */
    windowUsd(windowHours: number, now = Date.now(), exceptId?: string): number {
        const since = now - windowHours * 3600_000;
        return (
            this.entries()
                .filter((entry) => entry.ts >= since)
                .reduce((sum, entry) => sum + entry.usd, 0) + this.reservedUsd(exceptId)
        );
    }

    record(id: string, usd: number, now = Date.now()): void {
        this.reserved.delete(id);
        if (!(usd > 0)) return;
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        appendFileSync(this.file, `${JSON.stringify({ ts: now, usd, id })}\n`, { mode: 0o600 });
    }
}

export function checkAgentPolicy(
    policy: Policy,
    input: AgentCheckInput,
    ledger: OutflowLedger,
    now = Date.now(),
    /** Request whose own reservation must not count against itself (send-time re-check). */
    ownReservation?: string,
): AgentCheckResult {
    const agent = agentPolicy(policy);
    const findings: string[] = [];
    const denylist = new Set((agent.denylist ?? []).map(lower));
    const deny: string[] = [];

    for (const address of [...input.targets, ...input.tokenRecipients]) {
        if (denylist.has(lower(address))) deny.push(`denylisted_address:${address}`);
    }

    if (!policy.chains.includes(input.chainId)) findings.push(`network_not_allowlisted:${input.chainId}`);

    const allowed = new Set(
        [
            ...agent.allowlists.addresses,
            ...input.savedContacts,
            ...policy.tokens.filter((t) => t.chainId === input.chainId).map((t) => t.address),
            // Signed venues (swap routers, vaults) are allowlisted by definition.
            ...(agent.venues ?? []).filter((v) => v.chainId === input.chainId).map((v) => v.address),
            ...(agent.delegation && agent.delegation.chainId === input.chainId
                ? [agent.delegation.delegationManager]
                : []),
            ...(input.extraAllowed ?? []),
        ].map(lower),
    );
    for (const target of input.targets) {
        if (!allowed.has(lower(target))) findings.push(`address_not_allowlisted:${target}`);
    }
    for (const token of input.tokens) {
        if (!allowed.has(lower(token))) findings.push(`token_not_in_policy:${token}`);
    }
    const recipients = new Set(
        [...agent.allowlists.tokenRecipients, ...agent.allowlists.addresses, ...input.savedContacts].map(lower),
    );
    for (const recipient of input.tokenRecipients) {
        if (!recipients.has(lower(recipient))) findings.push(`token_recipient_not_allowlisted:${recipient}`);
    }

    let outflowUsd: number | undefined = 0;
    for (const item of input.outflows) {
        if (item.amount <= 0n) continue;
        const usd = usdValue(item, agent.prices);
        if (usd === undefined) {
            outflowUsd = undefined;
            findings.push(`unpriced_outflow:${item.symbol}`);
            break;
        }
        outflowUsd += usd;
    }
    const windowUsd = ledger.windowUsd(agent.outflow.windowHours, now, ownReservation);
    const limitUsd = Number(agent.outflow.limitUsd);
    if (outflowUsd !== undefined && outflowUsd > 0 && windowUsd + outflowUsd > limitUsd) {
        findings.push(
            `outflow_limit:${(windowUsd + outflowUsd).toFixed(2)}>${limitUsd.toFixed(2)}USD/${agent.outflow.windowHours}h`,
        );
    }

    findings.push(...(input.extraFindings ?? []));
    if (agent.mode === "guard") deny.push(...findings);
    return {
        mode: agent.mode,
        deny,
        warnings: agent.mode === "beast" ? findings.map((finding) => `beast_mode:${finding}`) : [],
        outflowUsd,
        windowUsd,
        limitUsd,
    };
}

/**
 * Worst-case amount a delegate can move inside one rolling outflow window:
 * the total for an allowance, or one cap per period that starts inside the
 * window (bounded by the expiry) for a periodic grant.
 */
export function grantWindowExposure(input: {
    periodic: boolean;
    amount: number;
    periodHours: number;
    windowHours: number;
    expiresInHours?: number;
}): number {
    if (!input.periodic) return input.amount;
    const horizon = Math.min(input.windowHours, input.expiresInHours ?? Infinity);
    return input.amount * Math.max(1, Math.ceil(horizon / input.periodHours));
}
