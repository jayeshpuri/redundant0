/**
 * x402 pay-per-request (MetaMask agent skill `x402_pay.py inspect|pay`).
 *
 * Flow: GET the resource -> HTTP 402 with `accepts` -> pick an `exact`
 * EVM requirement on the active chain whose asset is a token in the signed
 * policy -> policy + threat + outflow checks -> ONE approval window -> sign an
 * EIP-3009 TransferWithAuthorization (EIP-712) -> retry ONCE with the
 * `X-PAYMENT` header -> a facilitator settles on-chain. A payment is never
 * retried automatically.
 */
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
    Contract,
    Signature,
    TypedDataEncoder,
    formatUnits,
    getAddress,
    hexlify,
    id,
    isAddress,
    randomBytes,
} from "ethers";
import { z } from "zod";

import { auditBase, refreshPolicy, runtime, safeAudit } from "../state.ts";
import {
    askHuman,
    errorText,
    findToken,
    outflow,
    ready,
    reply,
    requests,
    revealInvisible,
    savedContactAddresses,
    signerChanged,
} from "./context.ts";
import { gateOutbound } from "./egress-gate.ts";
import { checkAgentPolicy } from "./policy-agent.ts";

/** x402 network names (v1) and CAIP-2 ids. */
const NETWORKS: Record<string, number> = {
    ethereum: 1,
    sepolia: 11155111,
    base: 8453,
    "base-sepolia": 84532,
    polygon: 137,
    "polygon-amoy": 80002,
    arbitrum: 42161,
    optimism: 10,
    avalanche: 43114,
    "avalanche-fuji": 43113,
};

export function chainIdForNetwork(network: string): number | undefined {
    const caip = /^eip155:(\d+)$/.exec(network);
    return caip ? Number(caip[1]) : NETWORKS[network];
}

export interface PaymentRequirement {
    scheme: string;
    network: string;
    maxAmountRequired: string;
    resource?: string;
    description?: string;
    mimeType?: string;
    payTo: string;
    maxTimeoutSeconds?: number;
    asset: string;
    extra?: { name?: string; version?: string };
}

const MAX_BODY = 16_384;

/** https anywhere; plain http only to this machine. */
export function urlAllowed(raw: string): URL | undefined {
    try {
        const url = new URL(raw);
        if (url.username || url.password) return undefined;
        if (url.protocol === "https:") return url;
        if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return url;
        return undefined;
    } catch {
        return undefined;
    }
}

export async function readBody(response: Response): Promise<{ text: string; truncated: boolean }> {
    const reader = response.body?.getReader();
    if (!reader) return { text: "", truncated: false };
    const decoder = new TextDecoder();
    let remaining = MAX_BODY;
    let text = "";
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) return { text: text + decoder.decode(), truncated: false };
            text += decoder.decode(value.subarray(0, remaining), { stream: true });
            if (value.length > remaining) {
                void reader.cancel().catch(() => undefined);
                return { text: text + decoder.decode(), truncated: true };
            }
            remaining -= value.length;
        }
    } finally {
        reader.releaseLock();
    }
}

export function aboveMaxAmount(amount: bigint, decimals: number, max: string): boolean {
    const [whole, fractional = ""] = max.split(".");
    const ceiling = BigInt(whole + fractional.slice(0, decimals).padEnd(decimals, "0"));
    return amount > ceiling;
}

function parseRequirements(body: string): { x402Version?: number; accepts: PaymentRequirement[]; error?: string } {
    try {
        const parsed = JSON.parse(body) as { x402Version?: number; accepts?: unknown; error?: string };
        const accepts = Array.isArray(parsed.accepts) ? (parsed.accepts as PaymentRequirement[]) : [];
        return { x402Version: parsed.x402Version, accepts, error: parsed.error };
    } catch {
        return { accepts: [] };
    }
}

const DOMAIN_READS = [
    "function name() view returns (string)",
    "function version() view returns (string)",
    "function DOMAIN_SEPARATOR() view returns (bytes32)",
    "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
];

