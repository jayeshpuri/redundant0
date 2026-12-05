// First: whole-process Tor routing before any module can open a connection.
import { torPlan } from "../tor-boot.ts";
import { processTorExitState, torRoutingEndpoint, verifyProcessTorExit } from "../shielded/tor.ts";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { isKnownChain, tokensForChain } from "./catalogs.ts";
import { fileEnsPins, loadContacts, resolveRecipient } from "./contacts.ts";
import { redactRpcUrl } from "./networks.ts";
import { registerShieldedTools, stopShielded } from "./shielded-tools.ts";
import { addressSummary } from "./addresses.ts";
import { registerAgentTools } from "./agent/tools.ts";
import { acquireWalletLock } from "../cli/lock.ts";
import { loadConfig as loadShieldedConfig } from "../shielded/config.ts";
import type { NormalWallet } from "./wallet.ts";
import { drafts, handlePreparePayment, settleDraft, serializeDraft } from "./payment.ts";
import { auditBase, maybeMask, policySummary, refreshPolicy, runtime, safeAudit } from "./state.ts";
import { startTuiStatus, currentTuiStatusSource } from "./tui-status.ts";
import { setPrivateWalletConnection } from "./private-channel.ts";
import { onStatusSourceRequest, statusSourceServerCapabilities } from "../status-source-channel.ts";

function reply(value: unknown, isError = false) {
    return {
        content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
        ...(isError ? { isError: true } : {}),
    };
}

function transportSummary() {
    const endpoint = torRoutingEndpoint();
    if (!endpoint) return { tor: false, reason: torPlan.reason };
    // Routing is installed at boot, so every non-local request already goes
    // through this SOCKS proxy; only a failed exit check means it is not Tor.
    const exit = processTorExitState();
    if (exit.state !== "verified" && exit.state !== "failed") void verifyProcessTorExit();
    return {
        tor: exit.state !== "failed",
        exit: exit.state === "unchecked" ? "checking" : exit.state,
        ...(exit.detail ? { exitDetail: exit.detail } : {}),
        socks: endpoint,
        reason: torPlan.enabled ? torPlan.reason : "Railgun signer started Tor",
        loopback: "direct",
    };
}

// Confirm the Tor exit in the background so the first status read already
// knows; private sends re-verify the route before they sign either way.
if (torRoutingEndpoint()) void verifyProcessTorExit();

const server = new McpServer({ name: "pi-wallet", version: "0.2.0" }, { capabilities: statusSourceServerCapabilities });

// The demo starts this file directly, not through `pi-wallet mcp`.
if (process.env.WALLET_SIGNER_ENABLED === "1") {
    const release = acquireWalletLock(loadShieldedConfig().dir, "mcp");
    process.once("exit", release);
}

