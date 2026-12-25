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
import { formatUnits, getAddress } from "ethers";

import { appendLedgerRow, readLedgerLines, withLedgerLock } from "../ledger-file.ts";
import type { Ledger } from "../ledger.ts";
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
     * "native" or the token contract address. Used for the signed per-token caps;
     * absent, the asset is matched by symbol (native symbol, then policy tokens).
     */
    asset?: string;
    /** Where it goes, for the ledger row (first recipient or target). */
    recipient?: string;
    /**
     * Amount charged against the 24h cap when it differs from `amount` (a
     * delegation grant: `amount` is what one redemption can move, this is its
     * worst case inside 24 hours).
     */
    dailyAmount?: bigint;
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
    const usd = Number(formatUnits(priced.amount, priced.decimals)) * Number(price);
    return Number.isFinite(usd) && usd >= 0 ? usd : undefined;
}

export interface GrantExposure {
    expiresAt: number;
    /** All timings are the actual signed caveat times, in milliseconds. */
    startsAt: number;
    periodMs?: number;
}

interface OutflowEntry {
    ts: number;
    usd: number | null;
    unpriced?: true;
    id: string;
    expiresAt?: number;
    grant?: GrantExposure;
}

const timestamp = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isOutflowEntry(value: unknown): value is OutflowEntry {
    if (!value || typeof value !== "object") return false;
    const { ts, usd, unpriced, id, expiresAt, grant } = value as Partial<OutflowEntry>;
    return (
        timestamp(ts) &&
        typeof id === "string" &&
        id.length > 0 &&
        (usd === null
            ? unpriced === true
            : typeof usd === "number" && Number.isFinite(usd) && usd >= 0 && unpriced === undefined) &&
        (expiresAt === undefined || timestamp(expiresAt)) &&
        (grant === undefined ||
            (!!grant &&
                timestamp(grant.startsAt) &&
                timestamp(grant.expiresAt) &&
                grant.expiresAt > grant.startsAt &&
                (grant.periodMs === undefined || (timestamp(grant.periodMs) && grant.periodMs > 0))))
    );
}

export class OutflowLedger {
    private readonly file: string;
    private readonly hasLegacyExposure?: (since: number, ids: ReadonlySet<string>) => boolean;
    /**
     * In-flight outflow, keyed by request id: reserved synchronously right after
     * the policy check passes and released on failure (or turned into a record on
     * success), so two concurrent actions cannot both fit under the same cap.
     */
    private readonly reserved = new Map<string, { ts: number; usd: number }>();