export interface ResolvedDomain {
    domain: { name: string; version: string; chainId: number; verifyingContract: string };
    /** How the domain was confirmed: against the token contract, or pinned in the signed policy. */
    verifiedBy: "eip712Domain" | "DOMAIN_SEPARATOR" | "policy" | undefined;
    deny: string[];
    warnings: string[];
}

/**
 * The EIP-712 domain for the token's TransferWithAuthorization. chainId and
 * verifyingContract are always ours (active chain, policy token). Name and
 * version come from the token contract when it exposes them, else from the
 * signed policy (`tokens[].eip712`); the seller's `extra` must agree with
 * them. A domain confirmed by none of these is refused (`x402_domain_unverified`):
 * the seller's metadata alone is never signed.
 */
export async function resolveTokenDomain(
    read: {
        name?: () => Promise<string>;
        version?: () => Promise<string>;
        separator?: () => Promise<string>;
        eip712Domain?: () => Promise<{ name: string; version: string; chainId: bigint; verifyingContract: string }>;
    },
    token: { address: string; symbol: string },
    chainId: number,
    extra: PaymentRequirement["extra"],
    pinned?: { name: string; version: string },
): Promise<ResolvedDomain> {
    const deny: string[] = [];
    const warnings: string[] = [];
    const settle = async <T>(run?: () => Promise<T>) =>
        run
            ? run().then(
                  (value) => value,
                  () => undefined,
              )
            : undefined;
    const [onName, onVersion, separator, eip5267] = await Promise.all([
        settle(read.name),
        settle(read.version),
        settle(read.separator),
        settle(read.eip712Domain),
    ]);
    const chainName = eip5267?.name ?? onName ?? pinned?.name;
    const chainVersion = eip5267?.version ?? onVersion ?? pinned?.version;
    if (pinned && (chainName !== pinned.name || chainVersion !== pinned.version))
        deny.push("x402_domain_policy_mismatch");
    if (extra?.name !== undefined && chainName !== undefined && extra.name !== chainName)
        deny.push(`x402_domain_name_mismatch:${chainName}`);
    if (extra?.version !== undefined && chainVersion !== undefined && extra.version !== chainVersion)
        deny.push(`x402_domain_version_mismatch:${chainVersion}`);
    const domain = {
        name: chainName ?? extra?.name ?? token.symbol,
        version: chainVersion ?? extra?.version ?? "2",
        chainId,
        verifyingContract: getAddress(token.address),
    };
    let verifiedBy: ResolvedDomain["verifiedBy"];
    if (eip5267) {
        if (
            BigInt(eip5267.chainId) !== BigInt(chainId) ||
            getAddress(eip5267.verifyingContract) !== domain.verifyingContract
        )
            deny.push("x402_domain_contract_mismatch");
        else verifiedBy = "eip712Domain";
    }
    if (separator !== undefined) {
        if (separator.toLowerCase() !== TypedDataEncoder.hashDomain(domain).toLowerCase())
            deny.push("x402_domain_separator_mismatch");
        else verifiedBy = "DOMAIN_SEPARATOR";
    }
    if (!verifiedBy && pinned) verifiedBy = "policy";
    if (!verifiedBy) deny.push("x402_domain_unverified");
    return { domain, verifiedBy, deny, warnings };
}

/**
 * Stable reference for an x402 seller's payout address. The model, the request
 * store, the audit log and the ledger get this instead of the 0x address; only
 * the human approval card shows the address itself.
 */
export function sellerRef(address: string): string {
    return `seller:${id(address.toLowerCase()).slice(2, 10)}`;
}

