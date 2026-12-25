/**
 * Shared pipeline for agent-wallet actions.
 *
 * executeCalls(): decode -> threat check -> guard/beast policy -> reserve the
 * outflow -> simulate -> one approval window covering every call (refused if
 * it cannot be shown in full) -> in the agent send queue: re-check policy,
 * account and caps -> send each (signer and signed fields re-checked by
 * NormalWallet.sendApproved, with a durable outflow charge before broadcast) -> wait for receipts -> audit and
 * the persisted request. Fails closed at every step.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
    Contract,
    Interface,
    formatEther,
    formatUnits,
    getAddress,
    keccak256,
    concat,
    type JsonRpcProvider,
} from "ethers";

import { serializedApproval, type ApprovalResult } from "../approval.ts";
import { tokensForChain } from "../catalogs.ts";
import { loadContacts } from "../contacts.ts";
import { auditBase, maybeMask, refreshPolicy, runtime, safeAudit } from "../state.ts";
import type { NormalWallet, PreparedPayment } from "../wallet.ts";
import { paymentIntentHash, withinApprovedFees } from "../wallet.ts";
import { AccountStore } from "./accounts.ts";
import { callEffects, decodeCalldata, VAULT_SHARES, type CallEffects, type DecodedCall } from "./decode.ts";
import { batchCalldata } from "./delegation.ts";
import { hasUnknownDelegationExposure } from "./delegation-store.ts";
import {
    agentPolicy,
    chargeId,
    checkAgentPolicy,
    checkTokenCaps,
    OutflowLedger,
    usdValue,
    type OutflowItem,
} from "./policy-agent.ts";
import { livePriceTable } from "./prices.ts";
import { RequestStore, type AgentRequest, type RequestKind } from "./requests.ts";
import { chunk, fitsWindow, MAX_WINDOW_LINE, MAX_WINDOW_LINES, windowLines } from "./display.ts";
import { describeChanges, mergeTracedOutflows, simulateCall, type TracedOutflow } from "./simulate.ts";
import { assessCall, type ThreatResult } from "./threat.ts";

export const requests = new RequestStore(
    process.env.WALLET_REQUESTS_FILE ?? join(runtime.config.walletDir, "requests.jsonl"),
);
export const delegationFile =
    process.env.WALLET_DELEGATIONS_FILE ?? join(runtime.config.walletDir, "delegations.jsonl");
export const outflow = new OutflowLedger(
    process.env.WALLET_OUTFLOW_FILE ?? join(runtime.config.walletDir, "outflow.jsonl"),
    (since, ids) => hasUnknownDelegationExposure(delegationFile, since, ids),
);
export const accounts = new AccountStore(runtime.config);

export { chunk, fitsWindow, MAX_WINDOW_LINE, MAX_WINDOW_LINES, revealInvisible, windowLines } from "./display.ts";

export function reply(value: unknown, isError = false) {
    return {
        content: [
            {
                type: "text" as const,
                text: JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2),
            },
        ],
        ...(isError ? { isError: true } : {}),
    };
}

export function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Wallet + verified policy, or a reason to refuse. */
export function ready():
    { wallet: NormalWallet; policy: NonNullable<ReturnType<typeof refreshPolicy>> } | { error: string } {
    const wallet = runtime.wallet;
    if (!wallet) return { error: runtime.startupError ?? "wallet unavailable" };
    if (!wallet.connected) return { error: wallet.error ?? "wallet is not connected to an RPC" };
    const policy = refreshPolicy();
    if (!policy)
        return { error: `no valid signed policy (${runtime.policyError ?? "missing"}); every action is refused` };
    return { wallet, policy };
}

/** Every saved contact's address. */
export function savedContactAddresses(): string[] {
    try {
        return loadContacts(runtime.config.contactbookFile)
            .filter((contact) => /^0x[0-9a-fA-F]{40}$/.test(contact.address))
            .map((contact) => contact.address);
    } catch {
        return [];
    }
}

export interface TokenRef {
    symbol: string;
    address: string;
    decimals: number;
    inPolicy: boolean;
}

