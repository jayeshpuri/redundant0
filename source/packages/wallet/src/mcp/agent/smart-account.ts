/**
 * EIP-7702 smart account + MetaMask Delegation Framework tools
 * (Smart Accounts Kit / ERC-7715 "Advanced Permissions" semantics).
 *
 *   wallet_smart_account_status    is this EOA delegated, to what, is the framework configured
 *   wallet_smart_account_upgrade   7702-delegate the EOA to EIP7702StatelessDeleGator (or reset)
 *   wallet_delegation_create       sign a delegation with caveats (spend caps, periods, targets, expiry)
 *   wallet_delegations             list delegations this wallet signed, with on-chain revocation state
 *   wallet_delegation_revoke       DelegationManager.disableDelegation
 *   wallet_delegation_redeem       act as the DELEGATE: redeemDelegations (the delegator's caveats
 *                                  are enforced on-chain; this wallet pays the gas: the "gasless for
 *                                  the delegator" relayer pattern)
 *
 * The framework addresses come from the signed policy (`agent.delegation`).
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { randomUUID } from "node:crypto";
import {
    Contract,
    TypedDataEncoder,
    ZeroAddress,
    formatEther,
    getAddress,
    isHexString,
    parseEther,
    parseUnits,
    verifyTypedData,
} from "ethers";
import { z } from "zod";

import { auditBase, maybeMask, refreshPolicy, runtime, safeAudit } from "../state.ts";
import { setCodeApprovalHash } from "../wallet.ts";
import {
    accounts,
    askHuman,
    chunk,
    delegationFile,
    errorText,
    executeCalls,
    findToken,
    MAX_WINDOW_LINE,
    outflow,
    ready,
    reply,
    requests,
    resolveOutflows,
    savedContactAddresses,
    signerChanged,
} from "./context.ts";
import { callEffects, decodeCalldata } from "./decode.ts";
import {
    DELEGATION_MANAGER,
    DELEGATION_TYPES,
    ROOT_AUTHORITY,
    caveatsFor,
    delegationDomain,
    delegationMessage,
    disableCalldata,
    encodePermissionContext,
    newDelegation,
    parseDelegation,
    redeemCalldata,
    serializeDelegation,
    type Delegation,
    type PermissionSpec,
} from "./delegation.ts";
import { loadDelegations, MAX_GRANT_HOURS, saveDelegation } from "./delegation-store.ts";
import {
    agentPolicy,
    chargeId,
    checkTokenCaps,
    grantWindowExposure,
    usdValue,
    type OutflowItem,
} from "./policy-agent.ts";
import { assessCall } from "./threat.ts";

/**
 * A confirmed 7702 receipt and the account's `getCode` can be read from
 * different views for a moment. Poll briefly before declaring the upgrade
 * failed.
 */
async function delegatedToAfter(
    wallet: NonNullable<typeof runtime.wallet>,
    target: string,
    timeoutMs = 5_000,
): Promise<string | undefined> {
    const deadline = Date.now() + timeoutMs;
    let now = await wallet.delegatedImplementation();
    while ((now ?? ZeroAddress) !== target && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        now = await wallet.delegatedImplementation();
    }
    return now;
}

export function delegationHash(d: Delegation): string {
    return TypedDataEncoder.from(DELEGATION_TYPES).hashStruct("Delegation", delegationMessage(d));
}

function framework() {
    const state = ready();
    if ("error" in state) return { error: state.error } as const;
    const cfg = agentPolicy(state.policy.policy).delegation;
    if (!cfg || cfg.chainId !== state.wallet.chainId) {
        return {
            error: `no Delegation Framework for chain ${state.wallet.chainId} in the signed policy (agent.delegation)`,
        } as const;
    }
    return { ...state, cfg } as const;
}

const PermissionInput = z.object({
    type: z.enum(["native-token-allowance", "native-token-periodic", "erc20-token-allowance", "erc20-token-periodic"]),
    amount: z
        .string()
        .regex(/^\d+(?:\.\d+)?$/)
        .describe("Cap in token units (total for *-allowance, per period for *-periodic)."),
    token: z.string().max(42).optional().describe("ERC-20 symbol or address (erc20-* types)."),
    periodHours: z
        .number()
        .positive()
        .max(24 * 366)
        .optional()
        .describe("Period length for *-periodic, default 24."),
});

