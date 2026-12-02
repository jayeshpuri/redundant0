/**
 * Pi-side approval bridge. The MCP server cannot reach Pi's TUI directly, so it
 * writes a request to a local token-protected socket. This extension shows the
 * same modal Deny/Allow prompt used by /policy and never returns a link or key.
 * POST /password shows the masked wallet-password card when the wallet signs
 * and returns what the user typed to the wallet process only (the password
 * the user chose; it is never stored, and the model never sees this card).
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { requestPermission, type PermissionHost } from "../contactbook/src/index.ts";
import { confirmAndSignPolicy } from "../../policy-ui.ts";
import {
    approvalBridgeFile,
    hasBridgeToken,
    isLocalBridgeRequest,
    isWalletStatusSource,
    type WalletStatusSource,
} from "./src/bridge.ts";
import { isKnownChain, isMainnetChain, MAINNET_WARNING } from "./src/chains.ts";
import { revealInvisible } from "./src/mcp/agent/display.ts";
import type { ApprovalRequest } from "./src/mcp/approval.ts";
import { loadConfig } from "./src/mcp/config.ts";
import { loadNetworks } from "./src/mcp/networks.ts";
import {
    applyPolicyUpdate,
    validPolicyUpdateRequest,
    type PolicyUpdateRequest,
    type PolicyUpdateResult,
} from "./src/mcp/policy-update.ts";
import { loadPolicy, PolicyError } from "./src/mcp/policy.ts";
import { askPassword, validPasswordCard, type PasswordCard } from "./password-prompt.ts";

const MAX_BODY = 32_768;
/**
 * Minimum time between two prompts being shown, so one keypress cannot answer both.
 * Requests are queued behind it, never refused: there is no per-minute cap.
 */
const MIN_PROMPT_GAP_MS = 3_000;

export default function walletApprovalBridge(
    pi: ExtensionAPI,
    onStatusSource?: (source: WalletStatusSource) => void,
): void {
    let server: Server | undefined;
    let bridgeFile: string | undefined;
    let uiContext!: PermissionHost;
    let queue: Promise<unknown> = Promise.resolve();
    let lastPromptAt = 0;

    const close = () => {
        server?.closeAllConnections?.();
        server?.close();
        server = undefined;
        if (bridgeFile) {
            rmSync(bridgeFile, { force: true });
            bridgeFile = undefined;
        }
    };

    const ask = (request: ApprovalRequest): Promise<boolean> => {
        // Back-to-back requests (e.g. "send 20 USDC to Alice" then "shield 100 USDC")
        // wait out the gap instead of being rejected, so a quick click on the first
        // prompt cannot silently decline the second one.
        const result = queue.then(async () => {
            const wait = lastPromptAt + MIN_PROMPT_GAP_MS - Date.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            lastPromptAt = Date.now();
            return requestPermission(uiContext, {
                title: titleFor(request),
                description: descriptionFor(request),
                details: detailsFor(request),
                payment:
                    request.kind === "agent_action"
                        ? undefined
                        : {
                              amount: `${request.amount} ${printable(request.tokenSymbol, 16)}`,
                              recipient: printable(request.contactName, 120),
                              address: printable(request.recipient, 200),
                              checkAddress: Boolean(request.recipientSource),
                          },
                approvalReasons: request.policyReasons.map(approvalReason),
            });
        });
        queue = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    };

    // A policy-update card shares the queue: it can never overlap an approval
    // or a password card, and one keypress cannot answer two prompts.
    const askUpdate = (request: PolicyUpdateRequest): Promise<PolicyUpdateResult> => {
        const result = queue.then(async () => {
            const wait = lastPromptAt + MIN_PROMPT_GAP_MS - Date.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            lastPromptAt = Date.now();
            return signPolicyUpdate(uiContext, request);
        });
        queue = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    };

    // Same queue as approvals: a password card never overlaps an approval card.
    const askPass = (card: PasswordCard): Promise<string | undefined> => {
        const result = queue.then(async () => {
            const wait = lastPromptAt + MIN_PROMPT_GAP_MS - Date.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            const password = await askPassword(uiContext, card);
            lastPromptAt = Date.now();
            return password;
        });
        queue = result.then(
            () => undefined,
            () => undefined,
        );
        return result;
    };

    pi.on("session_start", async (_event, ctx) => {
        uiContext = ctx;
        close();

        const token = randomBytes(32).toString("hex");
        bridgeFile = approvalBridgeFile();
        mkdirSync(dirname(bridgeFile), { recursive: true, mode: 0o700 });

        server = createServer((req, res) => {
            void handle(req, res, token, ask, onStatusSource, askPass, askUpdate);
        });
        await new Promise<void>((resolve, reject) => {
            server!.once("error", reject);
            server!.listen(0, "127.0.0.1", () => resolve());
        });
        const address = server.address() as AddressInfo;
        writeFileSync(
            bridgeFile,
            JSON.stringify({
                url: `http://127.0.0.1:${address.port}`,
                token,
                pid: process.pid,
            }),
            { mode: 0o600 },
        );
    });

    pi.on("session_shutdown", async () => {
        close();
    });
}