/** Policy tokens first, then the catalog; native is "native". */
export function knownTokens(chainId: number): TokenRef[] {
    const policyTokens = (runtime.policy?.policy.tokens ?? []).filter((token) => token.chainId === chainId);
    const out: TokenRef[] = policyTokens.map((token) => ({
        symbol: token.symbol,
        address: getAddress(token.address),
        decimals: token.decimals,
        inPolicy: true,
    }));
    for (const token of tokensForChain(chainId)) {
        if (
            !out.some(
                (existing) =>
                    existing.address.toLowerCase() === token.address.toLowerCase() || existing.symbol === token.symbol,
            )
        ) {
            out.push({
                symbol: token.symbol,
                address: getAddress(token.address),
                decimals: token.decimals,
                inPolicy: false,
            });
        }
    }
    return out;
}

export function findToken(chainId: number, symbolOrAddress: string): TokenRef | undefined {
    const needle = symbolOrAddress.trim();
    return knownTokens(chainId).find(
        (token) =>
            token.symbol.toUpperCase() === needle.toUpperCase() || token.address.toLowerCase() === needle.toLowerCase(),
    );
}

export function symbolOf(chainId: number, address: string): string {
    return findToken(chainId, address)?.symbol ?? maybeMask(address) ?? address;
}

/** Refuse when the account changed between showing the approval and signing. */
export function signerChanged(wallet: NormalWallet, expected: string): string | undefined {
    return wallet.address.toLowerCase() === expected.toLowerCase()
        ? undefined
        : `the active account changed from ${expected} to ${wallet.address} after approval; nothing was signed`;
}

export interface HumanQuestion {
    title: string;
    lines: string[];
    amount?: string;
    symbol?: string;
    counterparty: string;
    counterpartyLabel: string;
    chainId: number;
    networkName: string;
    feeEth?: string;
    simulation?: string;
    payloadHash: string;
    reasons: string[];
    warnings: string[];
}

export async function askHuman(question: HumanQuestion): Promise<ApprovalResult> {
    // Blind-signing guard: if the full content does not fit, refuse instead of
    // showing a truncated window the user would approve without seeing it all.
    const lines = windowLines(question.lines);
    if (lines.length > MAX_WINDOW_LINES) {
        return {
            allowed: false,
            reason: "window_error",
            details: `approval content needs ${lines.length} lines but the window shows ${MAX_WINDOW_LINES}; refused rather than truncated`,
        };
    }
    return serializedApproval({
        approvalMode: runtime.config.approvalMode,
        kind: "agent_action",
        actionTitle: question.title.slice(0, 80),
        actionLines: lines,
        amount: question.amount ?? "0",
        tokenSymbol: (question.symbol ?? "ETH").slice(0, 16),
        requestedAt: Date.now(),
        recipient: question.counterparty.slice(0, 120),
        contactName: question.counterpartyLabel.slice(0, 120),
        chainId: question.chainId,
        networkName: question.networkName.slice(0, 80),
        feeEth: question.feeEth ?? "0",
        feeSymbol: "ETH",
        simulation: question.simulation?.slice(0, 300),
        payloadHash: question.payloadHash,
        policyReasons: question.reasons.slice(0, 20).map((reason) => reason.slice(0, 200)),
        warnings: question.warnings.slice(0, 20).map((warning) => warning.slice(0, 200)),
        timeoutMs: runtime.config.approvalTimeoutMs,
    }).catch((error: unknown) => ({ allowed: false, reason: "window_error" as const, details: errorText(error) }));
}

export interface CallSpec {
    to: string;
    data: string;
    value: bigint;
    /** Set when the call only works after the previous call is mined (e.g. swap after approve). */
    dependsOnPrevious?: boolean;
    /** Gas cap for dependent calls, which cannot be estimated up front. */
    gasLimit?: bigint;
    label?: string;
}

export interface ExecuteOptions {
    kind: RequestKind;
    title: string;
    intent?: string;
    summary: string;
    calls: CallSpec[];
    outflows: OutflowItem[];
    tokenRecipients?: string[];
    /** Extra counterparties that must be allowlisted (approve spender, vault, router). */
    counterparties?: string[];
    extraLines?: string[];
    result?: Record<string, unknown>;
    /** Tool-specific policy findings: refused in guard mode, warnings in beast mode. */
    policyFindings?: string[];
    /**
     * Price-dependent tool findings, re-computed at send time from the prices
     * read then (e.g. the unlisted-token USD cap). Same guard/beast handling.
     */
    sendTimeFindings?: (prices: Record<string, string>) => string[];
    /**
     * Tool-specific live-state refresh performed after approval and immediately
     * before the policy re-check (for example, refreshing a swap output).
     */
    sendTimeRefresh?: () => Promise<void>;
    /** Refused in every mode (e.g. a token the simulation could buy but not sell). */
    alwaysDeny?: string[];
    /** Extra warnings shown in the approval window. */
    warnings?: string[];
    /** Contracts the calling tool already vetted (e.g. the token being sold). */
    extraAllowed?: string[];
    /** Model-supplied calldata: show every byte in the window (refused if it cannot fit). */
    showCalldata?: boolean;
    /**
     * Model-supplied calldata: when the node can trace, union the declared outflows
     * with the simulated balance changes (per asset, the larger wins) and show
     * every disagreement on the card.
     */
    traceOutflows?: boolean;
}

