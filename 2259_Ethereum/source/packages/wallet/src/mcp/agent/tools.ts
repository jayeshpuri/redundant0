/**
 * MetaMask Agent Wallet parity: core tools.
 *
 *   mm doctor                     -> wallet_doctor
 *   mm wallet list/create/select  -> wallet_accounts / wallet_account_create / wallet_account_select
 *   mm wallet address/add-fund    -> wallet_address / wallet_add_fund
 *   mm wallet balance             -> wallet_balance
 *   mm wallet sign-message        -> wallet_sign_message
 *   mm wallet sign-typed-data     -> wallet_sign_typed_data
 *   mm wallet send-transaction    -> wallet_send_transaction
 *   mm wallet requests list/watch -> wallet_requests / wallet_request_status
 *   mm wallet trading-mode        -> wallet_trading_mode / wallet_set_trading_mode
 *   mm wallet policy get/template -> wallet_policy
 *   mm decode                     -> wallet_decode
 *   mm price spot                 -> wallet_price
 *   mm token assets               -> wallet_token_info
 *   mm tx history / mm tx --hash  -> wallet_tx_history / wallet_tx
 *
 * Every signature and transaction opens the approval window.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
    Contract,
    JsonRpcProvider,
    formatUnits,
    getAddress,
    hashMessage,
    id as keccakText,
    isAddress,
    isHexString,
    parseEther,
    toUtf8String,
} from "ethers";
import { z } from "zod";

import { APPROVE, privateWalletConnection } from "../private-channel.ts";
import { loadNetworks } from "../networks.ts";
import { drafts, serializeDraft } from "../payment.ts";
import { savePolicy } from "../policy.ts";
import { auditBase, maybeMask, policySummary, refreshPolicy, runtime, safeAudit } from "../state.ts";
import { askPasswordViaPi, withPassword } from "../unlock.ts";
import { AccountStore, accountPaths } from "./accounts.ts";
import { addressSummary } from "../addresses.ts";
import {
    accounts,
    askHuman,
    chunk,
    errorText,
    executeCalls,
    findToken,
    knownTokens,
    priceOf,
    fitsWindow,
    MAX_WINDOW_LINES,
    ready,
    reply,
    requests,
    resolveOutflows,
    revealInvisible,
    savedContactAddresses,
    signerChanged,
    windowLines,
} from "./context.ts";
import { callEffects, decodeCalldata, decodeTypedData, signedPrimaryType, type TypedDataPayload } from "./decode.ts";
import { agentPolicy, DEFAULT_AGENT_POLICY } from "./policy-agent.ts";
import type { RequestKind } from "./requests.ts";
import { assessTypedData } from "./threat.ts";
import { registerDefiTools } from "./defi.ts";
import { registerTradeTools } from "./trade.ts";
import { priceInfo } from "./prices.ts";
import { registerX402Tools } from "./x402.ts";
import { registerSmartAccountTools } from "./smart-account.ts";

const ERC20_READ = [
    "function balanceOf(address) view returns (uint256)",
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 0x address");
const Intent = z
    .string()
    .max(200)
    .optional()
    .describe("Short human-readable summary of why, shown in the approval window and request queue.");

function disclosure() {
    return runtime.policy?.policy.disclosure;
}

export function registerAgentTools(server: McpServer): void {
    registerDefiTools(server);
    registerTradeTools(server);
    registerX402Tools(server);
    registerSmartAccountTools(server);

    // ---------- setup / diagnostics ----------
    server.registerTool(
        "wallet_doctor",
        {
            description:
                "Health check of the agent wallet (MetaMask `mm doctor`): key/account, RPC and chain id, signed policy MAC, trading mode, approval bridge, shielded signer.\n\n" +
                "WHEN TO USE: first, before any other wallet action in a session, or when something fails unexpectedly. Read-only.",
            inputSchema: {},
        },
        async () => {
            const checks: Array<{ check: string; ok: boolean; detail?: string }> = [];
            const wallet = runtime.wallet;
            checks.push({
                check: "account",
                ok: Boolean(wallet),
                detail: wallet ? maybeMask(wallet.address) : runtime.startupError,
            });
            if (wallet) {
                let detail = wallet.error;
                let ok = wallet.connected;
                if (ok) {
                    try {
                        const net = await wallet.readProvider().getNetwork();
                        ok = Number(net.chainId) === wallet.chainId;
                        detail = `chain ${net.chainId} via ${wallet.activeNetwork.name}`;
                    } catch (error) {
                        ok = false;
                        detail = errorText(error);
                    }
                }
                checks.push({ check: "rpc", ok, detail });
            }
            const policy = refreshPolicy();
            checks.push({
                check: "policy",
                ok: Boolean(policy),
                detail: policy ? `hash ${policy.hash.slice(0, 12)}…` : runtime.policyError,
            });
            checks.push({
                check: "trading_mode",
                ok: true,
                detail:
                    agentPolicy(policy?.policy).mode +
                    (policy?.policy.agent ? "" : " (default; no agent section in policy)"),
            });
            const piApproval = Boolean(privateWalletConnection(APPROVE));
            checks.push({
                check: "approval_bridge",
                ok: runtime.config.approvalMode === "tty" || piApproval,
                detail:
                    runtime.config.approvalMode === "tty"
                        ? "tty mode"
                        : piApproval
                          ? "Private connection to Pi"
                          : "No private connection to Pi: approvals unavailable",
            });
            checks.push({
                check: "hd_keystore",
                ok: true,
                detail: accounts.hasKeystore() ? "present" : "none (key file account only)",
            });
            checks.push({
                check: "shielded_signer",
                ok: true,
                detail: process.env.WALLET_SIGNER_ENABLED === "1" ? "enabled" : "disabled",
            });
            const ok = checks.every((check) => check.ok);
            return reply({ ok, checks, next: ok ? "ready" : "fix the failed checks before moving funds" }, !ok);
        },
    );

    // ---------- accounts ----------
    server.registerTool(
        "wallet_accounts",
        {
            description:
                "List this wallet's accounts and which one is selected (MetaMask `mm wallet list`). Read-only; never returns keys.",
            inputSchema: {},
        },
        async () =>
            reply({
                accounts: accounts.list().map((account) => ({ ...account, address: maybeMask(account.address) })),
            }),
    );

    server.registerTool(
        "wallet_address",
        {
            description:
                "This wallet's addresses (MetaMask `mm wallet address`). It is a zero-knowledge (Railgun) wallet with TWO addresses: " +
                "the public 0x account (`address`, receives normal transfers, visible on-chain) and the private 0zk address " +
                "(`private0zk`, receives private transfers into the shielded pool). Use this whenever the user asks for their " +
                "address, receive address, or how to get paid, and show BOTH unless they asked for only one. Read-only.",
            inputSchema: {},
        },
        async () => {
            const wallet = runtime.wallet;
            if (!wallet) {
                // The public account is unavailable, but the private 0zk may still be known.
                const summary = addressSummary(undefined);
                return reply({ address: null, error: runtime.startupError, ...summary }, !summary.private0zk);
            }
            return reply({
                address: maybeMask(wallet.address),
                chainId: wallet.chainId,
                network: wallet.activeNetwork.name,
                ...addressSummary(wallet.address),
            });
        },
    );

    server.registerTool(
        "wallet_add_fund",
        {
            description:
                "How to fund the active account (MetaMask `mm wallet add-fund`): address, network and an EIP-681 payment URI the user can turn into a QR code. Read-only.",
            inputSchema: {},
        },
        async () => {
            const wallet = runtime.wallet;
            if (!wallet) return reply({ error: runtime.startupError }, true);
            return reply({
                address: wallet.address,
                chainId: wallet.chainId,
                network: wallet.activeNetwork.name,
                nativeSymbol: wallet.activeNetwork.nativeSymbol,
                paymentUri: `ethereum:${wallet.address}@${wallet.chainId}`,
                note: "Send only on this network. The agent cannot move funds without the user's approval.",
            });
        },
    );

    server.registerTool(
        "wallet_account_create",
        {
            description:
                "Derive a new HD account from the encrypted keystore (MetaMask `mm wallet create`). Opens an approval window, then asks the user for their wallet password (the model never sees or supplies it). The recovery phrase is never shown to the model.",
            inputSchema: {
                label: z.string().max(40).optional().describe("Optional label, e.g. 'trading'."),
                intent: Intent,
            },
        },
        async ({ label, intent }) => {
            const wallet = runtime.wallet;
            const request = requests.create({
                kind: "account_create",
                chainId: wallet?.chainId ?? 0,
                account: wallet?.address ?? "",
                intent,
                summary: `Create HD account${label ? ` "${label}"` : ""}`,
                reasons: [],
                warnings: [],
            });
            const approval = await askHuman({
                title: "Create a new wallet account",
                lines: [
                    request.summary,
                    accounts.hasKeystore()
                        ? "Derives the next account from your keystore."
                        : "Creates a new encrypted HD keystore (back it up with the CLI).",
                ],
                counterparty: "-",
                counterpartyLabel: "new account",
                chainId: wallet?.chainId ?? 0,
                networkName: wallet?.activeNetwork.name ?? "-",
                payloadHash: keccakText(`account_create:${request.pollingId}`),
                reasons: [],
                warnings: [],
            });
            if (!approval.allowed)
                return reply(requests.update(request.pollingId, { state: "declined", error: approval.reason }), true);
            try {
                // The keystore is encrypted under the user's own password: ask for it
                // (unlock.ts) unless the explicit headless password file is set.
                const entry = accounts.hasPassword()
                    ? await accounts.create(label ?? "")
                    : await withPassword(
                          askPasswordViaPi,
                          {
                              title: "Wallet password",
                              lines: [request.summary, "Enter your wallet password to derive the new account."],
                              timeoutMs: runtime.config.approvalTimeoutMs,
                          },
                          (password) =>
                              new AccountStore(runtime.config, accountPaths(runtime.config), { password }).create(
                                  label ?? "",
                              ),
                      );
                safeAudit({
                    ...auditBase(request.pollingId),
                    event: "account_change",
                    proposal: { action: "create", address: entry.address },
                });
                return reply(
                    requests.update(request.pollingId, {
                        state: "applied",
                        result: { address: entry.address, label: entry.label, index: entry.index },
                    }),
                );
            } catch (error) {
                return reply(requests.update(request.pollingId, { state: "failed", error: errorText(error) }), true);
            }
        },
    );

    server.registerTool(
        "wallet_account_select",
        {
            description:
                "Switch the active signing account (MetaMask `mm wallet select`). Opens an approval window. Use wallet_accounts to see addresses.",
            inputSchema: { address: Address.describe("Account address from wallet_accounts."), intent: Intent },
        },
        async ({ address, intent }) => {
            const wallet = runtime.wallet;
            if (!wallet) return reply({ error: runtime.startupError }, true);
            const target = accounts.list().find((account) => account.address.toLowerCase() === address.toLowerCase());
            if (!target)
                return reply({ state: "denied", error: `${address} is not one of this wallet's accounts` }, true);
            const request = requests.create({
                kind: "account_select",
                chainId: wallet.chainId,
                account: wallet.address,
                intent,
                summary: `Switch active account to ${target.address} (${target.label})`,
                reasons: [],
                warnings: [],
            });
            const approval = await askHuman({
                title: "Switch wallet account",
                lines: [request.summary, `From ${wallet.address}`],
                counterparty: target.address,
                counterpartyLabel: target.label,
                chainId: wallet.chainId,
                networkName: wallet.activeNetwork.name,
                payloadHash: keccakText(`account_select:${target.address}:${request.pollingId}`),
                reasons: [],
                warnings: [],
            });
            if (!approval.allowed)
                return reply(requests.update(request.pollingId, { state: "declined", error: approval.reason }), true);
            try {
                // Only the address changes: the next signature asks for the password.
                accounts.select(target.address);
                wallet.useAccount(target.address);
                safeAudit({
                    ...auditBase(request.pollingId),
                    event: "account_change",
                    proposal: { action: "select", address: target.address },
                });
                return reply(
                    requests.update(request.pollingId, { state: "applied", result: { address: target.address } }),
                );
            } catch (error) {
                return reply(requests.update(request.pollingId, { state: "failed", error: errorText(error) }), true);
            }
        },
    );

    // ---------- balances, tokens, prices ----------
    server.registerTool(
        "wallet_balance",
        {
            description:
                "Native and ERC-20 balances of the active account (MetaMask `mm wallet balance`), with USD values from the signed local price table. Optional other configured chains. Respects showBalanceToModel. Read-only.",
            inputSchema: {
                chainIds: z
                    .array(z.number().int().positive())
                    .max(8)
                    .optional()
                    .describe("Configured chains to read; default the active chain."),
                tokens: z
                    .array(z.string().max(42))
                    .max(20)
                    .optional()
                    .describe("Token symbols or addresses; default policy + catalog tokens."),
            },
        },
        async ({ chainIds, tokens }) => {
            const wallet = runtime.wallet;
            if (!wallet) return reply({ error: runtime.startupError }, true);
            refreshPolicy();
            if (disclosure() && !disclosure()!.showBalanceToModel)
                return reply({ hidden: true, reason: "showBalanceToModel is false in the signed policy" });
            const wanted = chainIds?.length ? chainIds : [wallet.chainId];
            const networks = wallet.listNetworks();
            const out: unknown[] = [];
            for (const chainId of wanted) {
                const network = networks.find((n) => n.chainId === chainId);
                if (!network) {
                    out.push({ chainId, error: "not in networks.json" });
                    continue;
                }
                const provider =
                    chainId === wallet.chainId
                        ? wallet.readProvider()
                        : new JsonRpcProvider(rpcFor(chainId), chainId, { staticNetwork: true });
                try {
                    const native = await provider.getBalance(wallet.address);
                    const rows: Array<Record<string, unknown>> = [
                        {
                            symbol: network.nativeSymbol,
                            address: "native",
                            balance: formatUnits(native, 18),
                            usd: usd(network.nativeSymbol, Number(formatUnits(native, 18))),
                        },
                    ];
                    const list = tokens?.length
                        ? tokens.map((t) => findToken(chainId, t)).filter((t): t is NonNullable<typeof t> => Boolean(t))
                        : knownTokens(chainId);
                    for (const token of list) {
                        try {
                            const raw = (await new Contract(token.address, ERC20_READ, provider).balanceOf(
                                wallet.address,
                            )) as bigint;
                            const amount = formatUnits(raw, token.decimals);
                            rows.push({
                                symbol: token.symbol,
                                address: maybeMask(token.address),
                                balance: amount,
                                usd: usd(token.symbol, Number(amount)),
                                inPolicy: token.inPolicy,
                            });
                        } catch {
                            rows.push({
                                symbol: token.symbol,
                                address: maybeMask(token.address),
                                error: "no contract or balanceOf failed on this chain",
                            });
                        }
                    }
                    out.push({ chainId, network: network.name, balances: rows });
                } catch (error) {
                    out.push({ chainId, network: network.name, error: errorText(error) });
                } finally {
                    if (chainId !== wallet.chainId) provider.destroy();
                }
            }
            return reply({ address: maybeMask(wallet.address), chains: out });
        },
    );

    server.registerTool(
        "wallet_price",
        {
            description:
                "USD price per symbol (MetaMask `mm price spot`): a signed Chainlink feed read on-chain when the policy has one (agent.priceFeeds), otherwise the signed local price table. No external API; unpriced tokens return null. For any other token (by address) use wallet_token_price. Read-only.",
            inputSchema: { symbols: z.array(z.string().min(1).max(16)).min(1).max(20) },
        },
        async ({ symbols }) => {
            const policy = refreshPolicy();
            const wallet = runtime.wallet;
            if (!policy || !wallet?.connected) {
                return reply({
                    source: "signed policy agent.prices (local)",
                    prices: Object.fromEntries(symbols.map((s) => [s.toUpperCase(), priceOf(s) ?? null])),
                });
            }
            const infos = await Promise.all(
                symbols.map((s) => priceInfo(wallet.readProvider(), policy.policy, wallet.chainId, s.toUpperCase())),
            );
            return reply({
                prices: Object.fromEntries(infos.map((info) => [info.symbol, info.usd])),
                sources: Object.fromEntries(infos.map((info) => [info.symbol, info.source])),
                warnings: infos.flatMap((info) => (info.warning ? [info.warning] : [])),
            });
        },
    );

    server.registerTool(
        "wallet_token_info",
        {
            description:
                "On-chain token details (MetaMask `mm token assets`): name, symbol, decimals, whether the address has code, and whether it is in the catalog or signed policy. Read-only.",
            inputSchema: { token: z.string().min(1).max(42).describe("Symbol or 0x address.") },
        },
        async ({ token }) => {
            const wallet = runtime.wallet;
            if (!wallet?.connected) return reply({ error: runtime.startupError ?? wallet?.error }, true);
            const known = findToken(wallet.chainId, token);
            const address = known?.address ?? (isAddress(token) ? getAddress(token) : undefined);
            if (!address) return reply({ error: `unknown token "${token}" on chain ${wallet.chainId}` }, true);
            const provider = wallet.readProvider();
            const code = await provider.getCode(address);
            const info: Record<string, unknown> = {
                address,
                chainId: wallet.chainId,
                hasCode: code !== "0x",
                inCatalog: Boolean(known),
                inPolicy: known?.inPolicy ?? false,
            };
            if (code !== "0x") {
                const contract = new Contract(address, ERC20_READ, provider);
                for (const field of ["name", "symbol", "decimals"] as const) {
                    try {
                        const value = await contract[field]();
                        info[field] = typeof value === "bigint" ? Number(value) : value;
                    } catch {
                        info[field] = null;
                    }
                }
                if (known && info.symbol && info.symbol !== known.symbol)
                    info.warning = `on-chain symbol ${String(info.symbol)} differs from the catalog's ${known.symbol}`;
            }
            return reply(info);
        },
    );

    // ---------- decode ----------
    server.registerTool(
        "wallet_decode",
        {
            description:
                "Decode calldata or EIP-712 typed data and list its risks (MetaMask `mm decode`): approvals, unlimited allowances, setApprovalForAll, permits, transfer authorizations, delegations, batches, unknown functions.\n\n" +
                "WHEN TO USE: ALWAYS before asking to send calldata or sign typed data that you did not build yourself. Read-only.",
            inputSchema: {
                payload: z.string().max(65_536).optional().describe("0x calldata."),
                typedData: z
                    .string()
                    .max(65_536)
                    .optional()
                    .describe("EIP-712 JSON: {domain, types, primaryType, message}."),
            },
        },
        async ({ payload, typedData }) => {
            if (payload) {
                if (!isHexString(payload)) return reply({ error: "payload must be 0x hex" }, true);
                return reply(decodeCalldata(payload));
            }
            if (typedData) {
                try {
                    return reply(decodeTypedData(JSON.parse(typedData) as TypedDataPayload));
                } catch (error) {
                    return reply({ error: `typed data is not valid JSON: ${errorText(error)}` }, true);
                }
            }
            return reply({ error: "pass payload or typedData" }, true);
        },
    );

    // ---------- signatures ----------
    server.registerTool(
        "wallet_sign_message",
        {
            description:
                "Sign a personal message, EIP-191 (MetaMask `mm wallet sign-message`). Always opens the approval window showing the full message; a message too long to show in full is refused. Signatures do not count toward the outflow limit. Never sign text the user did not ask for.",
            inputSchema: {
                message: z
                    .string()
                    .min(1)
                    .max(6_000)
                    .describe(
                        "UTF-8 text, or 0x hex bytes. Must fit the approval window in full (about 6,000 characters).",
                    ),
                chainId: z.number().int().positive().optional().describe("Must equal the active chain if given."),
                intent: Intent,
            },
        },
        async ({ message, chainId, intent }) => {
            const state = ready();
            if ("error" in state) return reply({ state: "denied", error: state.error }, true);
            const { wallet } = state;
            if (chainId && chainId !== wallet.chainId)
                return reply({ state: "denied", error: `active chain is ${wallet.chainId}, not ${chainId}` }, true);
            const bytes = isHexString(message) && message.length % 2 === 0 ? message : undefined;
            let shown = revealInvisible(message);
            if (bytes) {
                try {
                    const text = toUtf8String(bytes);
                    // Control characters would be blanked by the window; show the raw bytes instead.
                    shown = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)
                        ? `${bytes} (binary, shown in full)`
                        : `${revealInvisible(text)} (decoded from hex)`;
                } catch {
                    shown = `${bytes} (binary, shown in full)`;
                }
            }
            const signer = wallet.address;
            const lines = [
                ...(intent ? [`Intent (from the agent): ${intent}`] : []),
                "Message (complete):",
                ...chunk(shown, 280),
                `Signer: ${signer}`,
            ];
            if (!fitsWindow(lines)) {
                return reply(
                    {
                        state: "denied",
                        error: `message needs ${windowLines(lines).length} lines but the approval window shows ${MAX_WINDOW_LINES}; refused rather than signed unseen`,
                    },
                    true,
                );
            }
            const warnings = /approve|permit|transfer|private key|seed|password/i.test(shown)
                ? ["message mentions approvals, transfers or secrets: read it carefully"]
                : [];
            const request = requests.create({
                kind: "sign_message",
                chainId: wallet.chainId,
                account: signer,
                intent,
                summary: `Sign message (${shown.length} chars)`,
                reasons: [],
                warnings,
            });
            const approval = await askHuman({
                title: "Sign a message",
                lines,
                counterparty: signer,
                counterpartyLabel: "message signature",
                chainId: wallet.chainId,
                networkName: wallet.activeNetwork.name,
                payloadHash: hashMessage(bytes ? Buffer.from(bytes.slice(2), "hex") : message),
                reasons: [],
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
            const moved = signerChanged(wallet, signer);
            if (moved) return reply(requests.update(request.pollingId, { state: "failed", error: moved }), true);
            let signature: string;
            try {
                signature = await wallet.signMessage(bytes ? Buffer.from(bytes.slice(2), "hex") : message, [
                    `Sign a message (${shown.length} chars)`,
                    `Message hash: ${hashMessage(bytes ? Buffer.from(bytes.slice(2), "hex") : message)}`,
                ]);
            } catch (error) {
                return reply(requests.update(request.pollingId, { state: "failed", error: errorText(error) }), true);
            }
            safeAudit({
                ...auditBase(request.pollingId),
                event: "agent_signed",
                proposal: { kind: "sign_message", length: shown.length },
            });
            return reply({
                ...requests.update(request.pollingId, { state: "signed" }),
                signature,
                signer: wallet.address,
            });
        },
    );

    server.registerTool(
        "wallet_sign_typed_data",
        {
            description:
                "Sign EIP-712 typed data (MetaMask `mm wallet sign-typed-data`). The payload is decoded first: permits, Permit2, EIP-3009 transfer authorizations and delegations are flagged and shown with spender, amount and deadline. Typed data for another chain is refused, and so is typed data too large to show in full. Always opens the approval window.",
            inputSchema: {
                typedData: z
                    .string()
                    .min(2)
                    .max(8_192)
                    .describe(
                        "EIP-712 JSON: {domain, types, primaryType, message}. The full domain and message must fit the approval window.",
                    ),
                intent: Intent,
            },
        },
        async ({ typedData, intent }) => {
            const state = ready();
            if ("error" in state) return reply({ state: "denied", error: state.error }, true);
            const { wallet, policy } = state;
            let payload: TypedDataPayload;
            try {
                payload = JSON.parse(typedData) as TypedDataPayload;
                if (!payload || typeof payload !== "object" || !payload.types || !payload.message || !payload.domain)
                    throw new Error("need domain, types and message");
            } catch (error) {
                return reply({ state: "denied", error: `malformed typed data: ${errorText(error)}` }, true);
            }
            if (payload.domain.chainId === undefined || payload.domain.chainId === null) {
                return reply(
                    {
                        state: "denied",
                        error: "typed data must name its chainId (a domain without one is valid on every chain, including mainnet)",
                    },
                    true,
                );
            }
            // ethers signs the root struct it derives from `types`, whatever `primaryType`
            // says: refuse a mislabelled or ambiguous payload before anything is shown.
            const signed = signedPrimaryType(payload);
            if ("error" in signed) {
                const request = requests.create({
                    kind: "sign_typed_data",
                    chainId: wallet.chainId,
                    account: wallet.address,
                    intent,
                    summary: "Sign typed data (refused: primary type)",
                    reasons: ["malicious:typed_data_primary_type_mismatch"],
                    warnings: [],
                    state: "denied",
                    error: signed.error,
                });
                safeAudit({ ...auditBase(request.pollingId), event: "agent_denied", error: signed.error });
                return reply(request, true);
            }
            const primaryType = signed.primaryType;
            const decoded = decodeTypedData(payload);
            const agent = agentPolicy(policy.policy);
            const allow = new Set(
                [...agent.allowlists.addresses, ...savedContactAddresses()].map((a) => a.toLowerCase()),
            );
            const deny = new Set((agent.denylist ?? []).map((a) => a.toLowerCase()));
            const threat = assessTypedData(
                decoded,
                wallet.chainId,
                (a) => allow.has(a.toLowerCase()),
                (a) => deny.has(a.toLowerCase()),
            );
            const base = {
                kind: "sign_typed_data" as RequestKind,
                chainId: wallet.chainId,
                account: wallet.address,
                intent,
                summary: decoded.summary,
            };
            if (threat.level === "malicious") {
                const request = requests.create({
                    ...base,
                    reasons: threat.reasons.map((r) => `malicious:${r}`),
                    warnings: [],
                    state: "denied",
                });
                safeAudit({ ...auditBase(request.pollingId), event: "agent_denied", error: threat.reasons.join(",") });
                return reply(request, true);
            }
            let digest: string;
            try {
                const { TypedDataEncoder } = await import("ethers");
                const { EIP712Domain: _d, ...types } = payload.types;
                digest = TypedDataEncoder.hash(payload.domain as never, types, payload.message);
            } catch (error) {
                return reply({ state: "denied", error: `typed data does not encode: ${errorText(error)}` }, true);
            }
            const signer = wallet.address;
            // Every domain field (including salt) and the whole message, never a prefix.
            const lines = [
                ...(intent ? [`Intent (from the agent): ${intent}`] : []),
                decoded.summary,
                `Primary type (the struct that is signed): ${primaryType}`,
                ...chunk(`Domain (complete): ${revealInvisible(JSON.stringify(payload.domain))}`, 280),
                ...chunk(`Message (complete): ${revealInvisible(JSON.stringify(payload.message))}`, 280),
                `Signer: ${signer}`,
            ];
            if (!fitsWindow(lines)) {
                return reply(
                    {
                        state: "denied",
                        error: `typed data needs ${windowLines(lines).length} lines but the approval window shows ${MAX_WINDOW_LINES}; refused rather than signed unseen`,
                    },
                    true,
                );
            }
            const request = requests.create({
                ...base,
                reasons: threat.level === "flagged" ? ["flagged_by_threat_check"] : [],
                warnings: threat.reasons,
            });
            const approval = await askHuman({
                title: `Sign typed data: ${primaryType}`.slice(0, 80),
                lines,
                counterparty: decoded.spender ?? String(payload.domain.verifyingContract ?? wallet.address),
                counterpartyLabel: decoded.kind,
                chainId: wallet.chainId,
                networkName: wallet.activeNetwork.name,
                payloadHash: digest,
                reasons: request.reasons,
                warnings: threat.reasons,
            });
            if (!approval.allowed)
                return reply(
                    requests.update(request.pollingId, {
                        state: "declined",
                        error: approval.details ?? approval.reason,
                    }),
                    true,
                );
            const moved = signerChanged(wallet, signer);
            if (moved) return reply(requests.update(request.pollingId, { state: "failed", error: moved }), true);
            let signature: string;
            try {
                signature = await wallet.signTypedData(payload.domain, payload.types, payload.message, [
                    `Sign typed data: ${primaryType}`,
                    `Approval code: ${digest}`,
                ]);
            } catch (error) {
                return reply(requests.update(request.pollingId, { state: "failed", error: errorText(error) }), true);
            }
            safeAudit({
                ...auditBase(request.pollingId),
                event: "agent_signed",
                proposal: { kind: "sign_typed_data", primaryType: decoded.primaryType },
            });
            return reply({
                ...requests.update(request.pollingId, { state: "signed" }),
                signature,
                signer: wallet.address,
                decoded,
            });
        },
    );

    // ---------- raw transaction ----------
    server.registerTool(
        "wallet_send_transaction",
        {
            description:
                "Send an arbitrary transaction (MetaMask `mm wallet send-transaction`): decoded, threat-checked, checked against guard/beast policy (allowlists, rolling USD outflow), simulated with expected balance changes, then one approval window, then sent and confirmed.\n\n" +
                "WHEN TO USE: only when no specific tool fits (use prepare_payment for transfers, wallet_swap_* for swaps). Decode foreign calldata with wallet_decode first and tell the user what it does.",
            inputSchema: {
                to: Address,
                data: z
                    .string()
                    .max(5_602)
                    .default("0x")
                    .describe("0x calldata, shown byte-for-byte in the approval window (at most ~2,800 bytes)."),
                value: z
                    .string()
                    .regex(/^\d+(?:\.\d{1,18})?$/)
                    .default("0")
                    .describe("Native value in ETH units, e.g. '0.01'."),
                chainId: z.number().int().positive().optional().describe("Must equal the active chain."),
                intent: Intent,
            },
        },
        async ({ to, data, value, chainId, intent }) => {
            const wallet = runtime.wallet;
            if (wallet && chainId && chainId !== wallet.chainId)
                return reply({ state: "denied", error: `active chain is ${wallet.chainId}, not ${chainId}` }, true);
            if (!isHexString(data) || data.length % 2 !== 0)
                return reply({ state: "denied", error: "data must be 0x-prefixed hex bytes" }, true);
            const wei = parseEther(value);
            const decoded = decodeCalldata(data);
            const call = { to: getAddress(to), data, value: wei };
            const self = wallet?.address ?? to;
            const effects = callEffects(call, self);
            const outflows = wallet?.connected
                ? await resolveOutflows(
                      wallet.readProvider(),
                      wallet.chainId,
                      wallet.activeNetwork.nativeSymbol,
                      effects,
                  )
                : [];
            // The specialised tools carry the delegation checks (caveats, revocation,
            // grant exposure): never let raw calldata reach the framework or the
            // smart account's own entry points, in any mode.
            const policy = refreshPolicy()?.policy;
            const manager = agentPolicy(policy).delegation?.delegationManager;
            const alwaysDeny = [
                ...effects.delegationCalls.map((name) => `delegation_framework_call_requires_delegation_tools:${name}`),
                ...(manager && effects.targets.some((t) => t.toLowerCase() === manager.toLowerCase())
                    ? ["delegation_manager_call_requires_delegation_tools"]
                    : []),
                ...effects.selfCalls.map((name) => `self_call_requires_smart_account_tools:${name}`),
            ];
            const result = await executeCalls({
                kind: "send_transaction",
                title: "Send transaction",
                intent,
                summary: decoded.summary,
                calls: [call],
                outflows,
                // What the calldata moves cannot be bounded: refused in guard, a warning in beast.
                policyFindings: effects.unresolved.map((reason) => `outflow_undetermined:${reason}`),
                alwaysDeny: [...new Set(alwaysDeny)],
                showCalldata: true,
                traceOutflows: true,
            });
            return reply(result.request, !result.ok);
        },
    );

    // ---------- request queue ----------
    server.registerTool(
        "wallet_requests",
        {
            description:
                "List recent wallet requests with their pollingId and state (MetaMask `mm wallet requests list`): agent actions (persisted) and payment drafts (this session). Read-only.",
            inputSchema: {
                limit: z.number().int().min(1).max(50).default(20),
                pendingOnly: z.boolean().default(false),
            },
        },
        async ({ limit, pendingOnly }) => {
            const agentRequests = requests.list({ limit, pendingOnly });
            const payments = [...drafts.values()]
                .sort((a, b) => b.createdAt - a.createdAt)
                .slice(0, limit)
                .map((draft) => ({ pollingId: draft.id, kind: "payment", ...serializeDraft(draft) }));
            return reply({ requests: agentRequests, payments });
        },
    );

    server.registerTool(
        "wallet_request_status",
        {
            description:
                "Status of one request by pollingId (MetaMask `mm wallet requests watch`). Payment draft ids work too. Read-only.",
            inputSchema: { pollingId: z.string().regex(/^[0-9a-f]{24}$|^[0-9a-f-]{8,64}$/) },
        },
        async ({ pollingId }) => {
            const request = requests.get(pollingId);
            if (request) return reply(request);
            const draft = drafts.get(pollingId);
            if (draft) return reply({ pollingId, kind: "payment", ...serializeDraft(draft) });
            return reply({ error: `unknown request ${pollingId}` }, true);
        },
    );

    // ---------- trading mode & policy ----------
    server.registerTool(
        "wallet_trading_mode",
        {
            description:
                "Current trading mode (guard or beast), allowlists and rolling outflow status (MetaMask `mm wallet trading-mode get`). Read-only.",
            inputSchema: {},
        },
        async () => {
            const policy = refreshPolicy();
            if (!policy) return reply({ error: runtime.policyError }, true);
            const agent = agentPolicy(policy.policy);
            const { outflow } = await import("./context.ts");
            return reply({
                mode: agent.mode,
                configured: Boolean(policy.policy.agent),
                outflow: { ...agent.outflow, usedUsd: Number(outflow.windowUsd(agent.outflow.windowHours).toFixed(2)) },
                allowlists: {
                    addresses: agent.allowlists.addresses.map((a) => maybeMask(a)),
                    tokenRecipients: agent.allowlists.tokenRecipients.map((a) => maybeMask(a)),
                    networks: policy.policy.chains,
                },
                meaning:
                    agent.mode === "guard"
                        ? "Actions outside the allowlists or above the outflow limit are refused."
                        : "Allowlists and outflow are warnings only; threat checks and approval windows still apply.",
            });
        },
    );

    server.registerTool(
        "wallet_set_trading_mode",
        {
            description:
                "Switch trading mode (MetaMask `mm wallet trading-mode set`). Either direction rewrites the signed policy's `agent.mode` field, so both need the user's approval in a window. Never switch to beast unless the user asked.",
            inputSchema: { mode: z.enum(["guard", "beast"]), intent: Intent },
        },
        async ({ mode, intent }) => {
            const state = ready();
            if ("error" in state) return reply({ state: "denied", error: state.error }, true);
            const { wallet, policy } = state;
            const current = agentPolicy(policy.policy);
            if (current.mode === mode && policy.policy.agent)
                return reply({ state: "applied", mode, note: "already in this mode" });
            const request = requests.create({
                kind: "mode_change",
                chainId: wallet.chainId,
                account: wallet.address,
                intent,
                summary: `Trading mode ${current.mode} -> ${mode}`,
                reasons: ["mode_change_requires_approval"],
                warnings: [],
            });
            // This is the only policy field a model tool can change, and it re-signs
            // policy.json, so it always needs a human approval, in either direction.
            const approval = await askHuman({
                title: mode === "beast" ? "Switch to BEAST mode" : "Switch to GUARD mode",
                lines: [
                    ...(intent ? [`Intent (from the agent): ${intent}`] : []),
                    request.summary,
                    mode === "beast"
                        ? "Allowlists and the rolling outflow limit stop blocking actions (they become warnings)."
                        : "Actions outside the allowlists or above the rolling outflow limit are refused again.",
                    "Threat checks and approval windows still apply.",
                    "Approving re-signs your policy file with only the agent.mode field changed.",
                ],
                counterparty: wallet.address,
                counterpartyLabel: "trading mode",
                chainId: wallet.chainId,
                networkName: wallet.activeNetwork.name,
                payloadHash: keccakText(`mode:${mode}:${policy.hash}`),
                reasons: request.reasons,
                warnings: mode === "beast" ? ["beast mode removes guard limits"] : [],
            });
            if (!approval.allowed)
                return reply(
                    requests.update(request.pollingId, {
                        state: "declined",
                        error: approval.details ?? approval.reason,
                    }),
                    true,
                );
            // Re-read right before writing so a concurrent /policy edit is not lost.
            const latest = refreshPolicy();
            if (!latest || latest.hash !== policy.hash)
                return reply(
                    requests.update(request.pollingId, {
                        state: "failed",
                        error: "policy changed while waiting; try again",
                    }),
                    true,
                );
            const saved = savePolicy(runtime.config, {
                ...latest.policy,
                agent: { ...(latest.policy.agent ?? DEFAULT_AGENT_POLICY), mode },
            });
            refreshPolicy();
            safeAudit({
                ...auditBase(request.pollingId),
                event: "mode_change",
                proposal: { from: current.mode, to: mode, policyHash: saved.hash },
            });
            return reply(
                requests.update(request.pollingId, { state: "applied", result: { mode, policyHash: saved.hash } }),
            );
        },
    );

    server.registerTool(
        "wallet_policy",
        {
            description:
                "Read the signed policy (MetaMask `mm wallet policy get`), plus an example `agent` section (`template`). Changing limits is human-only via /policy in Pi. Read-only.",
            inputSchema: {},
        },
        async () => {
            const policy = refreshPolicy();
            return reply({
                policy: policySummary(),
                agent: policy?.policy.agent ?? null,
                template: {
                    agent: {
                        mode: "guard",
                        allowlists: { addresses: ["0x<router or vault>"], tokenRecipients: ["0x<exchange deposit>"] },
                        outflow: { windowHours: 24, limitUsd: "100" },
                        prices: { ETH: "3000", USDC: "1" },
                        denylist: [],
                    },
                },
                howToChange:
                    "Use /policy edit in Pi (one human confirmation, signed on save); or edit the policy file and run /policy sign.",
            });
        },
    );

    // ---------- history ----------
    server.registerTool(
        "wallet_tx_history",
        {
            description:
                "Transaction history of the active account (MetaMask `mm tx history`): this wallet's requests and payments with tx hashes, plus on-chain ERC-20 transfers in or out over recent blocks. Gated by showHistoryToModel. Read-only.",
            inputSchema: {
                blocks: z
                    .number()
                    .int()
                    .min(1)
                    .max(50_000)
                    .default(5_000)
                    .describe("How many recent blocks to scan for token transfers."),
                limit: z.number().int().min(1).max(100).default(25),
            },
        },
        async ({ blocks, limit }) => {
            const wallet = runtime.wallet;
            if (!wallet?.connected) return reply({ error: runtime.startupError ?? wallet?.error }, true);
            refreshPolicy();
            if (!disclosure()?.showHistoryToModel)
                return reply({ hidden: true, reason: "showHistoryToModel is false in the signed policy" });
            const provider = wallet.readProvider();
            const latest = await provider.getBlockNumber();
            const from = Math.max(0, latest - blocks);
            const me = wallet.address.toLowerCase();
            const topic = keccakText("Transfer(address,address,uint256)");
            const pad = `0x${me.slice(2).padStart(64, "0")}`;
            const transfers: Array<Record<string, unknown>> = [];
            for (const token of knownTokens(wallet.chainId)) {
                for (const [direction, topics] of [
                    ["out", [topic, pad]],
                    ["in", [topic, null, pad]],
                ] as const) {
                    try {
                        const logs = await provider.getLogs({
                            address: token.address,
                            fromBlock: from,
                            toBlock: latest,
                            topics: [...topics] as Array<string | null>,
                        });
                        for (const log of logs) {
                            transfers.push({
                                direction,
                                token: token.symbol,
                                txHash: log.transactionHash,
                                block: log.blockNumber,
                                counterparty: maybeMask(
                                    getAddress(`0x${log.topics[direction === "out" ? 2 : 1].slice(26)}`),
                                ),
                                amount: formatUnits(BigInt(log.data), token.decimals),
                            });
                        }
                    } catch {
                        // Token not deployed on this chain, or the RPC caps log ranges.
                    }
                }
            }
            transfers.sort((a, b) => Number(b.block) - Number(a.block));
            const wallet_requests = requests.list({ limit }).filter((r) => r.txHashes.length);
            return reply({
                fromBlock: from,
                toBlock: latest,
                requests: wallet_requests,
                tokenTransfers: transfers.slice(0, limit),
            });
        },
    );

    server.registerTool(
        "wallet_tx",
        {
            description:
                "One transaction by hash (MetaMask `mm tx --hash`): status, block, gas, and decoded calldata. Read-only.",
            inputSchema: { hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) },
        },
        async ({ hash }) => {
            const wallet = runtime.wallet;
            if (!wallet?.connected) return reply({ error: runtime.startupError ?? wallet?.error }, true);
            const provider = wallet.readProvider();
            const [tx, receipt] = await Promise.all([
                provider.getTransaction(hash),
                provider.getTransactionReceipt(hash),
            ]);
            if (!tx) return reply({ error: "transaction not found on the active chain" }, true);
            return reply({
                hash,
                from: maybeMask(tx.from),
                to: maybeMask(tx.to ?? undefined),
                value: formatUnits(tx.value, 18),
                chainId: Number(tx.chainId),
                status: receipt ? (receipt.status === 1 ? "confirmed" : "reverted") : "pending",
                blockNumber: receipt?.blockNumber,
                gasUsed: receipt?.gasUsed?.toString(),
                decoded: decodeCalldata(tx.data),
            });
        },
    );
}

/** Raw RPC URL (listNetworks() redacts credentials for display). */
function rpcFor(chainId: number): string {
    return loadNetworks(runtime.config).networks.find((n) => n.chainId === chainId)?.rpcUrl ?? "";
}

function usd(symbol: string, amount: number): number | null {
    const price = priceOf(symbol);
    return price === undefined ? null : Number((price * amount).toFixed(2));
}
