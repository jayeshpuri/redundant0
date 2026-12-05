/**
 * Shared Pi-side confirmation for changes to the signed wallet policy.
 *
 * Both /policy edit and a denied payment's "update policy?" prompt use this:
 * the human sees a field-level diff, one Allow/Deny card, and only then does
 * Pi write a fresh MAC with policy.key. The model never reaches this code.
 */
import { requestPermission, type PermissionHost } from "./packages/contactbook/src/index.ts";
import { isKnownChain } from "./packages/wallet/src/chains.ts";
import type { WalletMcpConfig } from "./packages/wallet/src/mcp/config.ts";
import { loadNetworks } from "./packages/wallet/src/mcp/networks.ts";
import { diffPolicyValues, type PolicyUpdateResult } from "./packages/wallet/src/mcp/policy-update.ts";
import { savePolicy, type PolicyError } from "./packages/wallet/src/mcp/policy.ts";
import type { Policy } from "./packages/wallet/src/mcp/policy.schema.ts";

export interface PolicyConfirmOptions {
    config: WalletMcpConfig;
    current: Policy;
    next: Policy;
    title: string;
    description: string;
    /** Context lines shown above the diff (the denied action, its reasons, ...). */
    context?: string[];
}

/** Show one human confirmation, then sign. Fail closed without a TUI. */
export async function confirmAndSignPolicy(
    ctx: PermissionHost,
    options: PolicyConfirmOptions,
    signal?: AbortSignal,
): Promise<PolicyUpdateResult> {
    if (ctx?.mode !== "tui" || !ctx.hasUI) {
        return { applied: false, reason: "No interactive UI to confirm the policy." };
    }
    // savePolicy only checks the schema; the loader also checks chains. Refuse
    // here so a typo in the editor cannot leave a signed policy that bricks
    // every payment until someone edits the file again.
    try {
        const configured = new Set(loadNetworks(options.config).networks.map((network) => network.chainId));
        const next = options.next;
        const chains = [
            ...next.chains,
            ...next.tokens.map((token) => token.chainId),
            ...(next.agent?.venues ?? []).map((venue) => venue.chainId),
            ...(next.agent?.delegation ? [next.agent.delegation.chainId] : []),
        ];
        const unknown = [...new Set(chains.filter((id) => !isKnownChain(id) && !configured.has(id)))];
        if (unknown.length) {
            return {
                applied: false,
                reason: `Unknown chain(s) ${unknown.join(", ")}; add them in /networks before signing.`,
            };
        }
    } catch (error) {
        return { applied: false, reason: error instanceof Error ? error.message : String(error) };
    }

    const lines = diffPolicyValues(options.current, options.next);
    if (lines.length === 0) return { applied: false, reason: "no_change" };

    const allowed = await requestPermission(
        ctx,
        {
            title: options.title,
            description: options.description,
            details: [
                ...(options.context ?? []),
                ...(options.context?.length ? [""] : []),
                "Policy changes:",
                ...lines,
                "",
                "A fresh MAC is written automatically when you allow.",
                "The model cannot approve this. Deny on Esc or close.",
            ].join("\n"),
        },
        signal,
    );
    if (!allowed || signal?.aborted) return { applied: false, reason: "declined" };

    try {
        const saved = savePolicy(options.config, options.next);
        return { applied: true, hash: saved.hash };
    } catch (error) {
        const reason =
            error && typeof error === "object" && "code" in error
                ? `${(error as PolicyError).code}: ${error instanceof Error ? error.message : String(error)}`
                : error instanceof Error
                  ? error.message
                  : String(error);
        return { applied: false, reason };
    }
}