export function registerSmartAccountTools(server: McpServer): void {
    server.registerTool(
        "wallet_smart_account_status",
        {
            description:
                "Whether the active account is an EIP-7702 smart account (and delegated to the signed EIP7702StatelessDeleGator), plus the configured Delegation Framework. Read-only.",
            inputSchema: {},
        },
        async () => {
            const wallet = runtime.wallet;
            if (!wallet?.connected) return reply({ error: runtime.startupError ?? wallet?.error }, true);
            const cfg = agentPolicy(runtime.policy?.policy).delegation;
            const implementation = await wallet.delegatedImplementation();
            return reply({
                account: wallet.address,
                delegatedTo: implementation ?? null,
                smartAccount: Boolean(implementation && cfg && implementation === getAddress(cfg.statelessDeleGator)),
                framework:
                    cfg && cfg.chainId === wallet.chainId
                        ? {
                              delegationManager: cfg.delegationManager,
                              statelessDeleGator: cfg.statelessDeleGator,
                              enforcers: Object.keys(cfg.enforcers),
                          }
                        : null,
                enables: ["atomic batches (approve + action in one tx)", "delegations with on-chain spending caps"],
            });
        },
    );

    server.registerTool(
        "wallet_smart_account_upgrade",
        {
            description:
                "EIP-7702: turn the active EOA into a smart account by delegating its code to the signed EIP7702StatelessDeleGator (same address, same key), or `reset` to remove it. Enables atomic batching and delegations. Opens an approval window. Only when the user asks.",
            inputSchema: {
                action: z.enum(["upgrade", "reset"]).default("upgrade"),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ action, intent }) => {
            const fw = framework();
            if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
            const { wallet, cfg } = fw;
            const target = action === "upgrade" ? getAddress(cfg.statelessDeleGator) : ZeroAddress;
            const current = await wallet.delegatedImplementation();
            if ((current ?? ZeroAddress) === target)
                return reply({
                    state: "applied",
                    note: action === "upgrade" ? "already a smart account" : "already a plain EOA",
                });
            const request = requests.create({
                kind: "smart_account",
                chainId: wallet.chainId,
                account: wallet.address,
                intent,
                summary:
                    action === "upgrade"
                        ? `Upgrade ${wallet.address} to an EIP-7702 smart account`
                        : `Remove smart-account code from ${wallet.address}`,
                reasons: ["account_code_change_requires_approval"],
                warnings: [],
            });
            const approvedHash = setCodeApprovalHash(wallet.address, target, wallet.chainId);
            const approval = await askHuman({
                title: action === "upgrade" ? "Upgrade to a smart account (EIP-7702)" : "Remove smart-account code",
                lines: [
                    request.summary,
                    action === "upgrade"
                        ? `Code: MetaMask EIP7702StatelessDeleGator at ${target} (from your signed policy)`
                        : "Your account becomes a plain EOA again.",
                    "Your address and key stay the same. Delegations you signed only work while upgraded.",
                ],
                counterparty: target,
                counterpartyLabel: action === "upgrade" ? "EIP7702StatelessDeleGator" : "reset",
                chainId: wallet.chainId,
                networkName: wallet.activeNetwork.name,
                payloadHash: approvedHash,
                reasons: request.reasons,
                warnings: [],
            });
            if (!approval.allowed)
                return reply(requests.update(request.pollingId, { state: "declined", error: approval.reason }), true);
            try {
                const hash = await wallet.setCode(target, approvedHash);
                requests.update(request.pollingId, { state: "submitted", txHashes: [hash] });
                const receipt = await wallet.waitForReceipt(hash, runtime.config.approvalTimeoutMs);
                if (receipt.status !== "confirmed") throw new Error(`upgrade transaction ${receipt.status}`);
                const now = await delegatedToAfter(wallet, target);
                if ((now ?? ZeroAddress) !== target)
                    throw new Error(`account code is ${now ?? "empty"} after the ${action}`);
                safeAudit({
                    ...auditBase(request.pollingId),
                    event: "account_change",
                    proposal: { action: `7702_${action}`, implementation: target },
                    txHash: hash,
                });
                return reply(
                    requests.update(request.pollingId, { state: "confirmed", result: { delegatedTo: now ?? null } }),
                );
            } catch (error) {
                return reply(requests.update(request.pollingId, { state: "failed", error: errorText(error) }), true);
            }
        },
    );

    server.registerTool(
        "wallet_delegation_create",
        {
            description:
                "Sign a delegation that lets another account (e.g. a sub-agent) spend from this smart account within on-chain caveats (MetaMask Advanced Permissions / ERC-7715 types): native or ERC-20, total allowance or per-period, optional allowed targets/methods, expiry and call limit. Needs a smart account (wallet_smart_account_upgrade). Opens an approval window. Returns the signed delegation to hand to the delegate.",
            inputSchema: {
                delegate: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
                permission: PermissionInput,
                allowedTargets: z
                    .array(z.string().regex(/^0x[0-9a-fA-F]{40}$/))
                    .max(10)
                    .optional(),
                allowedMethods: z
                    .array(z.string().max(120))
                    .max(10)
                    .optional()
                    .describe("Selectors (0x12345678) or signatures like 'transfer(address,uint256)'."),
                expiresInHours: z.number().positive().max(MAX_GRANT_HOURS).optional(),
                maxCalls: z.number().int().positive().max(1_000_000).optional(),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ delegate, permission, allowedTargets, allowedMethods, expiresInHours, maxCalls, intent }) => {
            const fw = framework();
            if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
            const { wallet, policy, cfg } = fw;
            if ((await wallet.delegatedImplementation()) !== getAddress(cfg.statelessDeleGator)) {
                return reply(
                    {
                        state: "denied",
                        error: "this account is not a smart account yet; run wallet_smart_account_upgrade first",
                    },
                    true,
                );
            }
            const agent = agentPolicy(policy.policy);
            const native = permission.type.startsWith("native");
            const token = native ? undefined : findToken(wallet.chainId, permission.token ?? "");
            if (!native && !token)
                return reply({ state: "denied", error: `unknown token "${permission.token ?? ""}"` }, true);
            const symbol = native ? wallet.activeNetwork.nativeSymbol : token!.symbol;
            const decimals = native ? 18 : token!.decimals;
            let amount: bigint;
            try {
                amount = native ? parseEther(permission.amount) : parseUnits(permission.amount, decimals);
            } catch {
                return reply({ state: "denied", error: `amount has more than ${decimals} decimals` }, true);
            }
            // Periods and expiry use chain time: the enforcers compare against block.timestamp.
            const chainNow = Number(
                (await wallet.readProvider().getBlock("latest"))?.timestamp ?? Math.floor(Date.now() / 1000),
            );
            const spec: PermissionSpec = {
                type: permission.type,
                amount,
                token: token?.address,
                periodSeconds: Math.round((permission.periodHours ?? 24) * 3600),
                startTimestamp: chainNow,
                allowedTargets,
                allowedMethods,
                validUntil: expiresInHours ? Math.floor(chainNow + expiresInHours * 3600) : undefined,
                maxCalls,
            };
            let caveats;
            try {
                caveats = caveatsFor(spec, cfg, chainNow);
            } catch (error) {
                return reply({ state: "denied", error: errorText(error) }, true);
            }

            // Guard mode: the delegate must be allowlisted and its worst-case spend
            // inside one outflow window must fit what is LEFT of the rolling budget
            // (on-chain redemptions never reach the ledger, so the grant's exposure
            // is recorded as outflow when it is signed). In every mode the grant must
            // expire: a never-expiring spending key is refused even in beast mode.
            // Re-run after approval against the policy and prices of that moment.
            const periodic = permission.type.endsWith("periodic");
            const expiresAt = (spec.validUntil ?? 0) * 1000;
            const startsAt = chainNow * 1000;
            // Signed per-token caps: one redemption can move `amount` (maxPerTx), and the
            // grant's worst case inside 24 hours is charged to the shared daily ledger
            // until it expires (maxDaily). Hard limits in every mode, like prepare_payment.
            const periodsIn24h = grantWindowExposure({
                periodic,
                amount: 1,
                periodHours: spec.periodSeconds! / 3600,
                windowHours: 24,
                expiresInHours: (expiresAt - startsAt) / 3600_000,
            });
            const capItem: OutflowItem = {
                symbol,
                amount,
                decimals,
                asset: native ? "native" : token!.address,
                recipient: delegate,
                dailyAmount: amount * BigInt(periodsIn24h),
            };
            const capsFor = (current: typeof policy.policy, exceptReservation?: string) =>
                checkTokenCaps(
                    current,
                    { chainId: wallet.chainId, nativeSymbol: wallet.activeNetwork.nativeSymbol, outflows: [capItem] },
                    runtime.ledger,
                    exceptReservation,
                );
            const assess = (current: typeof agent, exceptReservation?: string, signed = policy.policy) => {
                const caps = capsFor(signed, exceptReservation);
                const findings: string[] = [...caps.findings];
                const known = new Set(
                    [...current.allowlists.addresses, ...savedContactAddresses()].map((a) => a.toLowerCase()),
                );
                if (!known.has(delegate.toLowerCase())) findings.push(`delegate_not_allowlisted:${delegate}`);
                const usd = usdValue({ symbol, amount, decimals }, current.prices);
                const exposureUsd =
                    usd === undefined
                        ? undefined
                        : grantWindowExposure({
                              periodic,
                              amount: usd,
                              periodHours: spec.periodSeconds! / 3600,
                              windowHours: current.outflow.windowHours,
                              expiresInHours: (expiresAt - startsAt) / 3600_000,
                          });
                let usedUsd = Infinity;
                let unreadable = false;
                try {
                    usedUsd = outflow.windowUsd(current.outflow.windowHours, Date.now(), exceptReservation);
                } catch {
                    unreadable = true;
                }
                const remainingUsd = Math.max(0, Number(current.outflow.limitUsd) - usedUsd);
                if (!Number.isFinite(usedUsd)) findings.push("outflow_exposure_unknown");
                if (exposureUsd === undefined) findings.push(`unpriced_grant:${symbol}`);
                else if (exposureUsd > remainingUsd)
                    findings.push(
                        `grant_above_remaining_outflow:${exposureUsd.toFixed(2)}>${remainingUsd.toFixed(2)}USD/${current.outflow.windowHours}h`,
                    );
                const deny = [...caps.deny, ...(current.mode === "guard" ? findings : [])];
                if (unreadable) deny.push("outflow_ledger_unreadable");
                if (!expiresInHours || expiresAt <= startsAt) deny.push("no_expiry");
                else if (expiresAt <= Date.now()) deny.push("grant_expired");
                const warnings = current.mode === "beast" ? findings.map((f) => `beast_mode:${f}`) : [];
                return { usd, exposureUsd, usedUsd, deny, warnings, charges: caps.charges };
            };
            // No await from here to the reservation below.
            const { usd, exposureUsd, usedUsd, deny, warnings, charges } = assess(agent);

            const periodText = permission.type.endsWith("periodic")
                ? ` per ${permission.periodHours ?? 24}h`
                : " in total";
            const summary = `Let ${delegate} spend up to ${permission.amount} ${symbol}${periodText} from ${wallet.address}`;
            if (deny.length) {
                const request = requests.create({
                    kind: "delegation",
                    chainId: wallet.chainId,
                    account: wallet.address,
                    intent,
                    summary,
                    reasons: deny,
                    warnings,
                    state: "denied",
                });
                return reply(request, true);
            }
            const reservation = `grant:${randomUUID()}`;
            outflow.reserve(reservation, exposureUsd ?? 0);
            for (const charge of charges)
                runtime.ledger.reserve(
                    chargeId(reservation, charge.token),
                    charge.amount,
                    charge.token,
                    wallet.chainId,
                );
            try {
                const delegator = wallet.address;
                const delegation = newDelegation(delegator, delegate, caveats);
                const domain = delegationDomain(wallet.chainId, cfg.delegationManager);
                const hash = delegationHash(delegation);
                const request = requests.create({
                    kind: "delegation",
                    chainId: wallet.chainId,
                    account: delegator,
                    intent,
                    summary,
                    reasons: ["delegation_grants_spending"],
                    warnings,
                });
                const approval = await askHuman({
                    title: "Grant a spending permission (delegation)",
                    lines: [
                        ...(intent ? [`Intent (from the agent): ${intent}`] : []),
                        summary,
                        ...(allowedTargets?.length ? [`Only to: ${allowedTargets.join(", ")}`] : []),
                        ...(allowedMethods?.length ? [`Only functions: ${allowedMethods.join(", ")}`] : []),
                        expiresInHours
                            ? `Expires: ${new Date(expiresAt).toISOString()}`
                            : "Expires: never (revoke with wallet_delegation_revoke)",
                        ...(maxCalls ? [`At most ${maxCalls} redemption(s)`] : []),
                        usd !== undefined ? `Worth up to $${usd.toFixed(2)}${periodText}` : "Unpriced",
                        ...(exposureUsd !== undefined
                            ? [
                                  `Counts $${exposureUsd.toFixed(2)} against your ${agent.outflow.windowHours}h outflow limit ($${usedUsd.toFixed(2)} of $${Number(agent.outflow.limitUsd).toFixed(2)} used)`,
                              ]
                            : []),
                        "Enforced on-chain by MetaMask caveat enforcers; you can revoke it at any time.",
                    ],
                    amount: permission.amount,
                    symbol,
                    counterparty: delegate,
                    counterpartyLabel: "delegate",
                    chainId: wallet.chainId,
                    networkName: wallet.activeNetwork.name,
                    payloadHash: TypedDataEncoder.hash(domain, DELEGATION_TYPES, delegationMessage(delegation)),
                    reasons: request.reasons,
                    warnings,
                });
                if (!approval.allowed)
                    return reply(
                        requests.update(request.pollingId, {
                            state: "declined",
                            error: approval.details ?? approval.reason,
                        }),
                        true,
                    );
                const moved = signerChanged(wallet, delegator);
                if (moved) return reply(requests.update(request.pollingId, { state: "failed", error: moved }), true);
                // The approval window may have been open for minutes: re-check against
                // the signed policy of this moment before signing anything.
                const latest = refreshPolicy();
                if (!latest)
                    return reply(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: "policy became invalid during approval; nothing was signed",
                        }),
                        true,
                    );
                if (runtime.wallet !== wallet)
                    return reply(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: "the wallet or network changed after approval; nothing was signed",
                        }),
                        true,
                    );
                const latestAgent = agentPolicy(latest.policy);
                const latestCfg = latestAgent.delegation;
                if (
                    !latestCfg ||
                    latestCfg.chainId !== wallet.chainId ||
                    getAddress(latestCfg.delegationManager) !== getAddress(cfg.delegationManager)
                ) {
                    return reply(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: "the Delegation Framework in the signed policy changed during approval; nothing was signed",
                        }),
                        true,
                    );
                }
                const recheck = assess(latestAgent, reservation, latest.policy);
                if (recheck.deny.length) {
                    safeAudit({
                        ...auditBase(request.pollingId),
                        event: "agent_denied",
                        error: `post_approval_recheck:${recheck.deny.join(",")}`,
                    });
                    return reply(
                        requests.update(request.pollingId, {
                            state: "denied",
                            reasons: recheck.deny,
                            error: "refused by the policy re-check after approval; nothing was signed",
                        }),
                        true,
                    );
                }
                try {
                    delegation.signature = await wallet.signTypedData(
                        domain,
                        DELEGATION_TYPES,
                        delegationMessage(delegation),
                        [
                            `Grant a delegation to ${delegate}`,
                            `Approval code: ${TypedDataEncoder.hash(domain, DELEGATION_TYPES, delegationMessage(delegation))}`,
                        ],
                    );
                } catch (error) {
                    return reply(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: `${errorText(error)} (nothing was signed)`,
                        }),
                        true,
                    );
                }
                try {
                    runtime.ledger.locked(() =>
                        outflow.locked(() => {
                            if (
                                refreshPolicy()?.hash !== latest.hash ||
                                runtime.wallet !== wallet ||
                                wallet.chainId !== cfg.chainId ||
                                signerChanged(wallet, delegator)
                            )
                                throw new Error("Policy, wallet, or network changed.");
                            const final = assess(latestAgent, reservation, latest.policy);
                            if (final.deny.length) throw new Error(final.deny.join(", "));
                            const now = Date.now();
                            // The grant's 24h worst case stays on the shared spend ledger until it expires.
                            for (const charge of final.charges)
                                runtime.ledger.recordLocked({
                                    ts: now,
                                    expiresAt,
                                    id: chargeId(request.pollingId, charge.token),
                                    kind: charge.kind,
                                    chainId: wallet.chainId,
                                    token: charge.token,
                                    to: delegate,
                                    value: charge.amount.toString(),
                                    fee: "0",
                                    txHash: `delegation:${hash}`,
                                });
                            outflow.recordLocked({
                                ts: now,
                                id: request.pollingId,
                                usd: final.usd ?? null,
                                unpriced: final.usd === undefined ? true : undefined,
                                grant: {
                                    startsAt,
                                    expiresAt,
                                    periodMs: periodic ? spec.periodSeconds! * 1000 : undefined,
                                },
                            });
                            saveDelegation(delegationFile, {
                                hash,
                                chainId: wallet.chainId,
                                createdAt: now,
                                summary,
                                delegation: serializeDelegation(delegation),
                                charge: { id: request.pollingId, expiresAt },
                            });
                            outflow.release(reservation);
                        }),
                    );
                } catch (error) {
                    return reply(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: `Spend claim refused; no grant was released: ${errorText(error)}`,
                        }),
                        true,
                    );
                }
                safeAudit({
                    ...auditBase(request.pollingId),
                    event: "agent_signed",
                    proposal: { kind: "delegation", delegate, hash, type: permission.type },
                });
                return reply({
                    ...requests.update(request.pollingId, {
                        state: "signed",
                        result: { delegationHash: hash, delegate },
                    }),
                    delegationHash: hash,
                    delegation: serializeDelegation(delegation),
                    permissionContext: encodePermissionContext([delegation]),
                    delegationManager: cfg.delegationManager,
                    howToUse:
                        "The delegate calls DelegationManager.redeemDelegations([permissionContext], [singleMode], [packed(target, value, callData)]), e.g. with wallet_delegation_redeem.",
                });
            } finally {
                outflow.release(reservation);
                for (const charge of charges) runtime.ledger.release(chargeId(reservation, charge.token));
            }
        },
    );

    server.registerTool(
        "wallet_delegations",
        {
            description:
                "Delegations this wallet signed, with their caveats and whether they are revoked on-chain. Read-only.",
            inputSchema: {},
        },
        async () => {
            const fw = framework();
            if ("error" in fw) return reply({ error: fw.error }, true);
            const manager = new Contract(fw.cfg.delegationManager, DELEGATION_MANAGER, fw.wallet.readProvider());
            const out = [];
            for (const entry of loadDelegations(delegationFile).filter((d) => d.chainId === fw.wallet.chainId)) {
                const disabled = (await manager.disabledDelegations(entry.hash).catch(() => undefined)) as
                    boolean | undefined;
                out.push({
                    hash: entry.hash,
                    summary: entry.summary,
                    delegate: maybeMask(entry.delegation.delegate),
                    createdAt: new Date(entry.createdAt).toISOString(),
                    revoked: disabled ?? null,
                });
            }
            return reply({ delegations: out });
        },
    );

    server.registerTool(
        "wallet_delegation_revoke",
        {
            description:
                "Revoke a delegation this wallet signed (DelegationManager.disableDelegation). Opens an approval window.",
            inputSchema: { hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/), intent: z.string().max(200).optional() },
        },
        async ({ hash, intent }) => {
            const fw = framework();
            if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
            const entry = loadDelegations(delegationFile).find((d) => d.hash.toLowerCase() === hash.toLowerCase());
            if (!entry)
                return reply({ state: "denied", error: "unknown delegation hash (see wallet_delegations)" }, true);
            const delegation = parseDelegation(entry.delegation);
            if (delegation.delegator !== fw.wallet.address)
                return reply(
                    { state: "denied", error: "only the delegator account can revoke it; switch accounts first" },
                    true,
                );
            const result = await executeCalls({
                kind: "delegation",
                title: "Revoke a delegation",
                intent,
                summary: `Revoke: ${entry.summary}`,
                calls: [
                    {
                        to: getAddress(fw.cfg.delegationManager),
                        value: 0n,
                        data: disableCalldata(delegation),
                        label: "disableDelegation",
                    },
                ],
                outflows: [],
            });
            return reply(result.request, !result.ok);
        },
    );

    server.registerTool(
        "wallet_delegation_redeem",
        {
            description:
                "Use a delegation granted TO this wallet: call a target as the delegator, within the delegator's on-chain caveats (DelegationManager.redeemDelegations). This wallet pays the gas. Opens an approval window.",
            inputSchema: {
                delegation: z
                    .string()
                    .min(2)
                    .max(32_768)
                    .describe("The signed delegation JSON from wallet_delegation_create."),
                to: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
                value: z
                    .string()
                    .regex(/^\d+(?:\.\d{1,18})?$/)
                    .default("0")
                    .describe("Native value in ETH units sent from the delegator."),
                data: z
                    .string()
                    .max(5_602)
                    .default("0x")
                    .describe("Inner calldata, shown byte-for-byte in the approval window (at most ~2,800 bytes)."),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ delegation: raw, to, value, data, intent }) => {
            const fw = framework();
            if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
            let delegation: Delegation;
            try {
                delegation = parseDelegation(JSON.parse(raw));
            } catch (error) {
                return reply({ state: "denied", error: `malformed delegation: ${errorText(error)}` }, true);
            }
            const { wallet, policy, cfg } = fw;
            if (delegation.delegate !== wallet.address)
                return reply(
                    { state: "denied", error: `this delegation is for ${delegation.delegate}, not the active account` },
                    true,
                );
            if (!isHexString(data) || data.length % 2 !== 0)
                return reply({ state: "denied", error: "data must be 0x-prefixed hex bytes" }, true);
            if (delegation.authority.toLowerCase() !== ROOT_AUTHORITY)
                return reply(
                    { state: "denied", error: "only root delegations (no re-delegation chain) can be redeemed" },
                    true,
                );
            // The model supplies this JSON: prove the delegator really signed it and
            // has not revoked it before building anything on top of it.
            let recovered: string;
            try {
                recovered = verifyTypedData(
                    delegationDomain(wallet.chainId, cfg.delegationManager),
                    DELEGATION_TYPES,
                    delegationMessage(delegation),
                    delegation.signature,
                );
            } catch (error) {
                return reply(
                    { state: "denied", error: `delegation signature does not verify: ${errorText(error)}` },
                    true,
                );
            }
            if (getAddress(recovered) !== delegation.delegator) {
                return reply(
                    {
                        state: "denied",
                        error: `delegation is not signed by its delegator ${delegation.delegator} (only EOA / EIP-7702 delegators are supported)`,
                    },
                    true,
                );
            }
            const manager = new Contract(cfg.delegationManager, DELEGATION_MANAGER, wallet.readProvider());
            const revoked = (await manager.disabledDelegations(delegationHash(delegation)).catch(() => undefined)) as
                boolean | undefined;
            if (revoked === undefined)
                return reply(
                    {
                        state: "failed",
                        error: "could not read the delegation's revocation state from the DelegationManager",
                    },
                    true,
                );
            if (revoked) return reply({ state: "denied", error: "this delegation was revoked on-chain" }, true);

            // Caveat `args` are NOT covered by the delegator's signature: whoever
            // redeems (here, the model) chooses them, and some enforcers read them.
            // Every non-empty one is shown byte-for-byte and flagged.
            const argCaveats = delegation.caveats
                .map((caveat, index) => ({ index, caveat }))
                .filter(({ caveat }) => caveat.args !== "0x" && caveat.args !== "");
            for (const { caveat } of argCaveats) {
                if (!isHexString(caveat.args) || caveat.args.length % 2 !== 0)
                    return reply({ state: "denied", error: "caveat args must be 0x-prefixed hex bytes" }, true);
            }
            if (argCaveats.reduce((sum, { caveat }) => sum + caveat.args.length, 0) > 2_000) {
                return reply(
                    { state: "denied", error: "caveat args are too long to show in the approval window" },
                    true,
                );
            }
            const argLines = argCaveats.flatMap(({ index, caveat }) => [
                `Caveat ${index + 1} (enforcer ${caveat.enforcer}) args, NOT signed by the delegator, chosen by the redeemer:`,
                ...chunk(caveat.args, MAX_WINDOW_LINE),
            ]);

            const target = getAddress(to);
            const wei = parseEther(value);
            const inner = decodeCalldata(data);
            // The inner call is what actually runs: give it the same threat check and
            // guard allowlists as a direct call.
            const agent = agentPolicy(policy.policy);
            const verified = savedContactAddresses();
            const allow = new Set(
                [
                    ...agent.allowlists.addresses,
                    ...verified,
                    ...policy.policy.tokens.filter((t) => t.chainId === wallet.chainId).map((t) => t.address),
                ].map((a) => a.toLowerCase()),
            );
            const deny = new Set((agent.denylist ?? []).map((a) => a.toLowerCase()));
            const hasCode = async (address: string) =>
                ((await wallet
                    .readProvider()
                    .getCode(address)
                    .catch(() => "0x")) ?? "0x") !== "0x";
            const threat = assessCall({
                to: target,
                data,
                value: wei,
                decoded: inner,
                targetHasCode: await hasCode(target),
                spenderHasCode: inner.spender ? await hasCode(inner.spender) : undefined,
                isAllowed: (a) => allow.has(a.toLowerCase()),
                isDenied: (a) => deny.has(a.toLowerCase()),
            });
            // Funds from one of this wallet's own accounts count toward its outflow
            // limit; a third party's funds are capped by its own on-chain caveats.
            const ownFunds = accounts
                .list()
                .some((account) => account.address.toLowerCase() === delegation.delegator.toLowerCase());
            // The inner call runs as the delegator: its nested calls, recipients and
            // outflows are read the same way as a direct wallet_send_transaction.
            const innerEffects = callEffects({ to: target, value: wei, data }, delegation.delegator);
            const outflows: OutflowItem[] = ownFunds
                ? await resolveOutflows(
                      wallet.readProvider(),
                      wallet.chainId,
                      wallet.activeNetwork.nativeSymbol,
                      innerEffects,
                  )
                : [];
            const result = await executeCalls({
                kind: "delegation",
                title: "Use a delegation",
                intent,
                summary: `As delegate of ${delegation.delegator}: ${inner.summary} [to ${target}${wei > 0n ? `, ${formatEther(wei)} ETH` : ""}]`,
                calls: [
                    {
                        to: getAddress(cfg.delegationManager),
                        value: 0n,
                        data: redeemCalldata([delegation], target, wei, data),
                        label: "redeemDelegations",
                    },
                ],
                outflows,
                counterparties: [target, ...innerEffects.targets, ...innerEffects.spenders],
                tokenRecipients: innerEffects.recipients,
                policyFindings: ownFunds
                    ? innerEffects.unresolved.map((reason) => `outflow_undetermined:${reason}`)
                    : [],
                alwaysDeny: [
                    ...(threat.level === "malicious" ? threat.reasons.map((r) => `malicious_inner_call:${r}`) : []),
                    ...innerEffects.delegationCalls.map((name) => `nested_delegation_framework_call:${name}`),
                ],
                warnings: [
                    ...(threat.level === "flagged" ? threat.reasons.map((r) => `inner_call:${r}`) : []),
                    ...argCaveats.map(({ index }) => `unsigned_caveat_args:${index + 1}`),
                ],
                extraLines: [
                    ...argLines,
                    `Funds come from ${delegation.delegator}${ownFunds ? " (one of YOUR accounts: counts toward your outflow limit)" : ""}; its caveats are checked on-chain and revert the call if exceeded.`,
                    `Inner call to ${target}, calldata all ${(data.length - 2) / 2} bytes:`,
                    ...chunk(data, MAX_WINDOW_LINE),
                ],
            });
            return reply(result.request, !result.ok);
        },
    );
}