async function handle(
    req: IncomingMessage,
    res: ServerResponse,
    token: string,
    ask: (request: ApprovalRequest) => Promise<boolean>,
    registerStatusSource?: (source: WalletStatusSource) => void,
    askPass?: (card: PasswordCard) => Promise<string | undefined>,
    askUpdate?: (request: PolicyUpdateRequest) => Promise<PolicyUpdateResult>,
): Promise<void> {
    const send = (status: number, body: unknown) => {
        res.writeHead(status, {
            "content-type": "application/json",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
        });
        res.end(JSON.stringify(body));
    };

    if (
        req.method !== "POST" ||
        (req.url !== "/approve" &&
            req.url !== "/wallet-status-source" &&
            req.url !== "/password" &&
            req.url !== "/policy-update")
    ) {
        return send(404, { error: "not found" });
    }
    if (!isLocalBridgeRequest(req)) {
        return send(421, { error: "bad host" });
    }
    if (!hasBridgeToken(req, token)) {
        return send(401, { error: "unauthorised" });
    }

    let body = "";
    try {
        for await (const chunk of req) {
            body += chunk;
            if (body.length > MAX_BODY) {
                req.destroy();
                return send(413, { error: "request too large" });
            }
        }
    } catch {
        return send(400, { error: "unreadable body" });
    }

    if (req.url === "/wallet-status-source") {
        if (!registerStatusSource) return send(404, { error: "not found" });
        const match = /^(\d{1,10}) (\d{1,5}) ([a-f0-9]{64})$/.exec(body);
        const pid = Number(match?.[1]);
        const port = Number(match?.[2]);
        if (!match || port < 1 || port > 65535) return send(400, { error: "invalid status source" });
        if (!isWalletStatusSource(req, pid, port)) return send(403, { error: "untrusted status source" });
        registerStatusSource({ port, token: match[3] });
        return send(200, { ok: true });
    }

    if (req.url === "/password") {
        if (!askPass) return send(404, { error: "not found" });
        let card: PasswordCard;
        try {
            card = JSON.parse(body) as PasswordCard;
        } catch {
            return send(400, { error: "invalid JSON" });
        }
        if (!validPasswordCard(card)) return send(400, { error: "invalid password request" });
        try {
            const password = await askPass({ title: card.title, lines: card.lines, error: card.error });
            return send(200, password === undefined ? { cancelled: true } : { password });
        } catch (error) {
            return send(500, { error: error instanceof Error ? error.message : String(error) });
        }
    }

    if (req.url === "/policy-update") {
        if (!askUpdate) return send(404, { error: "not found" });
        let update: PolicyUpdateRequest;
        try {
            update = JSON.parse(body) as PolicyUpdateRequest;
            if (!validPolicyUpdateRequest(update)) return send(400, { error: "invalid policy update request" });
        } catch {
            return send(400, { error: "invalid JSON" });
        }
        try {
            const result = await askUpdate(update);
            return send(200, result);
        } catch (error) {
            return send(500, { error: error instanceof Error ? error.message : String(error) });
        }
    }

    let request: ApprovalRequest;
    try {
        request = JSON.parse(body) as ApprovalRequest;
        if (!valid(request)) return send(400, { error: "invalid approval request" });
    } catch {
        return send(400, { error: "invalid JSON" });
    }

    try {
        const allowed = await ask(request);
        send(200, { allowed, reason: allowed ? "approved" : "denied" });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        send(500, { error: message });
    }
}

