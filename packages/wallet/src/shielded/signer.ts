import { randomBytes } from "node:crypto";
import type { SignerConfig } from "./config.ts";
import { approvalHash, isAddress, recipientKindError, type DraftInput, type ResolvedDraft } from "./intent.ts";
import type { Keystore } from "./keystore.ts";
import { DEFAULT_POLICY, SHIELDED_POLICY_HOW_TO, type Policy, type PolicyEngine } from "./policy.ts";
import type { Store } from "./store.ts";
import { rpcNodeError } from "../rpc-error.ts";
import { assertTestnetChain } from "../testnet.ts";
import { installedRpcRoute, verifySigningRoute, type TransportStatus } from "./tor.ts";
import { findToken, formatAmount, parseAmount, policySymbolFor, swapRouterFor } from "./tokens.ts";
import {
    BroadcasterRefusedError,
    NoBroadcasterError,
    PoiInvalidError,
    type Balance,
    type WalletBackend,
    type WalletInfo,
} from "./wallet/backend.ts";

/** A broadcaster refusal (nothing sent) is retried with the next broadcaster, up to this many tries in all. */
const MAX_BROADCASTER_ATTEMPTS = 3;

/**
 * Lifecycle: pending_approval -> generating_proof -> sending -> submitted ->
 * confirmed. `submitted` means broadcast but no receipt yet (it stays there if
 * the receipt wait times out). A reverted receipt ends in `failed`.
 * `sent` only appears in records written by older versions.
 */
export type DraftStatus =
    | "pending_approval"
    | "approved"
    | "generating_proof"
    | "sending"
    | "submitted"
    | "confirmed"
    | "sent"
    | "denied"
    | "declined"
    | "expired"
    | "failed"
    | "needs_clarification";

/** Broadcast happened (the payment may still be awaiting its receipt). */
export function isBroadcast(status: DraftStatus | string): boolean {
    return status === "submitted" || status === "confirmed" || status === "sent";
}

/** What the MCP server (and so the model) gets back. Never keys, never the approval token. */
export interface DraftReply {
    id?: string;
    status: DraftStatus;
    message: string;
    rules?: string[];
    options?: string[]; // for needs_clarification
    txHash?: string;
    /** 0..1 while the ZK proof is generated. */
    proofProgress?: number;
    via?: "broadcaster" | "public_wallet";
    blockNumber?: number;
}

interface DraftRecord {
    draft: ResolvedDraft;
    hash: string;
    status: DraftStatus;
    rules: string[];
    txHash?: string;
    proofProgress?: number;
    via?: "broadcaster" | "public_wallet";
    blockNumber?: number;
    /** Human-readable reason for a failed draft, when the rule alone is not enough (e.g. no broadcaster). */
    failureMessage?: string;
}

export class Signer {
    private wallet: WalletInfo | null = null;
    onApprovalNeeded: (id: string) => void = () => {};
    /** Fail closed before a draft when the private transport is gone. */
    onBeforePropose: () => Promise<void> = async () => {};
    onTransportChecked: (status: TransportStatus) => void = () => {};

    private readonly cfg: SignerConfig;
    private readonly store: Store;
    private readonly keys: Keystore;
    private readonly policy: PolicyEngine;
    private readonly backend: WalletBackend;

    private readonly route: typeof installedRpcRoute;

    constructor(
        cfg: SignerConfig,
        store: Store,
        keys: Keystore,
        policy: PolicyEngine,
        backend: WalletBackend,
        route: typeof installedRpcRoute = installedRpcRoute,
    ) {
        assertTestnetChain(cfg.chainId, "shielded signer");
        this.route = route;
        this.cfg = cfg;
        this.store = store;
        this.keys = keys;
        this.policy = policy;
        this.backend = backend;
        keys.onLock = () => {
            this.wallet = null;
        };
    }

    // ---------- wallet lifecycle (called ONLY from the signer window) ----------

    hasWallet() {
        return this.store.getMeta("walletId") !== undefined;
    }
    isUnlocked() {
        return this.keys.isUnlocked() && this.wallet !== null;
    }
    walletInfo() {
        return this.wallet;
    }

    async createWallet(passphrase: string): Promise<{ mnemonic: string; info: WalletInfo }> {
        this.keys.setup(passphrase);
        const { mnemonic, ...info } = await this.backend.createWallet(this.keys.encryptionKeyHex());
        this.afterWallet(info);
        return { mnemonic, info }; // shown ONCE in the signer window, never logged, never sent to the MCP side
    }

    async importWallet(passphrase: string, mnemonic: string, creationBlock?: number): Promise<WalletInfo> {
        this.keys.setup(passphrase);
        const info = await this.backend.importWallet(
            this.keys.encryptionKeyHex(),
            mnemonic.trim().toLowerCase(),
            creationBlock,
        );
        this.afterWallet(info);
        return info;
    }

