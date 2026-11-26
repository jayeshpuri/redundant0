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
  maxFeeBps: number;                      // fee cap as basis points of the amount (100 = 1%)
  allowUnverifiedRecipients: boolean;     // raw addresses not in the address book
}

export const DEFAULT_POLICY: Policy = {
  killSwitch: false,
  allowedActions: ["private_transfer", "unshield", "shield", "private_swap"],
  allowedTokens: ["USDC", "WETH"],
  perTxMax: { USDC: "100", WETH: "0.1" },
  dailyMax: { USDC: "300", WETH: "0.5" },
  autoApproveMax: { USDC: "0", WETH: "0" },
  maxSendsPerHour: 5,
  maxFeeBps: 300,
  allowUnverifiedRecipients: true,
};

export type Decision = "allow" | "require_approval" | "deny";
export interface PolicyResult { decision: Decision; rules: string[] }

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
    if (!this.keys.verifyMac(row.json, row.mac)) throw new Error("policy MAC check failed: policy was changed outside the signer");
    return JSON.parse(row.json) as Policy;
  }

  save(p: Policy) {
    const json = JSON.stringify(p);
    this.store.putPolicyRow(json, this.keys.mac(json));
  }

  evaluate(d: ResolvedDraft, now = Date.now()): PolicyResult {
    let p: Policy;
    try { p = this.load(); } catch (e) { return { decision: "deny", rules: [(e as Error).message] }; }

    const deny: string[] = [];
    const ask: string[] = [];
    const amt = BigInt(d.amountBase);
    const bucket = d.policySymbol ?? d.tokenSymbol;
    const units = (txt: string | undefined) => toBase(txt ?? "0", d.decimals);

    if (p.killSwitch) deny.push("kill_switch");
    // A private swap keeps funds inside the pool, so it follows private_transfer
    // unless the policy names private_swap explicitly.
    const actionAllowed =
      p.allowedActions.includes(d.action) || (d.action === "private_swap" && p.allowedActions.includes("private_transfer"));
    if (!actionAllowed) deny.push("action_not_allowed");
    if (!p.allowedTokens.includes(bucket)) deny.push("token_not_allowed");
    if (p.perTxMax[bucket] === undefined || amt > units(p.perTxMax[bucket])) deny.push("per_tx_cap");
    const dayCommitted = this.store.committed(bucket, now - 24 * 3600_000);
    if (dayCommitted + amt > units(p.dailyMax[bucket])) deny.push("daily_cap");
    if (this.store.countSends(now - 3600_000) >= p.maxSendsPerHour) deny.push("rate_limit");
    if (BigInt(d.maxFeeBase) * 10_000n > amt * BigInt(p.maxFeeBps)) deny.push("fee_cap");
    if (d.recipientSource === "unverified" && !p.allowUnverifiedRecipients) deny.push("unverified_recipient_blocked");

    if (amt > units(p.autoApproveMax[bucket])) ask.push("above_auto_approve");
    if (d.recipientSource === "unverified") ask.push("unverified_recipient");
    if (d.action !== "private_transfer") ask.push("public_onchain_data"); // shield/unshield reveal data: always ask

    if (deny.length) return { decision: "deny", rules: deny };
    if (ask.length) return { decision: "require_approval", rules: ask };
    return { decision: "allow", rules: [] };
  }
}

function toBase(text: string, decimals: number): bigint {
  const [w, f = ""] = text.split(".");
  return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}
