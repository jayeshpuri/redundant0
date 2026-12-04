import type { Keystore } from "./keystore.ts";
import type { Store } from "./store.ts";
import type { ResolvedDraft } from "./intent.ts";

/** Limits are per token symbol, in human units ("100" = 100 USDC). Set only from the signer window. */
export interface Policy {
    killSwitch: boolean;
    allowedActions: ResolvedDraft["action"][];
    allowedTokens: string[];
    perTxMax: Record<string, string>;
    dailyMax: Record<string, string>;
    autoApproveMax: Record<string, string>; // at or below this, no popup. Default "0" = always ask.
    maxSendsPerHour: number;
    maxFeeBps: number; // fee cap as basis points of the amount (100 = 1%)
    /**
     * A fee up to this amount is always within the fee cap, whatever maxFeeBps
     * says. A broadcaster fee is gas, not a share of the amount, so a pure
     * percentage cap blocks every small private send. Missing = DEFAULT_POLICY's.
     */
    maxFeeFloor?: Record<string, string>;
}

export const DEFAULT_POLICY: Policy = {
    killSwitch: false,
    allowedActions: ["private_transfer", "unshield", "shield", "private_swap"],
    allowedTokens: ["USDC", "WETH"],
    perTxMax: { USDC: "100", WETH: "5" },
    dailyMax: { USDC: "300", WETH: "25" },
    autoApproveMax: { USDC: "0", WETH: "0" },
    maxSendsPerHour: 20,
    maxFeeBps: 300,
    maxFeeFloor: { USDC: "10", WETH: "0.005" },
};

/**
 * Earlier built-in defaults. A stored policy that still equals one of these
 * exactly was never changed by the user, so it is upgraded to DEFAULT_POLICY on
 * unlock. Any user edit makes it differ, and it is then left alone.
 */
export const LEGACY_DEFAULT_POLICIES: Policy[] = [
    {
        killSwitch: false,
        allowedActions: ["private_transfer", "unshield", "shield", "private_swap"],
        allowedTokens: ["USDC", "WETH"],
        perTxMax: { USDC: "100", WETH: "0.1" },
        dailyMax: { USDC: "300", WETH: "0.5" },
        autoApproveMax: { USDC: "0", WETH: "0" },
        maxSendsPerHour: 5,
        maxFeeBps: 300,
    },
];

/** How a person changes these limits; `/policy edit` in Pi only changes the public wallet's policy. */
export const SHIELDED_POLICY_HOW_TO =
    "Private-wallet limits are separate from the public policy (/policy edit does not change them). " +
    "Change them in a terminal with Pi closed: npm run wallet -- policy set --token WETH --per-tx N --daily N " +
    "[--fee-allowance N] [--max-fee-bps N] [--sends-per-hour N]. Shielded ETH counts as WETH.";

export type Decision = "allow" | "require_approval" | "deny";
export interface PolicyResult {
    decision: Decision;
    rules: string[];
}

export class PolicyEngine {
    private readonly store: Store;
    private readonly keys: Keystore;

    constructor(store: Store, keys: Keystore) {
        this.store = store;
        this.keys = keys;
    }

    /** Loads policy and checks its MAC. A missing or tampered policy fails closed. */
    load(): Policy {
        const row = this.store.getPolicyRow();
        if (!row) throw new Error("no policy set: open the signer window and set your limits");
        if (!this.keys.verifyMac(row.json, row.mac))
            throw new Error("policy MAC check failed: policy was changed outside the signer");
        return JSON.parse(row.json) as Policy;
    }

    save(p: Policy) {
        const json = JSON.stringify(p);
        this.store.putPolicyRow(json, this.keys.mac(json));
    }

    /** Replace a never-edited legacy default with DEFAULT_POLICY. Needs the unlocked MAC key. */
    upgradeLegacyDefault(): boolean {
        const row = this.store.getPolicyRow();
        if (!row || !this.keys.verifyMac(row.json, row.mac)) return false;
        const stored = canonical(JSON.parse(row.json));
        if (!LEGACY_DEFAULT_POLICIES.some((legacy) => canonical(legacy) === stored)) return false;
        this.save(DEFAULT_POLICY);
        return true;
    }

    /** The fee the policy allows for `amountBase` of `bucket`: the larger of maxFeeBps of it and the floor. */
    feeCapBase(p: Policy, bucket: string, amountBase: bigint, decimals: number): bigint {
        const byBps = (amountBase * BigInt(p.maxFeeBps)) / 10_000n;
        const floor = toBase(feeFloor(p, bucket), decimals);
        return byBps > floor ? byBps : floor;
    }