server.registerTool(
    "wallet_status",
    {
        description:
            "Inspect wallet status: public 0x account address, the private 0zk address when the zero-knowledge (Railgun) signer is on, active network/chainId, public balance, signed policy limits, live sessions, and 24-hour spend ledger. Shielded balances come from `private_balances`.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger whenever the user asks about their wallet balance, address, available funds, network connection, or spending limits (e.g., 'what's in my wallet?', 'how much ETH do I have?', 'can I afford this?', 'am I on Sepolia?').\n" +
            "- Also use as an essential pre-flight step before creating payments when you need to verify the active chain, confirm sufficient funds, or check remaining daily spend caps.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Clarify Intent: Recognize whether the user is inquiring about wallet state or if you need state verification prior to initiating a transaction.\n" +
            "2. Read-Only Safety: This tool is safe and read-only. It remains available even if the signed policy is invalid or missing (payments will be blocked, but status works).\n" +
            "3. Interpret Output: Check `address`, `chainId`, `balance` (if policy disclosure permits), active `sessions`, and 24h spend against policy caps (`perTxCapWei`, `dailyCapWei`).\n" +
            "4. Handle Hidden Fields: If `balance` or spend history is omitted, recognize that this is due to policy disclosure settings (`showBalanceToModel: false`), not a missing account.\n" +
            "5. Pre-Payment Verification: If preparing a payment next, ensure the active `chainId` matches your intended target chain and that the transaction amount will not exceed remaining daily or session limits.",
    },
    async () => {
        const wallet = runtime.wallet;
        if (!wallet)
            return reply({ configured: false, error: runtime.startupError, transport: transportSummary() }, true);
        refreshPolicy();
        const chainId = wallet.chainId;
        try {
            const status = await wallet.status();
            const disclosure = runtime.policy?.policy.disclosure;
            const disclosureHistory = disclosure?.showHistoryToModel ?? false;
            if (disclosure && !disclosure.showBalanceToModel) {
                delete status.balance;
                delete status.balanceNative;
                delete status.balanceEth;
            }

            let ledgerState: Record<string, unknown> = {};
            try {
                const nativeSymbol = wallet.activeNetwork.nativeSymbol;
                const entries = runtime.ledger.entries().filter((entry) => entry.chainId === chainId);
                const tokens = [...new Set(entries.map((entry) => entry.token))];
                const spentNative = runtime.ledger.spentToday(Date.now(), nativeSymbol, chainId).toString();
                ledgerState = disclosureHistory
                    ? {
                          nativeSymbol,
                          spent24hNative: spentNative,
                          ...(nativeSymbol === "ETH" ? { spent24hWei: spentNative } : {}),
                          spent24hByToken: Object.fromEntries(
                              tokens.map((token) => [
                                  token,
                                  runtime.ledger.spentToday(Date.now(), token, chainId).toString(),
                              ]),
                          ),
                          reservedWei: runtime.ledger.reservedTotal().toString(),
                      }
                    : {
                          nativeSymbol,
                          spendDisclosure: "hidden by policy (showHistoryToModel=false)",
                      };
            } catch (error) {
                ledgerState = { ledgerError: error instanceof Error ? error.message : String(error) };
            }

            const now = Date.now();
            const sessions = runtime.policy
                ? runtime.policy.policy.sessions
                      .filter((session) => {
                          const sessionChain = session.chainId ?? runtime.policy?.policy.chains[0] ?? chainId;
                          return (
                              session.revokedAt === undefined &&
                              session.startsAt <= now &&
                              session.expiresAt > now &&
                              sessionChain === chainId
                          );
                      })
                      .map((session) => {
                          const token = session.token ?? "ETH";
                          const sessionChain = session.chainId ?? runtime.policy?.policy.chains[0] ?? chainId;
                          const spent = runtime.ledger.sessionSpent(session.id, session.startsAt, token, sessionChain);
                          const cap = BigInt(session.capWei);
                          return {
                              id: session.id,
                              actions: session.actions,
                              token,
                              chainId: sessionChain,
                              expiresAt: session.expiresAt,
                              ...(disclosureHistory
                                  ? { remainingCapWei: (cap > spent ? cap - spent : 0n).toString() }
                                  : {}),
                          };
                      })
                : [];

            return reply({
                ...status,
                ...addressSummary(wallet.address),
                networks: wallet.listNetworks().map((network) => ({
                    ...network,
                    policyAllowed: runtime.policy?.policy.chains.includes(network.chainId) ?? false,
                })),
                policy: policySummary(),
                sessions,
                ...ledgerState,
                transport: transportSummary(),
            });
        } catch (error) {
            return reply(
                {
                    configured: true,
                    address: wallet.address,
                    error: error instanceof Error ? error.message : String(error),
                    transport: transportSummary(),
                },
                true,
            );
        }
    },
);