    async unlock(passphrase: string) {
        this.keys.unlock(passphrase);
        this.wallet = await this.backend.loadWallet(this.keys.encryptionKeyHex(), this.store.getMeta("walletId")!);
        this.store.setMeta("publicAddress", this.wallet.publicAddress);
        this.store.setMeta("railgunAddress", this.wallet.railgunAddress);
        if (this.policy.upgradeLegacyDefault())
            console.error("[signer] private-wallet limits upgraded from the old built-in defaults");
    }

    /** True when `passphrase` is this signer's passphrase. Does not unlock or lock. */
    verifyPassphrase(passphrase: string): boolean {
        return this.keys.verify(passphrase);
    }

    /** Public 0x of the shielded wallet (not secret); readable while locked. */
    publicAddress(): string | undefined {
        return this.store.getMeta("publicAddress");
    }

    /** Private 0zk receive address (not secret, like an account number); readable while locked. */
    railgunAddress(): string | undefined {
        return this.wallet?.railgunAddress ?? this.store.getMeta("railgunAddress");
    }

    lock() {
        this.keys.lock();
    }

    /**
     * How this signer reaches its RPC, for the disclosure lines. "tor" only when
     * Tor routing is actually installed in this process: the mock backend
     * and break-glass never get Tor, so they must never be described as Tor.
     */
    private rpcTransport(): RpcTransport {
        const route = this.route();
        return route === "direct" && this.cfg.torBreakglass ? "breakglass" : route;
    }

    private async verifyBeforeSign(): Promise<void> {
        if (this.backend.offline !== true) this.onTransportChecked(await verifySigningRoute(this.cfg));
    }

    async balances(): Promise<Balance[]> {
        if (!this.wallet) throw new Error("wallet locked");
        return this.backend.balances(this.wallet.walletId, this.keys.encryptionKeyHex());
    }

    async exportMnemonic(): Promise<string> {
        if (!this.wallet) throw new Error("wallet locked");
        return this.backend.exportMnemonic(this.wallet.walletId, this.keys.encryptionKeyHex());
    }

    auditTail(limit = 20) {
        return this.store.recentAudit(limit);
    }
    recentDrafts(limit = 20) {
        return this.store.listDrafts(limit);
    }

    setPolicy(p: Policy) {
        this.policy.save(p);
    }
    getPolicy(): Policy {
        return this.policy.load();
    }
    /** The private-wallet limits in human units, for the agent (no secrets). */
    limitsSummary() {
        const p = this.policy.load();
        const floor = (t: string) => p.maxFeeFloor?.[t] ?? DEFAULT_POLICY.maxFeeFloor?.[t] ?? "0";
        return {
            killSwitch: p.killSwitch,
            tokens: Object.fromEntries(
                p.allowedTokens.map((t) => [
                    t,
                    {
                        perSend: p.perTxMax[t] ?? "0",
                        daily: p.dailyMax[t] ?? "0",
                        autoApproveUpTo: p.autoApproveMax[t] ?? "0",
                        flatFeeAllowance: floor(t),
                    },
                ]),
            ),
            maxFeePercent: p.maxFeeBps / 100,
            maxSendsPerHour: p.maxSendsPerHour,
            note: "Shielded ETH counts as WETH.",
            howToChange: SHIELDED_POLICY_HOW_TO,
        };
    }
    setKillSwitch(on: boolean) {
        this.policy.save({ ...this.policy.load(), killSwitch: on });
    }

    private afterWallet(info: WalletInfo) {
        this.store.setMeta("walletId", info.walletId);
        this.store.setMeta("publicAddress", info.publicAddress);
        this.store.setMeta("railgunAddress", info.railgunAddress);
        this.wallet = info;
        if (!this.store.getPolicyRow()) this.policy.save(DEFAULT_POLICY);
    }

    // ---------- proposal path (called by the MCP server) ----------