/**
 * Apply a denial's proposed changes to the policy as it is signed *now* (not
 * the copy the wallet saw when it prepared the payment), show one diff card,
 * and sign only if the human allows. Unknown chains are refused here: the
 * policy loader would reject them on the next payment anyway.
 */
export async function signPolicyUpdate(ctx: PermissionHost, request: PolicyUpdateRequest): Promise<PolicyUpdateResult> {
    const ui = ctx?.ui;
    if (!ctx || ctx.mode !== "tui" || !ctx.hasUI) {
        return { applied: false, reason: "No interactive UI to confirm the policy." };
    }

    const config = loadConfig();
    let current;
    try {
        current = loadPolicy(config);
    } catch (error) {
        return {
            applied: false,
            reason: error instanceof PolicyError ? `${error.code}: ${error.message}` : String(error),
        };
    }
    const configured = new Set(loadNetworks(config).networks.map((network) => network.chainId));
    const allowChain = (chainId: number) => isKnownChain(chainId) || configured.has(chainId);

    let next;
    try {
        next = applyPolicyUpdate(current.policy, request.changes, allowChain);
    } catch (error) {
        return { applied: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!next.changed) return { applied: false, reason: "no_change" };

    const result = await confirmAndSignPolicy(ctx, {
        config,
        current: current.policy,
        next: next.policy,
        title: "Update the signed wallet policy?",
        description: "Allow this action by widening your policy?",
        context: [
            `Request: ${printable(request.action.amount, 48)} ${printable(request.action.tokenSymbol, 16)} to ${printable(request.action.recipient, 200)}`,
            `Network: ${printable(request.action.networkName, 80)} (eip155:${request.action.chainId})`,
            `Why blocked: ${request.reasons.map((reason) => approvalReason(reason)).join("; ")}`,
            `Signed policy: ${current.hash.slice(0, 16)}…`,
        ],
    });
    if (result.applied) {
        ui?.notify?.(`Policy updated and signed · ${result.hash?.slice(0, 16)}…`, "info");
    } else if (result.reason === "declined") {
        ui?.notify?.("Policy update declined; the action stays blocked.", "warning");
    }
    return result;
}

/** Exported for tests: the bridge's request validation. */
export function validApprovalRequest(value: unknown): value is ApprovalRequest {
    return valid(value);
}

function valid(value: unknown): value is ApprovalRequest {
    if (!value || typeof value !== "object") return false;
    const v = value as Partial<ApprovalRequest>;
    const text = (item: unknown, max: number) => typeof item === "string" && item.length <= max;
    const optionalText = (item: unknown, max: number) => item === undefined || text(item, max);
    const list = (item: unknown) => Array.isArray(item) && item.length <= 20 && item.every((entry) => text(entry, 300));
    const actionOk =
        v.kind === "agent_action"
            ? text(v.actionTitle, 80) &&
              (v.actionTitle?.length ?? 0) > 0 &&
              Array.isArray(v.actionLines) &&
              v.actionLines.length <= 30 &&
              v.actionLines.every((line) => text(line, 300))
            : v.actionTitle === undefined && v.actionLines === undefined;
    return (
        actionOk &&
        (v.kind === "transfer_eth" || v.kind === "transfer_erc20" || v.kind === "agent_action") &&
        text(v.amount, 48) &&
        /^\d+(?:\.\d{1,18})?$/.test(v.amount ?? "") &&
        text(v.tokenSymbol, 16) &&
        (v.tokenSymbol?.length ?? 0) > 0 &&
        // Railgun 0zk addresses are ~127 chars; a tighter cap silently declined every shield.
        text(v.recipient, 200) &&
        text(v.contactName, 120) &&
        text(v.networkName, 80) &&
        text(v.payloadHash, 128) &&
        optionalText(v.memo, 500) &&
        optionalText(v.simulation, 300) &&
        typeof v.chainId === "number" &&
        Number.isSafeInteger(v.chainId) &&
        optionalText(v.recipientSource, 40) &&
        list(v.policyReasons) &&
        list(v.warnings)
    );
}

function titleFor(request: ApprovalRequest): string {
    if (request.kind === "agent_action") return printable(request.actionTitle ?? "Confirm wallet action", 80);
    return request.kind === "transfer_eth" ? "Confirm ETH transfer" : "Confirm token transfer";
}

/**
 * One display line of untrusted text. The card splits details on newlines and
 * treats each "Key: value" line as a row, so line breaks (C0/C1 controls,
 * U+2028/2029) become spaces, and bidi/zero-width characters are shown as
 * escapes so text cannot look different from what it is.
 */
export function printable(value: string, max: number): string {
    return revealInvisible(value.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ")).slice(0, max);
}

const APPROVAL_REASONS = new Map([
    ["above_auto_approve", "This payment exceeds your auto-approval limit."],
    ["human_approval_required", "Your wallet policy requires you to approve this payment."],
    ["recipient_requires_review", "Your wallet policy requires you to review this recipient."],
    ["recipient_requires_window", "Your wallet policy requires you to review this recipient."],
    ["public_onchain_data", "This action exposes transaction details on-chain."],
    ["account_code_change_requires_approval", "This action changes the code assigned to your wallet account."],
    ["delegation_grants_spending", "This action grants another account permission to spend."],
    ["mode_change_requires_approval", "This action changes the wallet's trading mode."],
    ["egress_requires_approval", "The agent wants the wallet to send a request to a website."],
]);

function approvalReason(reason: string): string {
    return APPROVAL_REASONS.get(reason) ?? printable(reason, 300).replaceAll("_", " ");
}

function descriptionFor(request: ApprovalRequest): string {
    if (request.kind === "agent_action") {
        return request.amount !== "0"
            ? `${printable(request.amount, 40)} ${printable(request.tokenSymbol, 16)} with ${printable(request.contactName, 120)}`
            : printable(request.contactName, 120);
    }
    return `${printable(request.amount, 40)} ${printable(request.tokenSymbol, 16)} to ${printable(request.contactName, 120)}`;
}

/**
 * The approval card's details, one "Key: value" per line. Warnings come
 * first so nothing (a long action list or simulation) can push them out of
 * view; the card parses line by line and shows every caveat line.
 */
export function detailsFor(request: ApprovalRequest): string {
    const warnings = request.warnings.length ? `Warnings: ${request.warnings.join("; ")}` : "";
    // Real funds must never look like a quiet default: mainnet cards lead with it.
    const mainnet = isMainnetChain(request.chainId) ? MAINNET_WARNING : "";
    if (request.kind === "agent_action") {
        return [
            warnings,
            mainnet,
            ...(request.actionLines ?? []).map((line) => printable(line, 300)),
            `Network: ${printable(request.networkName, 80)} (eip155:${request.chainId})`,
            request.feeEth !== "0" ? `Gas, at most: ${request.feeEth} ${request.feeSymbol}` : "",
            request.simulation ? `Simulation: ${request.simulation}` : "",
            `Approval code: ${request.payloadHash}`,
            "",
            "The model cannot approve this. Deny on Esc or close.",
        ]
            .filter(Boolean)
            .join("\n");
    }
    return [
        warnings,
        mainnet,
        request.tokenAddress ? `Token contract: ${request.tokenAddress}` : "",
        request.calldataSummary ? `Call: ${printable(request.calldataSummary, 300)}` : "",
        `Network: ${printable(request.networkName, 80)} (eip155:${request.chainId})`,
        `Gas, at most: ${request.feeEth} ${request.feeSymbol}`,
        request.tokenFee ? `Token fee, at most: ${request.tokenFee}` : "",
        request.simulation ? `Simulation: ${request.simulation}` : "",
        `Approval code: ${request.payloadHash}`,
        request.memo ? `Memo from the agent (unverified, stays local): ${printable(request.memo, 200)}` : "",
        "",
        "The model cannot approve this. Deny on Esc or close.",
    ]
        .filter(Boolean)
        .join("\n");
}