server.registerTool(
    "wallet_networks",
    {
        description:
            "List all configured EVM networks, the active chain ID, and whether each chain is permitted by the signed security policy.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger whenever the user asks what networks/blockchains are supported, asks about multi-chain capabilities, or mentions transacting on a different chain (e.g., 'what chains do you support?', 'can we use Sepolia or Arbitrum?', 'switch network').\n" +
            "- ALWAYS call this BEFORE attempting `wallet_switch_network` to verify that the target network exists and has `policyAllowed: true`.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Identify Network Context: Identify which chain the user is interested in or if a pending operation requires a specific network.\n" +
            "2. Inspect Configuration: Check the returned `networks` list for the target network's `chainId` and `name`.\n" +
            "3. Evaluate Policy Allowance: Verify `policyAllowed`. If `true`, you can safely invoke `wallet_switch_network`. If `false` or unlisted, the signed policy forbids transacting on that chain; explain this clearly to the user rather than blindly attempting to switch.\n" +
            "4. Active Chain Comparison: Compare the target chain against `activeChainId` to determine if a network switch is actually required.",
    },
    async () => {
        const wallet = runtime.wallet;
        if (!wallet) return reply({ configured: false, error: runtime.startupError }, true);
        const loaded = refreshPolicy();
        const allowed = new Set(loaded?.policy.chains ?? []);
        try {
            return reply({
                configured: true,
                activeChainId: wallet.chainId,
                connected: wallet.connected,
                policyAvailable: loaded !== undefined,
                policyError: loaded ? undefined : runtime.policyError,
                networks: wallet.listNetworks().map((network) => ({
                    ...network,
                    policyAllowed: allowed.has(network.chainId),
                })),
            });
        } catch (error) {
            return reply(
                {
                    configured: true,
                    activeChainId: wallet.chainId,
                    error: error instanceof Error ? error.message : String(error),
                },
                true,
            );
        }
    },
);

server.registerTool(
    "wallet_token_catalog",
    {
        description:
            "List common ERC-20 tokens (e.g., WETH, USDC, USDT, DAI, WBTC, LINK, WBNB) for a specified chain (or current active chain), including contract addresses, decimal precision, policy inclusion, and per-token spending caps.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger whenever the user asks about token support, wants to send or check an ERC-20 token (e.g., 'can I pay with USDC?', 'send 25 DAI', 'what tokens can I use?'), or before preparing an ERC-20 payment to look up the correct address, decimals, and caps.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Select Chain: Determine the relevant `chainId` (default to the current wallet chain if omitted).\n" +
            "2. Check Token Eligibility: Locate the token by symbol or address. Verify `inPolicy: true` and `enabled: true` (`maxPerTx > 0`).\n" +
            "3. Decimal Precision: Note the `decimals` field (e.g., 6 for USDC, 18 for WETH/DAI) to properly format and validate payment amounts.\n" +
            "4. Handle Disabled Tokens: If the token is not enabled in the policy (`enabled: false`), advise the user that the token must be enabled with non-zero caps in `policy.json` and signed before transfers are permitted.",
        inputSchema: {
            chainId: z
                .number()
                .int()
                .positive()
                .optional()
                .describe(
                    "EVM chain ID to inspect tokens for (e.g., 11155111 for Sepolia, 84532 for Base Sepolia). " +
                        "Thought process: If omitted, defaults to the currently active wallet network chain.",
                ),
        },
    },
    async ({ chainId }) => {
        const wallet = runtime.wallet;
        if (!wallet) return reply({ configured: false, error: runtime.startupError }, true);
        const selectedChain = chainId ?? wallet.chainId;
        const loaded = refreshPolicy();
        const policyTokens = loaded?.policy.tokens.filter((token) => token.chainId === selectedChain) ?? [];

        const merged = new Map<string, Record<string, unknown>>();
        for (const token of tokensForChain(selectedChain)) {
            const match = policyTokens.find((entry) => entry.address.toLowerCase() === token.address.toLowerCase());
            merged.set(token.address.toLowerCase(), {
                symbol: token.symbol,
                address: maybeMask(token.address),
                decimals: token.decimals,
                inPolicy: match !== undefined,
                maxPerTx: match?.maxPerTx,
                maxDaily: match?.maxDaily,
                enabled: match ? BigInt(match.maxPerTx) > 0n : false,
            });
        }
        for (const token of policyTokens) {
            const key = token.address.toLowerCase();
            if (merged.has(key)) continue;
            merged.set(key, {
                symbol: token.symbol,
                address: maybeMask(token.address),
                decimals: token.decimals,
                inPolicy: true,
                maxPerTx: token.maxPerTx,
                maxDaily: token.maxDaily,
                enabled: BigInt(token.maxPerTx) > 0n,
            });
        }

        return reply({
            chainId: selectedChain,
            policyAvailable: loaded !== undefined,
            policyError: loaded ? undefined : runtime.policyError,
            tokens: [...merged.values()],
        });
    },
);