    async submit(input: DraftInput): Promise<DraftReply> {
        if (!this.isUnlocked())
            return { status: "denied", message: "Wallet locked. Ask the user to unlock it in the signer window." };
        try {
            await this.onBeforePropose();
        } catch (e) {
            return { status: "denied", message: `Transport unavailable: ${(e as Error).message}` };
        }
        const id = randomBytes(12).toString("hex");

        // 1. Resolve every field from the signer's own data. Nothing the model claims about decimals or sources is used.
        if (input.chainId !== this.cfg.chainId)
            return this.reject(id, input, ["wrong_chain"], `This wallet only works on chain ${this.cfg.chainId}.`);
        const token = findToken(this.cfg.chainId, input.token);
        if (!token)
            return this.reject(id, input, ["unknown_token"], `Token "${input.token}" is not in the pinned token list.`);
        let amountBase: bigint;
        try {
            amountBase = parseAmount(input.amount, token.decimals);
        } catch (e) {
            return this.reject(id, input, ["bad_amount"], (e as Error).message);
        }

        // private_swap always reshields to this wallet; shield defaults to it.
        const recipientRef =
            input.action === "private_swap" ||
            (input.action === "shield" && (!input.recipient.trim() || input.recipient.trim().toLowerCase() === "self"))
                ? this.wallet!.railgunAddress
                : input.recipient;
        let swapTerms: ResolvedDraft["swap"];
        if (input.action === "private_swap") {
            if (token.native)
                return this.reject(
                    id,
                    input,
                    ["unsupported_token"],
                    "Swap from WETH: inside Railgun, ETH is held as WETH.",
                );
            const out = findToken(this.cfg.chainId, input.tokenOut ?? "");
            if (!out || out.native)
                return this.reject(
                    id,
                    input,
                    ["unknown_token"],
                    `Token to receive "${input.tokenOut ?? ""}" is not in the pinned token list (use WETH, not ETH).`,
                );
            if (out.address.toLowerCase() === token.address.toLowerCase())
                return this.reject(id, input, ["bad_swap"], "Input and output token are the same.");
            const router = swapRouterFor(this.cfg.chainId);
            if (!router)
                return this.reject(
                    id,
                    input,
                    ["no_swap_router"],
                    `No swap router is pinned for chain ${this.cfg.chainId}.`,
                );
            const slippageBps = Math.round(input.slippageBps ?? 50);
            if (!(slippageBps >= 0 && slippageBps <= 500))
                return this.reject(id, input, ["bad_slippage"], "Slippage must be between 0 and 5% (0-500 bps).");
            swapTerms = {
                router: router.address,
                routerName: router.name,
                tokenOutAddress: out.address,
                tokenOutSymbol: out.symbol,
                tokenOutDecimals: out.decimals,
                path: [],
                expectedOutBase: "0",
                minOutBase: "0",
                slippageBps,
            };
        }
        const r = await this.resolveRecipient(recipientRef);
        if ("clarify" in r) return { status: "needs_clarification", message: r.clarify, options: r.options };
        if ("error" in r) return this.reject(id, input, ["bad_recipient"], r.error);
        const kindError = recipientKindError(
            input.action,
            r.address,
            cleanDisplay(input.recipientLabel, 80) ?? r.label,
        );
        if (kindError) return this.reject(id, input, ["wrong_recipient_kind"], kindError);

        const now = Date.now();
        const selfShield =
            input.action === "shield" && recipientRef === this.wallet!.railgunAddress && !input.recipientLabel;
        const displayLabel =
            cleanDisplay(input.recipientLabel, 80) ?? (selfShield ? "your shielded address" : undefined);
        const displaySource =
            cleanDisplay(input.resolutionSource, 40) ?? r.displaySource ?? (selfShield ? "wallet" : undefined);
        const draft: ResolvedDraft = {
            id,
            action: input.action,
            chainId: this.cfg.chainId,
            tokenSymbol: token.symbol,
            tokenAddress: token.address,
            decimals: token.decimals,
            // Native ETH only crosses the pool boundary: a shield wraps it and an unshield
            // can unwrap it. Inside Railgun ETH is WETH, so a private transfer of "ETH" is
            // a WETH note transfer; marking it native would never match the built tx.
            ...(token.native && (input.action === "shield" || input.action === "unshield") ? { native: true } : {}),
            policySymbol: policySymbolFor(token),
            amountBase: amountBase.toString(),
            recipientAddress: r.address,
            recipientLabel: displayLabel ?? r.label,
            recipientDisplaySource: displaySource,
            maxFeeBase: "0",
            maxFeeWei: "0",
            gasLimit: "0",
            maxFeePerGas: "0",
            maxPriorityFeePerGas: "0",
            ...(swapTerms ? { swap: swapTerms } : {}),
            createdAt: now,
            expiresAt: now + this.cfg.approvalTimeoutMs,
        };

        // 2. Estimate (fails if the shielded balance is too low). Fee cap = estimate + 20%.
        try {
            const est = await this.backend.estimate(draft, this.wallet!, this.keys.encryptionKeyHex());
            draft.maxFeeBase = ((est.feeBase * 12n) / 10n).toString();
            draft.maxFeeWei = ((est.gasWei * 12n) / 10n).toString();
            draft.gasLimit = est.gas.toString();
            draft.maxFeePerGas = est.maxFeePerGas.toString();
            draft.maxPriorityFeePerGas = est.maxPriorityFeePerGas.toString();
            if (draft.swap) {
                // The backend's on-chain quote becomes part of what the user approves.
                if (!est.swap || est.swap.minOutBase <= 0n) throw new Error("no swap quote from the router");
                draft.swap.path = est.swap.path;
                draft.swap.expectedOutBase = est.swap.expectedOutBase.toString();
                draft.swap.minOutBase = est.swap.minOutBase.toString();
            }
        } catch (e) {
            if (e instanceof NoBroadcasterError) return this.failUnsent(draft, "no_broadcaster", e.message);
            if (draft.action !== "shield" && isShieldedBalanceTooLow(e)) {
                const message = await this.shieldedShortfallMessage(draft);
                return this.reject(id, input, ["estimate_failed", "insufficient_shielded_balance"], message);
            }
            return this.reject(id, input, ["estimate_failed"], estimateFailure(e));
        }

        // 3. Policy.
        const pol = this.policy.evaluate(draft);
        if (pol.decision === "deny")
            return this.reject(id, input, pol.rules, this.policy.explain(draft, pol.rules), draft);
        if (
            this.backend.broadcastMode === "public_wallet" &&
            (draft.action === "private_transfer" || draft.action === "private_swap")
        ) {
            // Self-signing puts your 0x on the Railgun transaction: always ask, and say why.
            pol.decision = "require_approval";
            pol.rules = [...pol.rules, "self_sign_links_public_address"];
        }

        // 4. Reserve the amount now, so parallel drafts cannot slip past the daily cap.
        this.store.reserve(id, policySymbolFor(token), amountBase);
        const rec: DraftRecord = { draft, hash: approvalHash(draft), status: "pending_approval", rules: pol.rules };
        this.save(rec);
        this.audit(rec, "proposed");

        if (pol.decision === "allow") {
            // Inside a limit the user set in the signer window (board FAQ 4.2): no popup.
            return this.execute(rec, "auto (within user-set limit)");
        }
        this.onApprovalNeeded(id);
        return {
            id,
            status: "pending_approval",
            rules: pol.rules,
            message: "Waiting for the user to approve in the signer window.",
        };
    }