export interface ExecuteResult {
    request: AgentRequest;
    ok: boolean;
}

const ERC20_IFACE = new Interface([
    "function transfer(address to, uint256 amount)",
    "function transferFrom(address from, address to, uint256 amount)",
]);

async function hasCode(provider: JsonRpcProvider, address: string): Promise<boolean> {
    const code = await provider.getCode(address).catch(() => "0x");
    return Boolean(code) && code !== "0x";
}

let agentSendQueue: Promise<unknown> = Promise.resolve();

/** Serialize the send-time re-check and broadcast of agent actions. */
function serializedAgentSend<T>(run: () => Promise<T>): Promise<T> {
    const result = agentSendQueue.then(run);
    agentSendQueue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

function governanceFindings(
    options: ExecuteOptions,
    decoded: DecodedCall[],
    chainId: number,
    agent: ReturnType<typeof agentPolicy>,
): string[] {
    const containsDelegate = (call: DecodedCall): boolean =>
        call.name === "Governance.delegate" || !!call.inner?.some(containsDelegate);
    for (const [i, call] of decoded.entries()) {
        if (call.inner?.some(containsDelegate)) return ["nested_governance_delegation_requires_separate_call"];
        if (call.name !== "Governance.delegate") continue;
        const pins = agent.governanceDelegates?.filter(
            (pin) => pin.chainId === chainId && pin.governor.toLowerCase() === options.calls[i]!.to.toLowerCase(),
        );
        if (pins?.length !== 1 || pins[0]!.delegate.toLowerCase() !== String(call.args?.delegatee).toLowerCase())
            return ["governance_delegate_not_selected_in_signed_policy"];
    }
    return [];
}

export async function executeCalls(options: ExecuteOptions): Promise<ExecuteResult> {
    const state = ready();
    if ("error" in state) {
        const request = requests.create({
            kind: options.kind,
            chainId: runtime.wallet?.chainId ?? 0,
            account: runtime.wallet?.address ?? "",
            intent: options.intent,
            summary: options.summary,
            reasons: ["wallet_unavailable"],
            warnings: [],
            state: "denied",
            error: state.error,
        });
        return { request, ok: false };
    }
    const { wallet, policy } = state;
    const provider = wallet.readProvider();
    const chainId = wallet.chainId;
    const agent = agentPolicy(policy.policy);
    const verified = savedContactAddresses();
    const allow = new Set(
        [
            ...agent.allowlists.addresses,
            ...verified,
            ...policy.policy.tokens.filter((t) => t.chainId === chainId).map((t) => t.address),
            ...(agent.venues ?? []).filter((v) => v.chainId === chainId).map((v) => v.address),
            ...(agent.delegation && agent.delegation.chainId === chainId ? [agent.delegation.delegationManager] : []),
            ...(options.extraAllowed ?? []),
        ].map((a) => a.toLowerCase()),
    );
    const deny = new Set((agent.denylist ?? []).map((a) => a.toLowerCase()));

    const decoded: DecodedCall[] = [];
    const threats: ThreatResult[] = [];
    const tokenRecipients = new Set(options.tokenRecipients ?? []);
    const tokens = new Set<string>();
    const targets = new Set<string>(options.counterparties ?? []);
    for (const call of options.calls) {
        const d = decodeCalldata(call.data);
        decoded.push(d);
        const targetHasCode = await hasCode(provider, call.to);
        const spenderHasCode = d.spender ? await hasCode(provider, d.spender) : undefined;
        threats.push(
            assessCall({
                to: call.to,
                data: call.data,
                value: call.value,
                decoded: d,
                targetHasCode,
                spenderHasCode,
                isAllowed: (a) => allow.has(a.toLowerCase()),
                isDenied: (a) => deny.has(a.toLowerCase()),
            }),
        );
        // Every nested call counts: batch targets, transferFrom/NFT recipients, swap and
        // vault receivers, and approval spenders all go through the allowlists.
        const effects = callEffects(call, wallet.address);
        for (const token of effects.tokens) tokens.add(token);
        for (const target of [...effects.targets, ...effects.spenders]) targets.add(target);
        for (const recipient of effects.recipients) tokenRecipients.add(recipient);
    }

    let outflows = options.outflows;
    const traceLines: string[] = [];
    const traceWarnings: string[] = [];
    if (options.traceOutflows) {
        const traced = await tracedOutflows(provider, wallet.address, options.calls);
        if (traced) {
            const merged = mergeTracedOutflows(outflows, traced, (key) => {
                if (key === "native") return { symbol: wallet.activeNetwork.nativeSymbol, decimals: 18 };
                const token = findToken(chainId, key);
                return { symbol: token?.symbol ?? key, decimals: token?.decimals ?? 18 };
            });
            outflows = merged.outflows;
            traceLines.push(...merged.lines);
            traceWarnings.push(...merged.warnings);
        }
    }

    // Live Chainlink prices (signed feeds) override the signed table for the outflow check.
    const live = await livePriceTable(provider, policy.policy, chainId).catch(() => ({
        prices: agent.prices,
        warnings: ["price_feeds_unavailable (using signed prices)"],
    }));
    const capInput = {
        chainId,
        nativeSymbol: wallet.activeNetwork.nativeSymbol,
        outflows,
        extraAllowed: options.extraAllowed,
    };
    const reservation = `reserve:${randomUUID()}`;
    // From here to the reservations below there is no await: the checks and the
    // reservations are atomic, so a concurrent action sees this one's outflow.
    const caps = checkTokenCaps(policy.policy, capInput, runtime.ledger, reservation);
    const checkInput = {
        chainId,
        targets: [...targets],
        tokenRecipients: [...tokenRecipients],
        tokens: [...tokens],
        outflows,
        savedContacts: verified,
        extraFindings: [...(options.policyFindings ?? []), ...caps.findings],
        extraAllowed: options.extraAllowed,
    };
    const check = checkAgentPolicy({ ...policy.policy, agent: { ...agent, prices: live.prices } }, checkInput, outflow);

    const malicious = threats.flatMap((threat) => (threat.level === "malicious" ? threat.reasons : []));
    const flagged = threats.flatMap((threat) => (threat.level === "flagged" ? threat.reasons : []));
    const denyReasons = [
        ...governanceFindings(options, decoded, chainId, agent),
        ...malicious.map((reason) => `malicious:${reason}`),
        ...(options.alwaysDeny ?? []),
        ...caps.deny,
        ...check.deny,
    ];

    // Native value against the signed per-transaction cap.
    for (const call of options.calls) {
        if (call.value > BigInt(policy.policy.perTxCapWei))
            denyReasons.push(`native_value_above_per_tx_cap:${formatEther(call.value)}`);
    }

    const base = {
        kind: options.kind,
        chainId,
        account: wallet.address,
        intent: options.intent,
        summary: options.summary,
        warnings: [
            ...new Set([
                ...flagged,
                ...check.warnings,
                ...live.warnings,
                ...traceWarnings,
                ...(options.warnings ?? []),
            ]),
        ],
    };
    if (denyReasons.length) {
        const request = requests.create({
            ...base,
            reasons: denyReasons,
            state: "denied",
            error: "refused by threat check or policy",
        });
        safeAudit({
            ...auditBase(request.pollingId),
            event: "agent_denied",
            proposal: { kind: options.kind, summary: options.summary },
            error: denyReasons.join(","),
        });
        return { request, ok: false };
    }

    outflow.reserve(reservation, check.outflowUsd ?? 0);
    for (const charge of caps.charges)
        runtime.ledger.reserve(chargeId(reservation, charge.token), charge.amount, charge.token, chainId);
    try {
        return await approveAndSend({
            options,
            wallet,
            policy,
            agent,
            live,
            checkInput,
            capInput,
            check,
            decoded,
            flagged,
            base,
            reservation,
            traceLines,
        });
    } finally {
        outflow.release(reservation);
        for (const charge of caps.charges) runtime.ledger.release(chargeId(reservation, charge.token));
    }
}

const VAULT_READ = new Interface([
    "function asset() view returns (address)",
    "function previewRedeem(uint256 shares) view returns (uint256)",
]);

/**
 * Turn calldata outflows into priced policy items. ERC-4626 amounts are read
 * on-chain (the vault's asset, and shares converted with previewRedeem); a
 * vault that does not answer stays an unpriced item, which guard mode refuses.
 */
export async function resolveOutflows(
    provider: JsonRpcProvider,
    chainId: number,
    nativeSymbol: string,
    effects: CallEffects,
): Promise<OutflowItem[]> {
    const items: OutflowItem[] = [];
    for (const out of effects.outflows) {
        if (out.asset === "native") {
            items.push({
                symbol: nativeSymbol,
                amount: out.amount,
                decimals: 18,
                asset: "native",
                recipient: out.recipient,
            });
            continue;
        }
        let asset = out.asset;
        let amount = out.amount;
        if (out.vault) {
            try {
                const vault = new Contract(out.vault, VAULT_READ, provider);
                asset = getAddress((await vault.asset()) as string);
                if (out.asset === VAULT_SHARES) amount = (await vault.previewRedeem(out.amount)) as bigint;
            } catch {
                items.push({
                    symbol: `vault:${out.vault}`,
                    amount: out.amount,
                    decimals: 18,
                    asset: out.vault,
                    recipient: out.recipient,
                });
                continue;
            }
        }
        const token = out.nft ? undefined : findToken(chainId, asset);
        items.push({
            symbol: out.nft ? `NFT:${asset}` : (token?.symbol ?? asset),
            amount,
            decimals: out.nft ? 0 : (token?.decimals ?? 18),
            asset,
            recipient: out.recipient,
        });
    }
    return items;
}

/** Assets leaving `self` in a traced simulation of each call, or undefined when the node cannot trace. */
async function tracedOutflows(
    provider: JsonRpcProvider,
    self: string,
    calls: CallSpec[],
): Promise<Map<string, TracedOutflow> | undefined> {
    const out = new Map<string, TracedOutflow>();
    for (const call of calls) {
        if (call.dependsOnPrevious) return undefined;
        const sim = await simulateCall(provider, { from: self, to: call.to, data: call.data, value: call.value });
        // A failed simulation is reported (and refused) by approveAndSend.
        if (!sim.ok || !sim.traced) return undefined;
        for (const change of sim.changes) {
            if (change.kind === "approval" || change.from.toLowerCase() !== self.toLowerCase()) continue;
            if (change.to.toLowerCase() === self.toLowerCase()) continue;
            const key = change.asset === "native" ? "native" : change.asset.toLowerCase();
            const entry = out.get(key) ?? { amount: 0n, nft: change.kind === "erc721", recipient: change.to };
            entry.amount += change.kind === "erc721" ? 1n : BigInt(change.amount);
            out.set(key, entry);
        }
    }
    return out;
}

interface PipelineState {
    options: ExecuteOptions;
    wallet: NormalWallet;
    policy: NonNullable<ReturnType<typeof refreshPolicy>>;
    agent: ReturnType<typeof agentPolicy>;
    live: { prices: Record<string, string>; warnings: string[] };
    checkInput: Parameters<typeof checkAgentPolicy>[1];
    capInput: Parameters<typeof checkTokenCaps>[1];
    check: ReturnType<typeof checkAgentPolicy>;
    decoded: DecodedCall[];
    flagged: string[];
    base: Omit<Parameters<typeof requests.create>[0], "reasons" | "state">;
    reservation: string;
    traceLines: string[];
}

async function approveAndSend(state: PipelineState): Promise<ExecuteResult> {
    const { options, wallet, policy, agent, check, decoded, flagged, base } = state;
    const outflows = state.checkInput.outflows.filter((item) => item.amount > 0n);
    const provider = wallet.readProvider();
    const chainId = wallet.chainId;
    const account = wallet.address;

    // With an EIP-7702 smart account (the signed EIP7702StatelessDeleGator),
    // several calls go out as ONE atomic self-call in batch mode, so an
    // approval can never be left dangling without its swap/deposit.
    let sendCalls: CallSpec[] = options.calls;
    let batched = false;
    const smart = agent.delegation;
    if (options.calls.length > 1 && smart && smart.chainId === chainId) {
        const implementation = await wallet.delegatedImplementation().catch(() => undefined);
        if (implementation && implementation === getAddress(smart.statelessDeleGator)) {
            sendCalls = [
                {
                    to: wallet.address,
                    value: 0n, // inner calls spend the account's own balance
                    data: batchCalldata(
                        options.calls.map((call) => ({ to: call.to, value: call.value, data: call.data })),
                    ),
                    label: `atomic batch of ${options.calls.length} calls`,
                },
            ];
            batched = true;
        }
    }

    // Simulate independent calls and prepare all of them.
    const prepared: PreparedPayment[] = [];
    const simLines: string[] = [];
    let simulationNote = batched ? "whole batch simulated atomically" : "simulated locally";
    for (const [index, call] of sendCalls.entries()) {
        if (call.dependsOnPrevious) {
            simulationNote = "first call simulated; later calls run after it is mined (gas capped)";
            prepared.push(
                await wallet.prepareCall({
                    to: call.to,
                    data: call.data,
                    value: call.value,
                    gasLimit: call.gasLimit ?? 300_000n,
                }),
            );
            continue;
        }
        const sim = await simulateCall(provider, {
            from: wallet.address,
            to: call.to,
            data: call.data,
            value: call.value,
        });
        if (!sim.ok) {
            const request = requests.create({
                ...base,
                reasons: [`simulation_failed:${sim.reason}`],
                state: "failed",
                error: sim.reason,
            });
            safeAudit({ ...auditBase(request.pollingId), event: "failure", error: `simulation: ${sim.reason}` });
            return { request, ok: false };
        }
        if (sim.traced)
            simLines.push(
                ...describeChanges(sim.changes, wallet.address, (asset) => symbolOf(chainId, asset)).map(
                    (line) => `call ${index + 1} ${line}`,
                ),
            );
        prepared.push(
            await wallet.prepareCall({
                to: call.to,
                data: call.data,
                value: call.value,
                gasLimit: sim.gasEstimate ? (sim.gasEstimate * 12n) / 10n : undefined,
            }),
        );
    }
    const totalFee = prepared.reduce((sum, p) => sum + p.feeWei, 0n);
    if (totalFee > BigInt(policy.policy.feeCapWei) * BigInt(prepared.length)) {
        const request = requests.create({
            ...base,
            reasons: [`fee_above_cap:${formatEther(totalFee)}`],
            state: "denied",
        });
        return { request, ok: false };
    }

    const payloadHash = keccak256(concat(prepared.map((p) => p.payloadHash)));
    const lines = [
        ...(options.intent ? [`Intent (from the agent): ${options.intent}`] : []),
        options.summary,
        ...options.calls.map(
            (call, index) =>
                `call ${index + 1}: ${call.label ? `${call.label} — ` : ""}${decoded[index].summary} [to ${call.to}${call.value > 0n ? `, value ${formatEther(call.value)} ETH` : ""}]`,
        ),
        ...simLines,
        ...state.traceLines,
        ...(outflows.length > 1
            ? [`Leaves your account: ${outflows.map((item) => `${formatAmountSafe(item)} ${item.symbol}`).join("; ")}`]
            : []),
        check.outflowUsd !== undefined
            ? `Outflow: $${check.outflowUsd.toFixed(2)} (24h window $${check.windowUsd.toFixed(2)} of $${check.limitUsd.toFixed(2)}, ${check.mode} mode)`
            : `Outflow: unpriced (${check.mode} mode)`,
        ...(options.extraLines ?? []),
        ...(batched ? ["Sent as ONE atomic transaction from your smart account (all calls succeed or none do)."] : []),
        ...(options.showCalldata
            ? options.calls.flatMap((call, index) => [
                  `call ${index + 1} calldata, all ${(call.data.length - 2) / 2} bytes:`,
                  ...chunk(call.data, MAX_WINDOW_LINE),
              ])
            : []),
        `Signer: ${account}`,
    ];
    if (!fitsWindow(lines)) {
        const request = requests.create({
            ...base,
            reasons: [`approval_content_too_large:${windowLines(lines).length}>${MAX_WINDOW_LINES}_lines`],
            state: "denied",
            error: "the approval window cannot show this action in full; it was refused instead of being shown truncated",
        });
        return { request, ok: false };
    }
    const request = requests.create({
        ...base,
        reasons: flagged.length ? ["flagged_by_threat_check"] : [],
        result: options.result,
    });
    safeAudit({
        ...auditBase(request.pollingId),
        event: "agent_request",
        proposal: { kind: options.kind, summary: options.summary, calls: options.calls.length },
    });

    const approval = await askHuman({
        title: options.title,
        lines,
        amount: outflows[0] ? formatAmountSafe(outflows[0]) : "0",
        symbol: outflows[0]?.symbol,
        counterparty: options.calls[options.calls.length - 1]!.to,
        counterpartyLabel: decoded[decoded.length - 1]!.name ?? "contract call",
        chainId,
        networkName: wallet.activeNetwork.name,
        feeEth: formatEther(totalFee),
        simulation: simulationNote,
        payloadHash,
        reasons: request.reasons,
        warnings: request.warnings,
    });
    safeAudit({ ...auditBase(request.pollingId), event: "agent_approval", approval: approval.reason });
    if (!approval.allowed) {
        return {
            request: requests.update(request.pollingId, {
                state: "declined",
                error: approval.details ?? approval.reason,
            }),
            ok: false,
        };
    }

    return serializedAgentSend(() =>
        sendApprovedCalls({ ...state, request, prepared, sendCalls, batched, account, chainId }),
    );
}

/**
 * Runs inside the agent send queue. Everything the approval relied on is
 * re-checked first, because the policy, account, network or rolling outflow
 * may have changed while the window was open.
 */
async function sendApprovedCalls(
    state: PipelineState & {
        request: AgentRequest;
        prepared: PreparedPayment[];
        sendCalls: CallSpec[];
        batched: boolean;
        account: string;
        chainId: number;
    },
): Promise<ExecuteResult> {
    const { options, wallet, checkInput, request, prepared, sendCalls, batched, account, chainId, reservation } = state;
    const fail = (error: string) => ({
        request: requests.update(request.pollingId, { state: "failed", error }),
        ok: false,
    });

    const latest = refreshPolicy();
    if (!latest) return fail("policy became invalid before sending");
    if (runtime.wallet !== wallet || wallet.chainId !== chainId)
        return fail("the wallet or network changed after approval; nothing was sent");
    const moved = signerChanged(wallet, account);
    if (moved) return fail(moved);
    try {
        await options.sendTimeRefresh?.();
    } catch (error) {
        return fail(`send-time re-check failed: ${errorText(error)}`);
    }
    const latestAgent = agentPolicy(latest.policy);
    // Read the feeds again: the approval window may have been open for minutes,
    // and the outflow and USD caps must hold at the prices of the moment we send.
    const fresh = await livePriceTable(wallet.readProvider(), latest.policy, chainId).catch(() => ({
        prices: latestAgent.prices,
        warnings: ["price_feeds_unavailable (using signed prices)"],
    }));
    const sendInput = {
        ...checkInput,
        extraFindings: [
            ...new Set([...(checkInput.extraFindings ?? []), ...(options.sendTimeFindings?.(fresh.prices) ?? [])]),
        ],
    };
    const assess = () =>
        checkAgentPolicy(
            { ...latest.policy, agent: { ...latestAgent, prices: fresh.prices } },
            sendInput,
            outflow,
            Date.now(),
            reservation,
        );
    const recheck = assess();
    const capsNow = () => checkTokenCaps(latest.policy, state.capInput, runtime.ledger, reservation);
    const capRecheck = capsNow();
    const sendDeny = [
        ...governanceFindings(options, state.decoded, chainId, latestAgent),
        ...capRecheck.deny,
        ...(latestAgent.mode === "guard" ? capRecheck.findings : []),
        ...recheck.deny,
    ];
    for (const call of options.calls) {
        if (call.value > BigInt(latest.policy.perTxCapWei))
            sendDeny.push(`native_value_above_per_tx_cap:${formatEther(call.value)}`);
    }
    const feeCap = BigInt(latest.policy.feeCapWei);
    if (prepared.reduce((sum, p) => sum + p.feeWei, 0n) > feeCap * BigInt(prepared.length))
        sendDeny.push("fee_above_cap");
    if (sendDeny.length) {
        safeAudit({
            ...auditBase(request.pollingId),
            event: "agent_denied",
            error: `send_time_recheck:${sendDeny.join(",")}`,
        });
        return {
            request: requests.update(request.pollingId, {
                state: "denied",
                reasons: sendDeny,
                error: "refused by the policy re-check at send time",
            }),
            ok: false,
        };
    }
    outflow.reserve(reservation, recheck.outflowUsd ?? 0);

    const hashes: string[] = [];
    for (const [index, call] of sendCalls.entries()) {
        try {
            let tx = prepared[index]!;
            if (call.dependsOnPrevious) {
                // Same signer/target/value/calldata/chain as approved; gas is
                // re-estimated now that the previous call is mined. The fresh
                // transaction is used only when EVERY fee field is within what the
                // user approved; otherwise the approved transaction goes out as-is, so
                // a gas spike can never raise the authorised fee.
                const fresh = await wallet.prepareCall({ to: call.to, data: call.data, value: call.value });
                const sameIntent =
                    fresh.from === tx.from &&
                    paymentIntentHash(fresh.transactionTo, fresh.transactionValue, fresh.data, fresh.chainId) ===
                        paymentIntentHash(tx.transactionTo, tx.transactionValue, tx.data, tx.chainId);
                if (!sameIntent) throw new Error("dependent call changed after approval");
                if (withinApprovedFees(fresh, tx, feeCap)) tx = fresh;
            }
            const hash = await wallet.sendApproved(
                tx,
                index === 0
                    ? (signedHash: string) =>
                          runtime.ledger.locked(() =>
                              outflow.locked(() => {
                                  if (refreshPolicy()?.hash !== latest.hash || runtime.wallet !== wallet)
                                      throw new Error("Policy or wallet changed before broadcast; nothing was sent.");
                                  const final = assess();
                                  const finalCaps = capsNow();
                                  const refused = [
                                      ...final.deny,
                                      ...finalCaps.deny,
                                      ...(latestAgent.mode === "guard" ? finalCaps.findings : []),
                                  ];
                                  if (refused.length)
                                      throw new Error(`Send-time policy refused: ${refused.join(", ")}`);
                                  // Durable per-token charges in the shared spend ledger, before broadcast.
                                  const now = Date.now();
                                  for (const charge of finalCaps.charges)
                                      runtime.ledger.recordLocked({
                                          ts: now,
                                          id: chargeId(request.pollingId, charge.token),
                                          kind: charge.kind,
                                          chainId,
                                          token: charge.token,
                                          to: charge.recipient || sendCalls[0]!.to,
                                          value: charge.amount.toString(),
                                          fee: "0",
                                          txHash: signedHash,
                                      });
                                  for (const charge of finalCaps.charges)
                                      runtime.ledger.release(chargeId(reservation, charge.token));
                                  if (sendInput.outflows.some((item) => item.amount > 0n))
                                      outflow.recordLocked({
                                          id: request.pollingId,
                                          ts: now,
                                          usd: final.outflowUsd ?? null,
                                          unpriced: final.outflowUsd === undefined ? true : undefined,
                                      });
                                  outflow.release(reservation);
                              }),
                          )
                    : undefined,
            );
            hashes.push(hash);
            requests.update(request.pollingId, { state: "submitted", txHashes: [...hashes] });
            safeAudit({
                ...auditBase(request.pollingId),
                event: "agent_broadcast",
                txHash: hash,
                signedCheck: "match",
            });
            const receipt = await wallet.waitForReceipt(hash, runtime.config.approvalTimeoutMs);
            if (receipt.status === "reverted")
                throw new Error(`call ${index + 1} reverted in block ${receipt.blockNumber}`);
            if (receipt.status === "timeout" && index < sendCalls.length - 1)
                throw new Error(`call ${index + 1} not mined in time; later calls were not sent`);
        } catch (error) {
            safeAudit({ ...auditBase(request.pollingId), event: "failure", error: errorText(error) });
            return {
                request: requests.update(request.pollingId, {
                    state: "failed",
                    txHashes: hashes,
                    error: errorText(error),
                }),
                ok: false,
            };
        }
    }
    return {
        request: requests.update(request.pollingId, {
            state: "confirmed",
            txHashes: hashes,
            ...(batched ? { result: { ...(options.result ?? {}), batched: true } } : {}),
        }),
        ok: true,
    };
}

function formatAmountSafe(item: OutflowItem): string {
    const text = formatUnits(item.amount, item.decimals).replace(/\.0$/, "");
    return /^\d+(?:\.\d{1,18})?$/.test(text) ? text : "0";
}

/** USD value for display (undefined when the token is unpriced). */
export function priceOf(symbol: string): number | undefined {
    const prices = agentPolicy(runtime.policy?.policy).prices;
    return usdValue({ symbol, amount: 10n ** 18n, decimals: 18 }, prices);
}

export function erc20TransferRecipient(data: string): string | undefined {
    try {
        const parsed = ERC20_IFACE.parseTransaction({ data });
        return parsed ? getAddress(parsed.args[parsed.name === "transfer" ? 0 : 1]) : undefined;
    } catch {
        return undefined;
    }
}