server.registerTool(
    "wallet_switch_network",
    {
        description:
            "Switch the active EVM network to another configured network that is explicitly allowed by the signed security policy.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger when the user asks to switch networks (e.g., 'switch to Sepolia', 'change network to Base Sepolia'), or when a requested transfer must take place on a chain different from the current active chain.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Pre-Switch Check: Ensure the target network is configured and has `policyAllowed: true` (run `wallet_networks` first if uncertain).\n" +
            "2. Identify Target: Provide either `chainId` (preferred for precision) or `name` (case-insensitive).\n" +
            "3. Understand Boundaries: Switching networks does NOT bridge or move funds across chains. It changes the active RPC connection and chain context for future transactions.\n" +
            "4. Post-Switch State: Confirm `status: 'switched'` and note the new `chainId`. Remember that payment drafts created on the previous chain cannot be broadcast on the new chain.",
        inputSchema: {
            chainId: z
                .number()
                .int()
                .positive()
                .optional()
                .describe(
                    "EVM Chain ID to switch to (e.g., 11155111, 84532). " +
                        "Thought process: Verify via wallet_networks that this chain has policyAllowed=true before calling.",
                ),
            name: z
                .string()
                .optional()
                .describe(
                    "Configured network name to switch to (e.g., 'Sepolia', 'Base Sepolia'). " +
                        "Thought process: Case-insensitive match against networks.json entries.",
                ),
        },
    },
    async ({ chainId, name }) => {
        const wallet = runtime.wallet;
        if (!wallet) return reply({ configured: false, error: runtime.startupError }, true);
        if (chainId === undefined && name === undefined) {
            return reply({ status: "failed", message: "Provide chainId or name." }, true);
        }
        // The gate is "known chain OR explicitly configured network": custom
        // networks from /networks are deliberate user configuration.
        if (
            chainId !== undefined &&
            !isKnownChain(chainId) &&
            !wallet.listNetworks().some((network) => network.chainId === chainId)
        ) {
            return reply(
                {
                    status: "denied",
                    reasons: ["unknown_chain"],
                    message: `Chain ${chainId} is neither a known network nor in networks.json; add it there first (e.g. via /networks).`,
                },
                true,
            );
        }

        const loaded = refreshPolicy();
        if (!loaded) {
            return reply(
                {
                    status: "denied",
                    reasons: ["policy_unavailable"],
                    message: runtime.policyError ?? "Signed policy is unavailable; switching is disabled.",
                },
                true,
            );
        }

        let networks: ReturnType<NormalWallet["listNetworks"]>;
        try {
            networks = wallet.listNetworks();
        } catch (error) {
            return reply(
                {
                    status: "failed",
                    reasons: ["networks_invalid"],
                    message: error instanceof Error ? error.message : String(error),
                },
                true,
            );
        }
        const candidate =
            chainId !== undefined
                ? networks.find((network) => network.chainId === chainId)
                : networks.find((network) => network.name.toLowerCase() === name!.trim().toLowerCase());
        if (!candidate) {
            return reply(
                {
                    status: "failed",
                    reasons: ["network_not_found"],
                    message: `Unknown network. Configured: ${networks
                        .map((network) => `${network.name} (${network.chainId})`)
                        .join(", ")}`,
                },
                true,
            );
        }
        if (!loaded.policy.chains.includes(candidate.chainId)) {
            return reply(
                {
                    status: "denied",
                    reasons: ["chain_not_allowed"],
                    message: `Chain ${candidate.chainId} is not in the signed policy. Edit the policy and run /policy sign first.`,
                },
                true,
            );
        }

        try {
            const switched = await wallet.switchNetwork(candidate.chainId);
            safeAudit({
                ...auditBase("network"),
                event: "network_switch",
                network: { chainId: switched.chainId, name: switched.name },
            });
            return reply({
                status: "switched",
                chainId: switched.chainId,
                name: switched.name,
                nativeSymbol: switched.nativeSymbol,
                connected: wallet.connected,
                policyAllowed: true,
            });
        } catch (error) {
            return reply(
                {
                    status: "failed",
                    reasons: ["network_switch_failed"],
                    message: error instanceof Error ? error.message : String(error),
                },
                true,
            );
        }
    },
);