    status(id: string): DraftReply {
        const rec = this.load(id);
        if (!rec) return { status: "failed", message: "unknown draft" };
        this.expireIfDue(rec);
        return {
            id,
            status: rec.status,
            rules: rec.rules,
            txHash: rec.txHash,
            proofProgress: rec.proofProgress,
            via: rec.via,
            blockNumber: rec.blockNumber,
            message: statusMessage(rec),
        };
    }

    /** Like status(), but re-checks the receipt of a `submitted` draft. */
    async refreshStatus(id: string): Promise<DraftReply> {
        const rec = this.load(id);
        if (rec?.status === "submitted" && rec.txHash) {
            const receipt = await this.backend
                .waitForReceipt(rec.txHash, this.cfg.confirmations, 2_000)
                .catch(() => undefined);
            if (receipt && receipt.status !== "timeout") await this.applyReceipt(rec, receipt);
        }
        return this.status(id);
    }

    // ---------- approval path (called ONLY from the signer window) ----------

    pending(): ResolvedDraft[] {
        const rows = this.store.db.prepare("SELECT id FROM drafts WHERE status = 'pending_approval'").all() as {
            id: string;
        }[];
        return rows
            .map((r) => this.load(r.id)!)
            .filter((rec) => !this.expireIfDue(rec))
            .map((rec) => rec.draft);
    }

    describe(id: string) {
        const rec = this.load(id);
        if (!rec) return undefined;
        const d = rec.draft;
        const fmt = (b: string) => `${formatAmount(BigInt(b), d.decimals)} ${d.tokenSymbol}`;
        return {
            id,
            hash: rec.hash,
            status: rec.status,
            rules: rec.rules,
            action: d.action,
            chainId: d.chainId,
            title: titleFor(d.action, Boolean(d.native)),
            amount: fmt(d.amountBase),
            ...(d.swap
                ? {
                      swap: {
                          router: `${d.swap.routerName} ${d.swap.router}`,
                          receive: d.swap.tokenOutSymbol,
                          expectedOut: `${formatAmount(BigInt(d.swap.expectedOutBase), d.swap.tokenOutDecimals)} ${d.swap.tokenOutSymbol}`,
                          minOut: `${formatAmount(BigInt(d.swap.minOutBase), d.swap.tokenOutDecimals)} ${d.swap.tokenOutSymbol}`,
                          slippage: `${d.swap.slippageBps / 100}%`,
                          note: "Railgun's 0.25% unshield and shield fees apply; the output is reshielded to your 0zk.",
                      },
                  }
                : {}),
            amountBase: d.amountBase,
            tokenSymbol: d.tokenSymbol,
            decimals: d.decimals,
            maxFee: fmt(d.maxFeeBase),
            maxFeeBase: d.maxFeeBase,
            maxFeeWei: d.maxFeeWei,
            maxGas: `${formatAmount(BigInt(d.maxFeeWei), 18)} ETH`,
            simulation:
                d.action === "shield" && !d.native
                    ? "only the exact approval is simulated (the shield needs it mined first)"
                    : "simulated locally before sending",
            native: Boolean(d.native),
            broadcastMode: this.backend.broadcastMode,
            linksPublicAddress: this.backend.broadcastMode === "public_wallet" || d.action === "shield",
            recipientLabel: d.recipientLabel,
            recipientDisplaySource: d.recipientDisplaySource,
            recipientAddress: d.recipientAddress, // FULL address, never shortened (address poisoning)
            recipientWarning: recipientWarning(d.recipientDisplaySource),
            becomesPublic: disclosure(d, this.backend.broadcastMode, this.rpcTransport()),
            expiresAt: d.expiresAt,
        };
    }

    async approve(id: string, shownHash: string): Promise<DraftReply> {
        const rec = this.load(id);
        if (!rec || rec.status !== "pending_approval") return { id, status: "failed", message: "not pending" };
        if (this.expireIfDue(rec)) return { id, status: "expired", message: "approval timed out" };
        // The user approved the screen that showed `shownHash`. It must still match the stored draft.
        if (shownHash !== rec.hash || approvalHash(rec.draft) !== rec.hash)
            return this.fail(rec, "approval_hash_mismatch");
        return this.execute(rec, "user clicked approve");
    }