/** Replace every occurrence of `address` (any case, with or without 0x) in a JSON-like value with its seller reference. */
export function hideSeller<T>(value: T, address: string): T {
    const pattern = new RegExp(`(?:0x)?${address.toLowerCase().replace(/^0x/, "")}`, "gi");
    const ref = sellerRef(address);
    const walk = (item: unknown): unknown => {
        if (typeof item === "string") return item.replace(pattern, ref);
        if (Array.isArray(item)) return item.map(walk);
        if (item && typeof item === "object")
            return Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, walk(inner)]));
        return item;
    };
    return walk(value) as T;
}

function describe(requirement: PaymentRequirement, activeChainId: number) {
    const chainId = chainIdForNetwork(requirement.network);
    const token = chainId ? findToken(chainId, requirement.asset) : undefined;
    const supported =
        requirement.scheme === "exact" &&
        chainId === activeChainId &&
        Boolean(token?.inPolicy) &&
        isAddress(requirement.payTo) &&
        /^\d+$/.test(requirement.maxAmountRequired);
    return {
        scheme: requirement.scheme,
        network: requirement.network,
        chainId,
        asset: token?.symbol ?? requirement.asset,
        amount:
            token && /^\d+$/.test(requirement.maxAmountRequired)
                ? formatUnits(BigInt(requirement.maxAmountRequired), token.decimals)
                : requirement.maxAmountRequired,
        payee: isAddress(requirement.payTo) ? sellerRef(requirement.payTo) : undefined,
        description: requirement.description?.slice(0, 200),
        supported,
        whyNot: supported
            ? undefined
            : requirement.scheme !== "exact"
              ? "only the exact scheme is supported"
              : chainId !== activeChainId
                ? `network ${requirement.network} is not the active chain ${activeChainId}`
                : !token?.inPolicy
                  ? "asset is not a token in the signed policy"
                  : "malformed requirement",
    };
}