const prepareSchema = {
    to: z
        .string()
        .describe(
            "Recipient EVM address (0x...), ENS name (e.g., 'alice.eth'), or contact name (e.g., 'Alice'). " +
                "Thought process: If using a contact name or alias, resolve it first with resolve_recipient to verify the exact address and prevent ambiguity.",
        ),
    amount: z
        .string()
        .describe(
            "Decimal payment amount as a string (e.g., '0.05' or with token suffix '20 USDC'). " +
                "Thought process: Check wallet_status and wallet_token_catalog to ensure the amount does not exceed per-transaction or daily spending caps.",
        ),
    token: z
        .string()
        .optional()
        .describe(
            "Token symbol (e.g., 'ETH', 'USDC', 'DAI') or ERC-20 contract address. Required unless amount already " +
                "includes the token suffix (e.g., '20 USDC'). There is no default: with neither, the wallet returns " +
                "needs_clarification. If the user did not say which token, ask them; never assume ETH.",
        ),
    kind: z
        .enum(["transfer_eth", "transfer_erc20"])
        .optional()
        .describe("Payment kind: 'transfer_eth' or 'transfer_erc20'. Optional; automatically inferred from the token."),
    chainId: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
            "Expected active chain ID (e.g., 11155111). " +
                "Thought process: Must match the currently active network. If a different chain is needed, call wallet_switch_network first.",
        ),
    sessionId: z
        .string()
        .optional()
        .describe("Live session ID for unattended spend within pre-approved session policy caps. Optional."),
    memo: z
        .string()
        .max(200)
        // One line: the approval card turns each line into a row, so a newline
        // would let model text pose as a wallet-verified field.
        .regex(/^[^\x00-\x1f\x7f-\x9f\u2028\u2029]*$/, "memo must be a single line of text")
        .optional()
        .describe(
            "Audit memo (up to 200 chars). Displayed to the user during confirmation; never enters on-chain calldata.",
        ),
    waitForFinal: z
        .boolean()
        .optional()
        .describe(
            "Default true: the call stays open until the user approves or declines in Pi and the payment is broadcast, " +
                "then returns the terminal draft status. Set false only to get the draft id immediately and poll draft_status.",
        ),
};

server.registerTool(
    "prepare_payment",
    {
        description:
            "Prepare a public EVM payment (native ETH or ERC-20), evaluate policy limits, and initiate an asynchronous payment draft requiring user confirmation (or auto-approving inside a live session). " +
            "By default the call waits for the user's decision and returns the final status (`sent`, `declined`, `failed`, `expired`); report it directly and never ask the user whether they approved.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger whenever the user wants to make a public payment, send funds, tip someone, or pay an invoice (e.g., 'pay Alice 5 USDC', 'send 0.05 ETH to 0x123...', 'transfer 10 DAI').\n" +
            "- For private/shielded transfers, use `private_transfer` instead.\n\n" +
            "This is the public route only: it pays 0x addresses and ENS names from the public 0x balance. A 0zk recipient is refused; " +
            "pay it with `shield` (from public funds) or `private_transfer` (from shielded funds). Shielded funds to a 0x go through `unshield`.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Verify Privacy Intent: Confirm the user wants a standard public payment. If they asked for privacy or zero-knowledge, route to `shield` or `private_transfer`.\n" +
            "2. Recipient Resolution: If the recipient is a name or alias, call `resolve_recipient` first to resolve the unambiguous address.\n" +
            "3. Chain & Limit Check: Check `wallet_status` to ensure active chain matches target chain and amount satisfies per-transaction and daily limits.\n" +
            "4. Initiate Draft: Call `prepare_payment`. It waits for the user's decision by default (unless `waitForFinal: false`).\n" +
            "5. Mandatory Polling & Handling:\n" +
            "   - The call stays open through approval and broadcast and returns the terminal draft status directly: tell the user it is done (with the tx hash) or declined in the same reply.\n" +
            "   - If `needs_clarification`: Stop, present the options to the user, and ask for clarification.\n" +
            "   - If still `pending_approval` (only with `waitForFinal: false` or a very slow decision): poll `draft_status` with the returned `id` until a terminal state (`sent`, `declined`, `failed`, `expired`); do not ask the user whether they approved.\n" +
            "   - If `sent`: Report the broadcast transaction hash to the user.\n" +
            "   - If `denied`: Clearly explain the policy denial reasons.",
        inputSchema: prepareSchema,
    },
    async (args) => handlePreparePayment(args),
);