    /**
     * Decline a pending draft. `why` distinguishes a user's "Deny" from an
     * approval window that never appeared (bridge error, timeout), so the agent
     * can tell the user what actually happened instead of "you declined".
     */
    decline(id: string, why?: { reason: string; details?: string }): DraftReply {
        const rec = this.load(id);
        if (!rec || rec.status !== "pending_approval") return { id, status: "failed", message: "not pending" };
        rec.status = "declined";
        const userDenied = !why || why.reason === "denied";
        if (!userDenied)
            rec.rules = [...rec.rules, `approval_${why.reason}${why.details ? `:${why.details.slice(0, 160)}` : ""}`];
        this.store.settle(id, "released");
        this.save(rec);
        this.audit(rec, "declined", userDenied ? {} : { authorised: `no approval window result: ${why.reason}` });
        return {
            id,
            status: "declined",
            rules: rec.rules,
            message: userDenied ? "The user declined." : `Not approved: the approval window failed (${why.reason}).`,
        };
    }

    // ---------- execution ----------

    private async execute(rec: DraftRecord, authorisedBy: string, attempt = 1): Promise<DraftReply> {
        const d = rec.draft;
        rec.status = "generating_proof";
        rec.proofProgress = 0;
        this.save(rec);
        if (attempt === 1) this.audit(rec, "authorised", { authorised: `${authorisedBy}; hash ${rec.hash}` });
        try {
            let lastSaved = 0;
            await this.verifyBeforeSign();
            const onProgress = (fraction: number) => {
                rec.proofProgress = Math.round(fraction * 100) / 100;
                // Persist in 10% steps so draft_status can show progress without hammering SQLite.
                if (rec.proofProgress - lastSaved >= 0.1 || rec.proofProgress === 1) {
                    lastSaved = rec.proofProgress;
                    this.save(rec);
                }
            };
            const tx = await this.backend.proveAndPopulate(d, this.wallet!, this.keys.encryptionKeyHex(), onProgress);
            rec.status = "sending";
            this.save(rec);

            // What was built must do exactly what was approved. The real backend
            // decodes `effect` from the calldata it is about to send (effect.ts).
            const e = tx.effect;
            const native = Boolean(d.native);
            const expectedValue = native && d.action === "shield" ? BigInt(d.amountBase) : 0n;
            const mismatch: string[] = [];
            if (e.action !== d.action) mismatch.push("action");
            if (e.chainId !== d.chainId) mismatch.push("chainId");
            if (e.tokenAddress.toLowerCase() !== d.tokenAddress.toLowerCase()) mismatch.push("token");
            if (e.amountBase !== BigInt(d.amountBase)) mismatch.push("amount");
            if (e.recipientAddress.toLowerCase() !== d.recipientAddress.toLowerCase()) mismatch.push("recipient");
            if (e.native !== native) mismatch.push("native");
            if (e.nativeValueWei !== expectedValue) mismatch.push("native_value");
            if (e.feeBase > BigInt(d.maxFeeBase)) mismatch.push("fee_above_cap");
            if (e.gasWei > BigInt(d.maxFeeWei)) mismatch.push("gas_above_cap");
            const allowedContracts = new Set([
                "railgun",
                d.tokenAddress.toLowerCase(),
                ...(d.swap ? [d.swap.router.toLowerCase()] : []),
            ]);
            if (e.contractsTouched.some((c) => !allowedContracts.has(c))) mismatch.push("unexpected_contract");
            if (d.swap) {
                const s = e.swap;
                const path = d.swap.path.map((p) => p.toLowerCase());
                if (!s) mismatch.push("swap_missing");
                else {
                    if (s.router !== d.swap.router.toLowerCase()) mismatch.push("swap_router");
                    if (s.path.join() !== path.join()) mismatch.push("swap_path");
                    if (s.minOut < BigInt(d.swap.minOutBase)) mismatch.push("swap_min_out");
                    if (s.approveSpender !== d.swap.router.toLowerCase()) mismatch.push("swap_approve_spender");
                    if (s.approveAmount !== s.amountIn) mismatch.push("swap_approve_amount");
                    if (s.amountIn > BigInt(d.amountBase)) mismatch.push("swap_amount_in");
                    if (!s.reshieldTokens.includes(d.swap.tokenOutAddress.toLowerCase()))
                        mismatch.push("swap_reshield");
                }
            } else if (e.swap) {
                mismatch.push("unexpected_swap");
            }
            if (!e.verified.target) mismatch.push("target_not_railgun");
            if (mismatch.length) return this.fail(rec, `built_tx_mismatch:${mismatch.join(",")}`);

            for (const pre of tx.pre ?? []) {
                const preSim = await this.backend.simulate({ raw: pre.raw, effect: tx.effect });
                if (!preSim.ok) return this.fail(rec, `pre_simulation_failed:${preSim.reason ?? "revert"}`);
            }
            const sim = await this.backend.simulate(tx);
            if (!sim.ok) return this.fail(rec, `simulation_failed:${sim.reason ?? "revert"}`);
            if (sim.reason) rec.rules = [...rec.rules, `simulation_note:${sim.reason}`];

            // Re-check policy right before sending (kill switch may have been flipped meanwhile).
            // Our own reservation is already in the ledger, so exclude it by checking only the hard stops.
            await this.verifyBeforeSign();
            const p = this.policy.load();
            if (p.killSwitch) return this.fail(rec, "kill_switch");
            const sent = await this.backend.broadcast(tx, this.wallet!, this.keys.encryptionKeyHex());
            // The transaction is already on the wire. From here, persistence failures
            // are audit-only: never report a sent payment as failed. The reservation
            // stays until the receipt says confirmed (spent) or reverted (released).
            rec.status = "submitted";
            rec.txHash = sent.txHash;
            rec.via = sent.via;
            try {
                this.save(rec);
                this.audit(rec, "signed_and_sent", {
                    signed: `${titleFor(d.action, native)} ${formatAmount(e.amountBase, d.decimals)} ${d.tokenSymbol} to ${e.recipientAddress}, fee ${formatAmount(e.feeBase, d.decimals)}, gas ${formatAmount(e.gasWei, 18)} ETH, tx ${sent.txHash} via ${sent.via}`,
                    disclosed: disclosure(d, sent.via, this.rpcTransport()).join(" | "),
                });
            } catch (error) {
                console.error(`[signer] post-send persistence failed for ${d.id}: ${errorText(error)}`);
            }

            let receipt;
            try {
                receipt = await this.backend.waitForReceipt(
                    sent.txHash,
                    this.cfg.confirmations,
                    this.cfg.receiptTimeoutMs,
                );
            } catch (error) {
                console.error(`[signer] receipt wait failed for ${sent.txHash}: ${errorText(error)}`);
                receipt = { status: "timeout" as const };
            }
            if (receipt.status !== "timeout") await this.applyReceipt(rec, receipt);
            return this.status(d.id);
        } catch (err) {
            // No broadcaster at the pre-proof re-quote: stop. Never self-sign instead.
            if (err instanceof NoBroadcasterError) {
                const message = rec.rules.some((r) => r.startsWith("broadcaster_refused:"))
                    ? `${err.message} Earlier refusals: ${rec.rules.filter((r) => r.startsWith("broadcaster_refused:")).join("; ")}`
                    : err.message;
                return this.fail(rec, "no_broadcaster", message);
            }
            if (err instanceof PoiInvalidError) return this.fail(rec, "poi_invalid", err.message);
            if (err instanceof BroadcasterRefusedError) {
                // The broadcaster did not send it, so the notes are unspent. Another
                // broadcaster (with its own POI node) may accept: re-prove for the next
                // one. Every attempt is checked against the approved draft again.
                rec.rules = [
                    ...rec.rules,
                    `broadcaster_refused:${err.broadcaster.slice(0, 14)}…: ${err.reason.slice(0, 160)}`,
                ];
                this.audit(rec, "retry", { signed: `nothing (broadcaster refused: ${err.reason.slice(0, 160)})` });
                if (attempt < MAX_BROADCASTER_ATTEMPTS) return this.execute(rec, authorisedBy, attempt + 1);
                return this.fail(
                    rec,
                    `error:${err.message}`,
                    `${MAX_BROADCASTER_ATTEMPTS} broadcasters refused this transaction; nothing was sent. Last reason: ${err.reason}`,
                );
            }
            // The broadcaster client puts the broadcaster's own reason in `cause`.
            return this.fail(rec, `error:${errorWithCause(err)}`);
        }
    }