    constructor(file: string, hasLegacyExposure?: (since: number, ids: ReadonlySet<string>) => boolean) {
        this.file = file;
        this.hasLegacyExposure = hasLegacyExposure;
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

    entries(): OutflowEntry[] {
        const ids = new Set<string>();
        return readLedgerLines(this.file).map((line, index) => {
            let parsed: unknown;
            try {
                parsed = JSON.parse(line);
            } catch {
                throw new Error(`Invalid outflow ledger JSON at row ${index + 1}; refusing to spend.`);
            }
            if (!isOutflowEntry(parsed) || ids.has(parsed.id))
                throw new Error(`Invalid outflow ledger row ${index + 1}; refusing to spend.`);
            ids.add(parsed.id);
            return parsed;
        });
    }

    /** Recorded outflow in the window plus every in-flight reservation (except `exceptId`). */
    windowUsd(windowHours: number, now = Date.now(), exceptId?: string): number {
        const since = now - windowHours * 3600_000;
        let used = this.reservedUsd(exceptId);
        const entries = this.entries();
        for (const entry of entries) {
            if ((entry.grant?.expiresAt ?? entry.expiresAt ?? entry.ts) < since) continue;
            if (entry.usd === null) used = Infinity;
            else if (entry.grant?.periodMs) {
                used += grantWindowExposure({
                    periodic: true,
                    amount: entry.usd,
                    periodHours: entry.grant.periodMs / 3600_000,
                    windowHours,
                    expiresInHours: (entry.grant.expiresAt - entry.grant.startsAt) / 3600_000,
                });
            } else used += entry.usd;
        }
        return this.hasLegacyExposure?.(since, new Set(entries.filter((entry) => entry.grant).map((entry) => entry.id)))
            ? Infinity
            : used;
    }

    record(id: string, usd: number, now = Date.now()): void {
        this.locked(() => this.recordLocked({ id, usd, ts: now }));
    }

    locked<T>(run: () => T): T {
        return withLedgerLock(this.file, run);
    }

    recordLocked(entry: OutflowEntry): void {
        if (!isOutflowEntry(entry)) throw new Error("Invalid outflow charge.");
        if (this.entries().some((row) => row.id === entry.id)) throw new Error("Duplicate outflow charge.");
        appendLedgerRow(this.file, entry);
        this.reserved.delete(entry.id);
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
    let windowUsd: number;
    try {
        windowUsd = ledger.windowUsd(agent.outflow.windowHours, now, ownReservation);
    } catch {
        windowUsd = Infinity;
        deny.push("outflow_ledger_unreadable");
    }
    const limitUsd = Number(agent.outflow.limitUsd);
    if (!Number.isFinite(windowUsd) && input.outflows.some((item) => item.amount > 0)) {
        findings.push("outflow_exposure_unknown");
    } else if (outflowUsd !== undefined && outflowUsd > 0 && windowUsd + outflowUsd > limitUsd) {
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

// ---------- signed per-token caps (shared with prepare_payment and x402) ----------

/** One ledger charge per capped asset: the action's total of that asset. */
export interface TokenCharge {
    kind: "transfer_eth" | "transfer_erc20";
    /** Ledger token key: the native symbol or the policy token's symbol. */
    token: string;
    amount: bigint;
    recipient: string;
}

export interface TokenCapResult {
    /** Hard limits: refused in guard AND beast mode (the human's signed caps). */
    deny: string[];
    /** Outflows of tokens the signed policy does not list: refused in guard, warnings in beast. */
    findings: string[];
    charges: TokenCharge[];
}

/** Ledger reservation id of one charge of an action (one per token). */
export function chargeId(base: string, token: string): string {
    return `${base}:${token.toUpperCase()}`;
}

/**
 * The signed policy's per-transaction and 24h caps applied to every agent
 * outflow: native value against perTxCapWei/dailyCapWei, listed ERC-20s
 * against maxPerTx/maxDaily (maxPerTx "0" disables the token). Spend is read
 * from the same ledger prepare_payment and x402 charge, so one daily budget
 * covers every path. `reservation` excludes this action's own reservations.
 */
export function checkTokenCaps(
    policy: Policy,
    input: {
        chainId: number;
        nativeSymbol: string;
        outflows: OutflowItem[];
        /** Unlisted assets a tool already vetted (e.g. the token being sold): no finding. */
        extraAllowed?: string[];
    },
    ledger: Ledger,
    reservation?: string,
    now = Date.now(),
): TokenCapResult {
    const deny: string[] = [];
    const findings: string[] = [];
    const totals = new Map<string, TokenCharge & { perTx: bigint; daily: bigint; dailyAmount: bigint }>();
    const vetted = new Set((input.extraAllowed ?? []).map(lower));
    const native = input.nativeSymbol.toUpperCase();
    for (const item of input.outflows) {
        if (item.amount <= 0n) continue;
        const isNative = item.asset === "native" || (item.asset === undefined && item.symbol.toUpperCase() === native);
        const listed = isNative
            ? undefined
            : policy.tokens.find(
                  (t) =>
                      t.chainId === input.chainId &&
                      (item.asset !== undefined
                          ? lower(t.address) === lower(item.asset)
                          : t.symbol.toUpperCase() === item.symbol.toUpperCase()),
              );
        if (!isNative && !listed) {
            if (!(item.asset && vetted.has(lower(item.asset))))
                findings.push(`token_not_in_policy:${item.asset ?? item.symbol}`);
            continue;
        }
        const key = isNative ? native : listed!.symbol.toUpperCase();
        const entry = totals.get(key) ?? {
            kind: isNative ? ("transfer_eth" as const) : ("transfer_erc20" as const),
            token: isNative ? input.nativeSymbol : listed!.symbol,
            amount: 0n,
            dailyAmount: 0n,
            recipient: item.recipient ?? "",
            perTx: BigInt(isNative ? policy.perTxCapWei : listed!.maxPerTx),
            daily: BigInt(isNative ? policy.dailyCapWei : listed!.maxDaily),
        };
        entry.amount += item.amount;
        entry.dailyAmount += item.dailyAmount ?? item.amount;
        if (!entry.recipient && item.recipient) entry.recipient = item.recipient;
        totals.set(key, entry);
    }
    for (const entry of totals.values()) {
        if (entry.kind === "transfer_erc20" && entry.perTx === 0n) {
            deny.push(`token_disabled:${entry.token}`);
            continue;
        }
        if (entry.amount > entry.perTx) deny.push(`${capPrefix(entry)}_per_tx_cap:${entry.token}`);
        try {
            const spent =
                ledger.spentToday(now, entry.token, input.chainId) +
                ledger.reservedFor(
                    entry.token,
                    input.chainId,
                    reservation ? chargeId(reservation, entry.token) : undefined,
                );
            if (spent + entry.dailyAmount > entry.daily) deny.push(`${capPrefix(entry)}_daily_cap:${entry.token}`);
        } catch {
            deny.push("ledger_unreadable");
        }
    }
    return {
        deny: [...new Set(deny)],
        findings: [...new Set(findings)],
        charges: [...totals.values()].map(({ kind, token, dailyAmount, recipient }) => ({
            kind,
            token,
            amount: dailyAmount,
            recipient,
        })),
    };
}

const capPrefix = (charge: TokenCharge) => (charge.kind === "transfer_eth" ? "native" : "token");

/**
 * Worst-case amount a delegate can move inside one rolling outflow window:
 * the total for an allowance, or one cap per period the window can touch,
 * including the partial period before its first reset, bounded by expiry.
 */
export function grantWindowExposure(input: {
    periodic: boolean;
    amount: number;
    periodHours: number;
    windowHours: number;
    expiresInHours?: number;
}): number {
    if (!input.periodic) return input.amount;
    const periodsInGrant = Math.ceil((input.expiresInHours ?? Infinity) / input.periodHours);
    const periodsInWindow = Math.ceil(input.windowHours / input.periodHours) + 1;
    return input.amount * Math.max(0, Math.min(periodsInGrant, periodsInWindow));
}