server.registerTool(
    "prepare_transfer",
    {
        description:
            "Legacy ETH-only alias for prepare_payment on the active network. Rejects requests if chainId does not match the active network.\n\n" +
            "WHEN TO USE:\n" +
            "- Legacy use only. Prefer `prepare_payment` which handles both ETH and ERC-20 tokens.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Favor `prepare_payment`: Only use this tool if specifically maintaining legacy compatibility.\n" +
            "2. Validate Inputs: Ensure amount is a decimal string in ETH and recipient is a valid 0x address.\n" +
            "3. Queue & Poll Draft: Payment approvals are automatically queued so the agent does not need to repeat requests unless specified. Like `prepare_payment`, this returns a draft ID; follow up by polling `draft_status` or `transfer_status` until completion.",
        inputSchema: {
            amount: z.string().describe("ETH amount as a decimal string (e.g., '0.05')."),
            recipient: z.string().describe("Recipient EVM 0x address."),
            chainId: z.number().int().positive().optional().describe("Expected active chain ID."),
        },
    },
    async ({ amount, recipient, chainId }) => handlePreparePayment({ to: recipient, amount, token: "ETH", chainId }),
);

registerShieldedTools(server);
registerAgentTools(server);

server.registerTool(
    "resolve_recipient",
    {
        description:
            "Resolve a recipient name, alias, ENS handle, or raw address against the local contact book and on-chain ENS resolver. Returns candidate addresses and security warnings.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger whenever a recipient is referred to informally, by name, by nickname, or by ENS domain (e.g., 'send to Alice', 'who is Bob?', 'check vitalik.eth') BEFORE creating a payment draft.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Pre-Payment Verification: Always resolve informal recipient identifiers through this tool before calling `prepare_payment` or `private_transfer`.\n" +
            "2. Review Resolution: Check `address` and `source` (contact book, ENS).\n" +
            "3. Handle Ambiguity: If `needsClarification` is true or multiple candidates are returned, ask the user to clarify which address/contact they intend to use. Never guess an address.\n" +
            "4. Safety Boundaries: This tool is strictly read-only and never authorizes or moves funds.",
        inputSchema: {
            input: z
                .string()
                .describe(
                    "Recipient identifier to resolve: contact name, alias, ENS domain, raw 0x address, or 0zk address (e.g., 'Alice', 'bob.eth', '0x123...', '0zk1...'). " +
                        "Thought process: Call this first whenever an informal or named recipient is mentioned.",
                ),
            kind: z
                .enum(["public", "private"])
                .optional()
                .describe(
                    "Which address the send needs: 'public' (0x: prepare_transfer, unshield) or 'private' (0zk: private_transfer, shield to someone). " +
                        "Set it when you know the route, so a contact saved with only the other kind is reported instead of matched.",
                ),
        },
    },
    async ({ input, kind }) => {
        let contacts;
        try {
            contacts = loadContacts(runtime.config.contactbookFile);
        } catch (error) {
            return reply({ error: error instanceof Error ? error.message : String(error) }, true);
        }
        const resolution = await resolveRecipient(input, {
            contacts,
            chainId: runtime.wallet?.chainId ?? runtime.config.chainId,
            resolveEns: runtime.wallet?.resolveName.bind(runtime.wallet),
            ensPins: fileEnsPins(join(runtime.config.walletDir, "ens-pins.json")),
            ...(kind ? { addressKind: kind === "private" ? ("railgun" as const) : ("evm" as const) } : {}),
        });
        return reply({
            ...resolution,
            address: maybeMask(resolution.address),
            candidates: resolution.candidates.map((candidate) => ({
                ...candidate,
                address: maybeMask(candidate.address),
            })),
        });
    },
);