    private async applyReceipt(rec: DraftRecord, receipt: { status: "confirmed" | "reverted"; blockNumber: number }) {
        const d = rec.draft;
        rec.blockNumber = receipt.blockNumber;
        if (receipt.status === "reverted") {
            rec.status = "failed";
            rec.rules = [...rec.rules, "reverted_onchain"];
            this.store.settle(d.id, "released");
            this.save(rec);
            this.audit(rec, "reverted", { signed: `tx ${rec.txHash} reverted in block ${receipt.blockNumber}` });
            return;
        }
        rec.status = "confirmed";
        this.store.settle(d.id, "spent");
        this.save(rec);
        this.audit(rec, "confirmed", { signed: `tx ${rec.txHash} confirmed in block ${receipt.blockNumber}` });
        try {
            // Spent POIs (POI networks): makes change and the recipient's note spendable.
            await this.backend.afterSend(this.wallet?.walletId ?? "", rec.txHash ?? "");
        } catch (error) {
            rec.rules = [...rec.rules, `poi_followup_failed:${errorText(error)}`];
            this.save(rec);
        }
    }

    // ---------- maintenance (signer window / CLI only) ----------

    async poiSummary() {
        if (!this.wallet) throw new Error("wallet locked");
        return this.backend.poiSummary(this.wallet.walletId);
    }