export function registerX402Tools(server: McpServer): void {
    server.registerTool(
        "wallet_x402_inspect",
        {
            description:
                "Check whether a URL needs an x402 payment and what it costs (MetaMask x402 `inspect`). Fetches the URL once without paying. https only (http allowed for localhost). Read-only.",
            inputSchema: { url: z.string().url().max(2048), method: z.enum(["GET", "POST"]).default("GET") },
        },
        async ({ url, method }) => {
            const wallet = runtime.wallet;
            const target = urlAllowed(url);
            if (!target) return reply({ error: "URL must be https (or http on localhost) without credentials" }, true);
            const gate = await gateOutbound(target, method);
            if (!gate.allowed) return reply({ error: gate.error, message: gate.details }, true);
            try {
                const response = await fetch(target, {
                    method,
                    redirect: "error",
                    signal: AbortSignal.timeout(15_000),
                });
                const { text: body, truncated } = await readBody(response);
                if (response.status !== 402)
                    return reply({
                        paymentRequired: false,
                        status: response.status,
                        body: body.slice(0, 2000),
                        truncated: truncated || body.length > 2000,
                    });
                if (truncated) return reply({ error: "x402 payment quote exceeds the response size limit" }, true);
                const parsed = parseRequirements(body);
                return reply({
                    paymentRequired: true,
                    x402Version: parsed.x402Version,
                    error: parsed.error,
                    accepts: parsed.accepts.map((r) => describe(r, wallet?.chainId ?? 0)),
                });
            } catch (error) {
                return reply({ error: `fetch failed: ${errorText(error)}` }, true);
            }
        },
    );

    server.registerTool(
        "wallet_x402_pay",
        {
            description:
                "Pay for an x402-protected URL and return the response (MetaMask x402 `pay`). Signs an EIP-3009 transfer authorization for the exact price after an approval window, then retries the request once. Counts toward the outflow limit. NEVER call this twice for the same purchase: a failed payment is reported, not retried.",
            inputSchema: {
                url: z.string().url().max(2048),
                method: z.enum(["GET", "POST"]).default("GET"),
                body: z
                    .string()
                    .max(16_384)
                    .optional()
                    .describe("Request body for POST (sent as-is, JSON content type)."),
                maxAmount: z
                    .string()
                    .max(256)
                    .regex(/^\d+(?:\.\d+)?$/)
                    .optional()
                    .describe("Refuse if the price is above this (in token units)."),
                intent: z.string().max(200).optional(),
            },
        },
        async ({ url, method, body, maxAmount, intent }) => {
            const state = ready();
            if ("error" in state) return reply({ state: "denied", error: state.error }, true);
            const { wallet, policy } = state;
            const target = urlAllowed(url);
            if (!target)
                return reply(
                    { state: "denied", error: "URL must be https (or http on localhost) without credentials" },
                    true,
                );
            const init: RequestInit = {
                method,
                redirect: "error",
                headers: body ? { "content-type": "application/json" } : undefined,
                body: method === "POST" ? body : undefined,
            };

            // The first request already carries the model's URL and body off the
            // machine, before any price is known, so it passes the egress gate.
            const gate = await gateOutbound(target, method, method === "POST" ? body : undefined);
            if (!gate.allowed) return reply({ state: "denied", error: gate.error, message: gate.details }, true);
            let first: Response;
            let initialBody: Awaited<ReturnType<typeof readBody>>;
            try {
                first = await fetch(target, { ...init, signal: AbortSignal.timeout(15_000) });
                initialBody = await readBody(first);
            } catch (error) {
                return reply({ state: "failed", error: `fetch failed: ${errorText(error)}` }, true);
            }
            if (first.status !== 402)
                return reply({
                    paymentRequired: false,
                    status: first.status,
                    body: initialBody.text,
                    truncated: initialBody.truncated,
                });
            if (initialBody.truncated)
                return reply({ state: "denied", error: "x402 payment quote exceeds the response size limit" }, true);
            const { accepts } = parseRequirements(initialBody.text);
            const requirement = accepts.find((r) => describe(r, wallet.chainId).supported);
            if (!requirement) {
                return reply(
                    {
                        state: "denied",
                        error: "no payment option this wallet can use",
                        accepts: accepts.map((r) => describe(r, wallet.chainId)),
                    },
                    true,
                );
            }
            const token = findToken(wallet.chainId, requirement.asset)!;
            const amount = BigInt(requirement.maxAmountRequired);
            const payTo = getAddress(requirement.payTo);
            // The seller's 0x address reaches only the human approval card (it is
            // what the user signs). What the model sees, what the request store
            // keeps and what the audit log and ledger record carry a stable
            // reference instead (`seller:<hash>`), including policy findings
            // such as token_recipient_not_allowlisted:<address>.
            const seller = sellerRef(payTo);
            const out = (value: unknown, isError?: boolean) => reply(hideSeller(value, payTo), isError);
            const audit = (entry: Parameters<typeof safeAudit>[0]) => safeAudit(hideSeller(entry, payTo));
            const human = formatUnits(amount, token.decimals);
            const policyToken = policy.policy.tokens.find(
                (t) => t.chainId === wallet.chainId && t.address.toLowerCase() === token.address.toLowerCase(),
            );

            const reasons: string[] = [];
            if (maxAmount && aboveMaxAmount(amount, token.decimals, maxAmount))
                reasons.push(`price_above_max:${human}>${maxAmount}`);
            if (!policyToken) reasons.push("token_not_in_policy");
            const tokenCaps = (current: typeof policyToken, ownReservation?: string) => {
                const deny: string[] = [];
                if (!current) return ["token_not_in_policy"];
                if (amount > BigInt(current.maxPerTx)) deny.push(`token_per_tx_cap:${human}`);
                // Same per-token 24h cap as prepare_payment, shared through the ledger.
                const reserved = runtime.ledger.reservedFor(token.symbol, wallet.chainId, ownReservation);
                if (
                    runtime.ledger.spentToday(Date.now(), token.symbol, wallet.chainId) + reserved + amount >
                    BigInt(current.maxDaily)
                )
                    deny.push(`token_daily_cap:${token.symbol}`);
                return deny;
            };
            try {
                if (policyToken) reasons.push(...tokenCaps(policyToken));
            } catch (error) {
                reasons.push(`ledger_unreadable:${errorText(error).slice(0, 80)}`);
            }
            const contract = new Contract(token.address, DOMAIN_READS, wallet.readProvider());
            const resolved = await resolveTokenDomain(
                {
                    name: () => contract.name() as Promise<string>,
                    version: () => contract.version() as Promise<string>,
                    separator: () => contract.DOMAIN_SEPARATOR() as Promise<string>,
                    eip712Domain: async () => {
                        const r = await contract.eip712Domain();
                        return {
                            name: String(r.name),
                            version: String(r.version),
                            chainId: BigInt(r.chainId),
                            verifyingContract: String(r.verifyingContract),
                        };
                    },
                },
                token,
                wallet.chainId,
                requirement.extra,
                policyToken?.eip712,
            );
            reasons.push(...resolved.deny);
            // No await between the outflow check and its reservation.
            const checkInput = {
                chainId: wallet.chainId,
                targets: [],
                tokenRecipients: [payTo],
                tokens: [token.address],
                outflows: [{ symbol: token.symbol, amount, decimals: token.decimals }],
                savedContacts: savedContactAddresses(),
            };
            const check = checkAgentPolicy(policy.policy, checkInput, outflow);
            reasons.push(...check.deny);
            const summary = `Pay ${human} ${token.symbol} for ${target.origin}${target.pathname}`;
            const base = {
                kind: "x402" as const,
                chainId: wallet.chainId,
                account: wallet.address,
                intent,
                summary,
                warnings: hideSeller([...check.warnings, ...resolved.warnings], payTo),
            };
            if (reasons.length) {
                const request = requests.create(hideSeller({ ...base, reasons, state: "denied" }, payTo));
                audit({ ...auditBase(request.pollingId), event: "agent_denied", error: reasons.join(",") });
                return out(request, true);
            }
            const reservation = `x402:${randomUUID()}`;
            outflow.reserve(reservation, check.outflowUsd ?? 0);
            runtime.ledger.reserve(reservation, amount, token.symbol, wallet.chainId);
            try {
                const now = Math.floor(Date.now() / 1000);
                const authorization = {
                    from: wallet.address,
                    to: payTo,
                    value: amount.toString(),
                    validAfter: String(now - 600),
                    validBefore: String(now + Math.min(Math.max(requirement.maxTimeoutSeconds ?? 60, 10), 600)),
                    nonce: hexlify(randomBytes(32)),
                };
                const domain = resolved.domain;
                const types = {
                    TransferWithAuthorization: [
                        { name: "from", type: "address" },
                        { name: "to", type: "address" },
                        { name: "value", type: "uint256" },
                        { name: "validAfter", type: "uint256" },
                        { name: "validBefore", type: "uint256" },
                        { name: "nonce", type: "bytes32" },
                    ],
                };

                const request = requests.create({
                    ...base,
                    reasons: [],
                    result: { url: `${target.origin}${target.pathname}`, nonce: authorization.nonce },
                });
                const approval = await askHuman({
                    title: `Pay ${human} ${token.symbol} (x402)`,
                    lines: [
                        ...(intent ? [`Intent (from the agent): ${intent}`] : []),
                        `Resource: ${target.origin}${target.pathname}`,
                        ...(requirement.description ? [`Seller says: ${requirement.description.slice(0, 200)}`] : []),
                        `Pay to: ${payTo}`,
                        `Amount: exactly ${human} ${token.symbol}; the authorization expires at ${new Date(Number(authorization.validBefore) * 1000).toISOString()}`,
                        check.outflowUsd !== undefined
                            ? `Outflow: $${check.outflowUsd.toFixed(2)} (24h $${check.windowUsd.toFixed(2)} of $${check.limitUsd.toFixed(2)})`
                            : "Outflow: unpriced",
                        "You sign EIP-712 TransferWithAuthorization (EIP-3009), every field:",
                        `  domain: name "${revealInvisible(domain.name)}", version "${revealInvisible(domain.version)}", chainId ${domain.chainId}, verifyingContract ${domain.verifyingContract}`,
                        `  domain check: ${resolved.verifiedBy === "policy" ? "pinned in your signed policy (the token does not expose its domain)" : `matches the token's on-chain ${resolved.verifiedBy}`}`,
                        `  from ${authorization.from} to ${authorization.to} value ${authorization.value} (base units)`,
                        `  validAfter ${authorization.validAfter} validBefore ${authorization.validBefore}`,
                        `  nonce ${authorization.nonce}`,
                        "Not retried automatically if it fails.",
                    ],
                    amount: human,
                    symbol: token.symbol,
                    counterparty: payTo,
                    counterpartyLabel: target.hostname,
                    chainId: wallet.chainId,
                    networkName: wallet.activeNetwork.name,
                    payloadHash: TypedDataEncoder.hash(domain, types, authorization),
                    reasons: [],
                    warnings: base.warnings,
                });
                if (!approval.allowed)
                    return out(
                        requests.update(request.pollingId, {
                            state: "declined",
                            error: approval.details ?? approval.reason,
                        }),
                        true,
                    );
                const moved = signerChanged(wallet, authorization.from);
                if (moved) return out(requests.update(request.pollingId, { state: "failed", error: moved }), true);
                // The approval window may have been open for minutes: re-check the
                // signed policy of this moment (outflow, allowlists, token caps)
                // before anything is signed.
                const latest = refreshPolicy();
                if (!latest)
                    return out(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: "policy became invalid during approval; nothing was signed",
                        }),
                        true,
                    );
                if (runtime.wallet !== wallet)
                    return out(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: "the wallet or network changed after approval; nothing was signed",
                        }),
                        true,
                    );
                const latestToken = latest.policy.tokens.find(
                    (t) => t.chainId === wallet.chainId && t.address.toLowerCase() === token.address.toLowerCase(),
                );
                const recheck = checkAgentPolicy(
                    latest.policy,
                    { ...checkInput, savedContacts: savedContactAddresses() },
                    outflow,
                    Date.now(),
                    reservation,
                );
                let latestCaps: string[];
                try {
                    latestCaps = tokenCaps(latestToken, reservation);
                } catch (error) {
                    latestCaps = [`ledger_unreadable:${errorText(error).slice(0, 80)}`];
                }
                const recheckDeny = [...recheck.deny, ...latestCaps];
                if (recheckDeny.length) {
                    audit({
                        ...auditBase(request.pollingId),
                        event: "agent_denied",
                        error: `post_approval_recheck:${recheckDeny.join(",")}`,
                    });
                    return out(
                        requests.update(request.pollingId, {
                            state: "denied",
                            reasons: hideSeller(recheckDeny, payTo),
                            error: "refused by the policy re-check after approval; nothing was signed",
                        }),
                        true,
                    );
                }

                let signature: string;
                try {
                    signature = await wallet.signTypedData(domain, types, authorization, [
                        `x402 payment: ${human} ${token.symbol} to ${target.hostname}`,
                        "Pay to: the seller's address shown on the approval card you just accepted",
                        `Approval code: ${TypedDataEncoder.hash(domain, types, authorization)}`,
                    ]);
                } catch (error) {
                    return out(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: `${errorText(error)} (nothing was paid)`,
                        }),
                        true,
                    );
                }
                Signature.from(signature); // throws on a malformed signature before it leaves the process
                const header = Buffer.from(
                    JSON.stringify({
                        x402Version: 1,
                        scheme: "exact",
                        network: requirement.network,
                        payload: { signature, authorization },
                    }),
                ).toString("base64");
                audit({
                    ...auditBase(request.pollingId),
                    event: "agent_signed",
                    proposal: { kind: "x402", payee: seller, amount: human, symbol: token.symbol },
                });

                const expiresAt = Number(authorization.validBefore) * 1000;
                try {
                    runtime.ledger.locked(() =>
                        outflow.locked(() => {
                            const now = Date.now();
                            if (now >= expiresAt) throw new Error("The payment authorization expired.");
                            if (
                                refreshPolicy()?.hash !== latest.hash ||
                                runtime.wallet !== wallet ||
                                wallet.chainId !== domain.chainId ||
                                signerChanged(wallet, authorization.from)
                            )
                                throw new Error("The policy, wallet, or network changed.");
                            const final = checkAgentPolicy(
                                latest.policy,
                                { ...checkInput, savedContacts: savedContactAddresses() },
                                outflow,
                                now,
                                reservation,
                            );
                            const deny = [...final.deny, ...tokenCaps(latestToken, reservation)];
                            if (deny.length) throw new Error(deny.join(", "));
                            runtime.ledger.recordLocked({
                                ts: now,
                                expiresAt,
                                id: reservation,
                                kind: "transfer_erc20",
                                chainId: domain.chainId,
                                token: token.symbol,
                                to: seller,
                                value: amount.toString(),
                                fee: "0",
                                txHash: `x402:${authorization.nonce}`,
                            });
                            outflow.recordLocked({
                                ts: now,
                                expiresAt,
                                id: request.pollingId,
                                usd: final.outflowUsd ?? null,
                                unpriced: final.outflowUsd === undefined ? true : undefined,
                            });
                            outflow.release(reservation);
                        }),
                    );
                } catch (error) {
                    return out(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: `Spend claim refused; no payment authorization was sent: ${errorText(error)}`,
                        }),
                        true,
                    );
                }

                let second: Response;
                let paidBody: Awaited<ReturnType<typeof readBody>>;
                try {
                    second = await fetch(target, {
                        ...init,
                        headers: { ...(init.headers as Record<string, string> | undefined), "X-PAYMENT": header },
                        signal: AbortSignal.timeout(60_000),
                    });
                    paidBody = await readBody(second);
                } catch (error) {
                    // The authorization may still be settled until validBefore. Never resend it.
                    return out(
                        requests.update(request.pollingId, {
                            state: "failed",
                            error: `paid request failed: ${errorText(error)}; the signed authorization may still settle until it expires`,
                        }),
                        true,
                    );
                }
                let settlement: Record<string, unknown> | undefined;
                const rawSettlement = second.headers.get("x-payment-response");
                if (rawSettlement) {
                    try {
                        settlement = JSON.parse(Buffer.from(rawSettlement, "base64").toString("utf8")) as Record<
                            string,
                            unknown
                        >;
                    } catch {
                        settlement = { unparsed: rawSettlement.slice(0, 200) };
                    }
                }
                const txHash = typeof settlement?.transaction === "string" ? settlement.transaction : undefined;
                if (second.ok) {
                    const updated = requests.update(request.pollingId, {
                        state: "confirmed",
                        txHashes: txHash ? [txHash] : [],
                        result: {
                            url: `${target.origin}${target.pathname}`,
                            nonce: authorization.nonce,
                            amount: human,
                            symbol: token.symbol,
                            payee: seller,
                        },
                    });
                    return out({
                        ...updated,
                        status: second.status,
                        settlement,
                        body: paidBody.text,
                        truncated: paidBody.truncated,
                    });
                }
                return out(
                    {
                        ...requests.update(request.pollingId, {
                            state: "failed",
                            txHashes: txHash ? [txHash] : [],
                            error: `server answered ${second.status} after authorization was sent; it may still settle and counts toward spend caps`,
                        }),
                        status: second.status,
                        settlement,
                        body: paidBody.text.slice(0, 2000),
                        truncated: paidBody.truncated || paidBody.text.length > 2000,
                    },
                    true,
                );
            } finally {
                outflow.release(reservation);
                runtime.ledger.release(reservation);
            }
        },
    );
}