server.registerTool(
    "list_contacts",
    {
        description:
            "List all saved contacts from the local contact book, including names, masked/unmasked addresses, chain scopes, and aliases.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger whenever the user asks who is in their address book, requests a list of saved contacts, or asks who they can send funds to (e.g., 'list my contacts', 'who can I pay?').\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Discovery: Call this to retrieve known contacts, their aliases, and their supported chains (e.g., `eip155:11155111`).\n" +
            "2. Safety: This tool is read-only. Personal free-form notes are never returned for privacy protection.",
    },
    async () => {
        let contacts;
        try {
            contacts = loadContacts(runtime.config.contactbookFile);
        } catch (error) {
            return reply({ error: error instanceof Error ? error.message : String(error) }, true);
        }
        const sorted = [...contacts].sort((a, b) => a.name.localeCompare(b.name));
        return reply({
            count: sorted.length,
            contacts: sorted.map((contact) => ({
                id: contact.id,
                name: contact.name,
                address: maybeMask(contact.address),
                // private 0zk contacts take private_transfer (or shield); public ones take prepare_payment (or unshield).
                addressKind: contact.address.startsWith("0zk1") ? "private 0zk" : "public 0x",
                chain: contact.chain,
                aliases: contact.aliases,
                updatedAt: contact.updatedAt,
            })),
        });
    },
);

async function draftStatus({ id }: { id: string }) {
    // This is the draft id the model already holds, not a history surface.
    // Aggregate spend/history is gated by showHistoryToModel in wallet_status.
    const draft = settleDraft(id);
    if (!draft) {
        return reply(
            {
                status: "failed",
                message:
                    "Unknown public draft id. Shield, private transfer, unshield and private swap drafts " +
                    "are checked with private_draft_status.",
            },
            true,
        );
    }
    return reply(serializeDraft(draft));
}

server.registerTool(
    "draft_status",
    {
        description:
            "Poll the current status of a public payment draft initiated by prepare_payment (or prepare_transfer) until it reaches a terminal state.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger immediately after calling `prepare_payment` if the status is `pending_approval`.\n" +
            "- Also use whenever the user inquires about the status or outcome of a recent transaction (e.g., 'did the payment go through?', 'what happened to my draft?').\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Draft Tracking: Pass the exact draft `id` returned from `prepare_payment`. Payment approvals are automatically queued so the agent does not need to repeat requests unless specified.\n" +
            "2. Polling Lifecycle: Poll this tool while status remains `pending_approval`. The user must confirm or reject the prompt in their terminal/window.\n" +
            "3. Terminal State Handling:\n" +
            "   - `sent`: Transaction broadcast successfully! Share the txHash with the user.\n" +
            "   - `declined`: User rejected the transaction in the confirmation prompt. Acknowledge and stop.\n" +
            "   - `failed` / `expired` / `denied`: Inform the user of the specific failure or expiration reason.\n" +
            "4. Boundaries: Status checking does not re-trigger approvals or modify transaction state.",
        inputSchema: {
            id: z
                .string()
                .describe(
                    "The unique draft ID returned by prepare_payment. " +
                        "Thought process: Poll this ID until reaching a terminal status (sent, declined, failed, expired, denied).",
                ),
        },
    },
    async (args) => draftStatus(args),
);