    async rescan() {
        if (!this.wallet) throw new Error("wallet locked");
        await this.backend.rescan(this.wallet.walletId);
    }

    // ---------- helpers ----------

    private async resolveRecipient(
        ref: string,
    ): Promise<
        | { address: string; label: string; displaySource?: string }
        | { clarify: string; options: string[] }
        | { error: string }
    > {
        const value = ref.trim();
        if (isAddress(value)) {
            return { address: value, label: "address" };
        }
        if (/^(?:[a-z0-9-]+\.)+eth$/i.test(value)) {
            let resolved: string | null = null;
            try {
                resolved = await this.backend.resolveEns(value);
            } catch {
                resolved = null;
            }
            if (!resolved || !isAddress(resolved)) {
                return { error: `ENS name "${value}" could not be resolved.` };
            }
            return { address: resolved, label: value, displaySource: "ENS" };
        }
        return {
            error:
                "Recipient must be a 0x address, a 0zk address, or an ENS name. " +
                "Contact names are handled by the contact book, not the wallet.",
        };
    }

    /**
     * A spend from the shielded pool failed for lack of funds. Say how much of the
     * user's OWN shielded balance is spendable vs clearing, so the agent does not
     * mistake "nothing there" for "still clearing", and name the route that pays a
     * 0zk from public funds (agents assume a shield to someone else funds them).
     */
    private async shieldedShortfallMessage(d: ResolvedDraft): Promise<string> {
        const need = formatAmount(BigInt(d.amountBase), d.decimals);
        let have = "";
        let clearing = false;
        try {
            const rows = await withTimeout(
                this.backend.balances(this.wallet!.walletId, this.keys.encryptionKeyHex()),
                15_000,
            );
            const row = rows.find((b) => b.symbol.toUpperCase() === d.tokenSymbol.toUpperCase());
            if (row) {
                clearing = /[1-9]/.test(row.clearing);
                have =
                    ` Your own spendable shielded ${d.tokenSymbol} is ${row.spendable}` +
                    (clearing
                        ? ` (${row.clearing} more is still clearing and is not spendable yet).`
                        : " and nothing is clearing.");
            }
        } catch {
            // Balance lookup is best effort; the guidance below still applies.
        }
        const route =
            d.action === "private_transfer"
                ? " To pay a 0zk recipient from public funds, use shield({ recipient }) instead (one step, from your 0x)."
                : " Shield funds to yourself first (shield with no recipient), then wait until private_balances shows them as spendable.";
        const wait = clearing ? " Clearing funds become spendable after POI; check private_balances later." : "";
        return (
            `Could not prepare: not enough spendable shielded ${d.tokenSymbol} for ${need}.${have}` +
            " Shields to someone else's 0zk address go to them and never add to your shielded balance." +
            route +
            wait
        );
    }

    private reject(id: string, input: DraftInput, rules: string[], message: string, draft?: ResolvedDraft): DraftReply {
        this.store.audit({
            draft_id: id,
            event: "denied",
            proposed: JSON.stringify(input),
            authorised: "no",
            signed: "nothing",
            disclosed: "nothing",
        });
        if (draft) this.save({ draft, hash: approvalHash(draft), status: "denied", rules, failureMessage: message });
        return { id, status: "denied", rules, message };
    }

    private fail(rec: DraftRecord, reason: string, message?: string): DraftReply {
        rec.status = "failed";
        rec.rules = [...rec.rules, reason];
        rec.failureMessage = message;
        this.store.settle(rec.draft.id, "released");
        this.save(rec);
        this.audit(rec, "failed", { signed: `nothing (${reason})` });
        return { id: rec.draft.id, status: "failed", rules: rec.rules, message: message ?? `Stopped: ${reason}` };
    }

    /** Failed before approval (nothing reserved, nothing signed), e.g. no broadcaster takes the fee token. */
    private failUnsent(draft: ResolvedDraft, reason: string, message: string): DraftReply {
        const rec: DraftRecord = {
            draft,
            hash: approvalHash(draft),
            status: "failed",
            rules: [reason],
            failureMessage: message,
        };
        this.save(rec);
        this.audit(rec, "failed", { signed: `nothing (${reason})` });
        return { id: draft.id, status: "failed", rules: rec.rules, message };
    }

    private expireIfDue(rec: DraftRecord): boolean {
        if (rec.status === "pending_approval" && Date.now() > rec.draft.expiresAt) {
            rec.status = "expired";
            this.store.settle(rec.draft.id, "released");
            this.save(rec);
            this.audit(rec, "expired");
            return true;
        }
        return false;
    }

    private save(rec: DraftRecord) {
        this.store.saveDraft(rec.draft.id, JSON.stringify(rec), rec.status);
    }
    private load(id: string): DraftRecord | undefined {
        const row = this.store.getDraft(id);
        return row ? (JSON.parse(row.json) as DraftRecord) : undefined;
    }