    /** A sentence per denied rule with the numbers involved, plus how to change the limits. */
    explain(d: ResolvedDraft, rules: string[], now = Date.now()): string {
        let p: Policy;
        try {
            p = this.load();
        } catch (e) {
            return `Blocked: ${(e as Error).message}`;
        }
        const bucket = d.policySymbol ?? d.tokenSymbol;
        const fmt = (base: bigint) => `${fromBase(base, d.decimals)} ${bucket}`;
        const amt = BigInt(d.amountBase);
        const lines: string[] = [];
        for (const rule of rules) {
            if (rule === "kill_switch")
                lines.push("The private wallet's kill switch is on (npm run wallet -- policy kill off).");
            else if (rule === "action_not_allowed")
                lines.push(`${d.action} is not an allowed action in the private-wallet policy.`);
            else if (rule === "token_not_allowed")
                lines.push(`${bucket} is not an allowed token in the private-wallet policy.`);
            else if (rule === "per_tx_cap")
                lines.push(`${fmt(amt)} is above the per-send limit of ${p.perTxMax[bucket] ?? "0"} ${bucket}.`);
            else if (rule === "daily_cap") {
                const used = this.store.committed(bucket, now - 24 * 3600_000);
                lines.push(
                    `${fmt(amt)} plus ${fmt(used)} already sent in 24h is above the daily limit of ${p.dailyMax[bucket] ?? "0"} ${bucket}.`,
                );
            } else if (rule === "rate_limit")
                lines.push(`Already ${p.maxSendsPerHour} private sends in the last hour (the hourly limit).`);
            else if (rule === "fee_cap") {
                lines.push(
                    `The fee (up to ${fmt(BigInt(d.maxFeeBase))}) is above the fee cap of ${fmt(this.feeCapBase(p, bucket, amt, d.decimals))} ` +
                        `(${p.maxFeeBps / 100}% of the amount, or a flat ${feeFloor(p, bucket)} ${bucket}). Broadcaster fees are gas, so small sends cost proportionally more.`,
                );
            } else lines.push(rule);
        }
        return `Blocked by your private-wallet limits. ${lines.join(" ")} ${SHIELDED_POLICY_HOW_TO}`;
    }

    evaluate(d: ResolvedDraft, now = Date.now()): PolicyResult {
        let p: Policy;
        try {
            p = this.load();
        } catch (e) {
            return { decision: "deny", rules: [(e as Error).message] };
        }

        const deny: string[] = [];
        const ask: string[] = [];
        const amt = BigInt(d.amountBase);
        const bucket = d.policySymbol ?? d.tokenSymbol;
        const units = (txt: string | undefined) => toBase(txt ?? "0", d.decimals);

        if (p.killSwitch) deny.push("kill_switch");
        // A private swap keeps funds inside the pool, so it follows private_transfer
        // unless the policy names private_swap explicitly.
        const actionAllowed =
            p.allowedActions.includes(d.action) ||
            (d.action === "private_swap" && p.allowedActions.includes("private_transfer"));
        if (!actionAllowed) deny.push("action_not_allowed");
        if (!p.allowedTokens.includes(bucket)) deny.push("token_not_allowed");
        if (p.perTxMax[bucket] === undefined || amt > units(p.perTxMax[bucket])) deny.push("per_tx_cap");
        const dayCommitted = this.store.committed(bucket, now - 24 * 3600_000);
        if (dayCommitted + amt > units(p.dailyMax[bucket])) deny.push("daily_cap");
        if (this.store.countSends(now - 3600_000) >= p.maxSendsPerHour) deny.push("rate_limit");
        if (BigInt(d.maxFeeBase) > this.feeCapBase(p, bucket, amt, d.decimals)) deny.push("fee_cap");

        if (amt > units(p.autoApproveMax[bucket])) ask.push("above_auto_approve");
        // The shielded wallet keeps no address book of its own, so every send is to an
        // address nobody here has seen before — always ask, regardless of amount or
        // auto-approve threshold. Shield/unshield also reveal on-chain data either way.
        ask.push(d.action === "private_transfer" ? "recipient_requires_review" : "public_onchain_data");

        if (deny.length) return { decision: "deny", rules: deny };
        if (ask.length) return { decision: "require_approval", rules: ask };
        return { decision: "allow", rules: [] };
    }
}

function toBase(text: string, decimals: number): bigint {
    const [w, f = ""] = text.split(".");
    return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}

function feeFloor(p: Policy, bucket: string): string {
    return p.maxFeeFloor?.[bucket] ?? DEFAULT_POLICY.maxFeeFloor?.[bucket] ?? "0";
}

function fromBase(base: bigint, decimals: number): string {
    const s = base.toString().padStart(decimals + 1, "0");
    const whole = s.slice(0, s.length - decimals);
    const frac = s.slice(s.length - decimals).replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : whole;
}

/** JSON with sorted keys, so equal policies compare equal whatever their key order. */
function canonical(value: unknown): string {
    return JSON.stringify(value, (_key, v) =>
        v && typeof v === "object" && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
            : v,
    );
}