server.registerTool(
    "transfer_status",
    {
        description:
            "Backward-compatible alias for draft_status. Polls the real-time status of a payment draft.\n\n" +
            "WHEN TO USE:\n" +
            "- Use when polling payment drafts created via legacy endpoints or as an alias for `draft_status`.\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Same cognitive workflow as `draft_status`: Poll using draft `id` until status is terminal (`sent`, `declined`, `failed`, `expired`).",
        inputSchema: {
            id: z.string().describe("Draft ID to poll. " + "Thought process: Poll until reaching a terminal status."),
        },
    },
    async (args) => draftStatus(args),
);

server.registerTool(
    "wallet_disclosure",
    {
        description:
            "Audit privacy and data exposure for recent payment drafts: inspect what information the model saw, what the RPC node saw, and what was published on-chain.\n\n" +
            "WHEN TO USE:\n" +
            "- Trigger when the user asks about transaction privacy, data leaks, or requests an audit of what details were disclosed (e.g., 'what did the RPC see?', 'audit my last payment', 'did my IP leak?').\n\n" +
            "AGENT THOUGHT PROCESS:\n" +
            "1. Policy Check: Note that this tool respects `disclosure.showHistoryToModel` from the signed policy. If disabled, it will inform you that history disclosure is restricted.\n" +
            "2. Audit Comparison: Compare what metadata reached the RPC provider vs what was broadcast on-chain vs what was visible to the model.\n" +
            "3. User Communication: Provide a transparent summary to reassure the user regarding privacy boundaries and metadata protections.",
        inputSchema: {
            limit: z
                .number()
                .int()
                .min(1)
                .max(20)
                .optional()
                .describe(
                    "Maximum number of recent drafts to audit (1 to 20, defaults to 5). " +
                        "Thought process: Adjust limit based on how many recent transactions the user wants to audit.",
                ),
        },
    },
    async ({ limit }) => {
        const loaded = refreshPolicy();
        if (!loaded) return reply({ error: runtime.policyError ?? "policy unavailable" }, true);
        if (!loaded.policy.disclosure.showHistoryToModel) {
            return reply({
                enabled: false,
                count: drafts.size,
                note: "History disclosure is disabled by the signed policy.",
            });
        }
        const recent = [...drafts.values()]
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, limit ?? 5)
            .map((draft) => ({
                id: draft.id,
                status: draft.status,
                createdAt: draft.createdAt,
                model: draft.disclosure.model,
                rpc: draft.disclosure.rpc,
                chain: draft.disclosure.chain,
                remote: draft.disclosure.remote,
            }));
        return reply({ enabled: true, drafts: recent });
    },
);

console.error(
    runtime.wallet
        ? `[pi-wallet-mcp] ${runtime.wallet.address} on ${runtime.wallet.activeNetwork.name} (chain ${runtime.wallet.chainId}) via ${redactRpcUrl(runtime.wallet.activeNetwork.rpcUrl)}`
        : `[pi-wallet-mcp] wallet unavailable: ${runtime.startupError}`,
);
console.error(
    runtime.policy
        ? `[pi-wallet-mcp] policy ${runtime.policy.hash.slice(0, 12)}… loaded from ${runtime.policy.path}`
        : `[pi-wallet-mcp] policy unavailable: ${runtime.policyError}`,
);

const transport = new StdioServerTransport();
setPrivateWalletConnection(server.server);
// Pi's extension asks for the read-only status endpoint over this private
// connection; the stdio pipe is the attestation, so this works on every
// platform and never exposes anything `wallet_status` does not.
onStatusSourceRequest(server.server, currentTuiStatusSource);
const stopTuiStatus = startTuiStatus();
// Stop the Railgun engine cleanly (LevelDB, Waku) when the host disconnects.
let closing = false;
const shutdown = () => {
    if (closing) return;
    closing = true;
    stopTuiStatus();
    void stopShielded().finally(() => process.exit(0));
};
transport.onclose = shutdown;
process.stdin.once("end", shutdown);
await server.connect(transport);