    private audit(
        rec: DraftRecord,
        event: string,
        extra: Partial<{ authorised: string; signed: string; disclosed: string }> = {},
    ) {
        const d = rec.draft;
        this.store.audit({
            draft_id: d.id,
            event,
            proposed: `${d.action} ${formatAmount(BigInt(d.amountBase), d.decimals)} ${d.tokenSymbol} to ${d.recipientLabel}`,
            authorised: extra.authorised ?? "",
            signed: extra.signed ?? "",
            disclosed: extra.disclosed ?? "",
        });
    }
}

function recipientWarning(source: string | undefined): string | undefined {
    if (!source) {
        return "Raw address, not from any contact book. Check every character.";
    }
    if (source === "ENS") {
        return "ENS name resolved when you approved; check the address.";
    }
    if (source.toLowerCase().includes("contact book")) {
        return "Name from the MCP contact book; the wallet does not verify it. Check the address.";
    }
    return undefined;
}

function cleanDisplay(value: string | undefined, max: number): string | undefined {
    const text = value
        ?.replace(/[\x00-\x1f\x7f]/g, " ")
        .trim()
        .slice(0, max);
    return text || undefined;
}

function titleFor(a: ResolvedDraft["action"], native = false) {
    if (a === "private_transfer") return "Private transfer";
    if (a === "private_swap") return "Private swap (inside Railgun)";
    if (a === "unshield") return native ? "Unshield as native ETH (public payment)" : "Unshield (public payment)";
    return native ? "Shield ETH into Railgun" : "Shield into Railgun";
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** "message: cause" for errors that wrap the real reason, e.g. the broadcaster's reply. */
export function errorWithCause(error: unknown): string {
    const message = errorText(error);
    const cause = error instanceof Error ? error.cause : undefined;
    if (cause === undefined) return message;
    const reason = errorText(cause).replace(/\s+/g, " ").trim().slice(0, 240);
    return reason && !message.includes(reason) ? `${message} (${reason})` : message;
}

/**
 * Why an estimate failed, including the RPC node's own error. Railgun reports
 * e.g. an RPC provider's 403 or rate limit only as "RPC connection error.".
 */
function estimateFailure(error: unknown): string {
    const message = errorText(error);
    const node = rpcNodeError(error);
    let text = `Could not prepare: ${message}`;
    if (node && !message.includes(node)) text += ` (RPC node said: ${node})`;
    return text;
}

/** Railgun's "RAILGUN spendable private balance too low for <token>. Amount required: …" */
function isShieldedBalanceTooLow(error: unknown): boolean {
    return /spendable private balance too low/i.test(errorText(error));
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function statusMessage(rec: DraftRecord): string {
    switch (rec.status) {
        case "generating_proof":
            return `Generating the zero-knowledge proof (${Math.round((rec.proofProgress ?? 0) * 100)}%).`;
        case "submitted":
            return "Broadcast; waiting for the receipt.";
        case "confirmed":
            return `Confirmed in block ${rec.blockNumber ?? "?"}.`;
        case "sent":
            return "Sent.";
        case "failed":
            return rec.failureMessage ?? "failed";
        case "denied":
            return rec.failureMessage ?? "denied";
        case "declined": {
            const windowError = rec.rules.find((rule) => rule.startsWith("approval_"));
            return windowError
                ? `Not approved: the approval window failed (${windowError}). Nothing was sent; check that Pi is open and retry.`
                : "The user declined.";
        }
        default:
            return rec.status;
    }
}

/** How the signer's RPC traffic leaves the machine. */
export type RpcTransport = "tor" | "socks" | "breakglass" | "direct";

/**
 * What leaves the device and who sees it, per action. Shown before approval,
 * logged after. Only an installed route with a confirmed exit is "tor".
 * An unchecked proxy and an explicit direct developer bypass are separate.
 */
export function disclosure(
    d: ResolvedDraft,
    via: "broadcaster" | "public_wallet" = "public_wallet",
    rpc: RpcTransport = "direct",
): string[] {
    const out: string[] = [];
    if (d.action === "shield") out.push("Public chain: your 0x address, token and amount");
    if (d.action === "unshield") out.push("Public chain: recipient address, token and amount");
    if (d.action === "private_transfer") out.push("Public chain: only that a Railgun transaction happened and its fee");
    if (d.action === "private_swap") {
        out.push(
            `Public chain: a Railgun RelayAdapt swap on ${d.swap?.routerName ?? "the router"} (tokens and amounts are visible, not whose notes)`,
        );
    }
    if (via === "broadcaster") {
        out.push("Broadcaster: the proved transaction, fee token and timing");
        // Waku is raw libp2p: it never goes through Tor, whatever the RPC uses.
        out.push("Waku peers: your IP address (not your 0x)");
    } else {
        out.push("Public chain: your 0x address paid the gas");
    }
    out.push(
        rpc === "tor"
            ? "RPC (via Tor): reads only, not your IP"
            : rpc === "socks"
              ? "RPC (SOCKS connected; Tor exit unverified): exit privacy not confirmed"
              : rpc === "breakglass"
                ? "RPC (direct, developer break-glass, NO Tor): sees your IP and every read"
                : "RPC (direct, NO Tor): sees your IP and every read",
    );
    return out;
}
