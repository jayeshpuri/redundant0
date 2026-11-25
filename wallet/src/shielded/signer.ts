import { randomBytes } from "node:crypto";
import type { SignerConfig } from "./config.ts";
import { approvalHash, isAddress, type DraftInput, type ResolvedDraft } from "./intent.ts";
import type { Keystore } from "./keystore.ts";
import { DEFAULT_POLICY, type Policy, type PolicyEngine } from "./policy.ts";
import type { Store } from "./store.ts";
import { findToken, formatAmount, parseAmount } from "./tokens.ts";
import type { Balance, WalletBackend, WalletInfo } from "./wallet/backend.ts";

export type DraftStatus =
  | "pending_approval" | "approved" | "sending" | "sent"
  | "denied" | "declined" | "expired" | "failed" | "needs_clarification";

/** What the MCP server (and so the model) gets back. Never keys, never the approval token. */
export interface DraftReply {
  id?: string;
  status: DraftStatus;
  message: string;
  rules?: string[];
  options?: string[];   // for needs_clarification
  txHash?: string;
}

interface DraftRecord { draft: ResolvedDraft; hash: string; status: DraftStatus; rules: string[]; txHash?: string }

export class Signer {
  private wallet: WalletInfo | null = null;
  onApprovalNeeded: (id: string) => void = () => {};
  /** Fail closed before a draft when the private transport is gone. */
  onBeforePropose: () => Promise<void> = async () => {};

  private readonly cfg: SignerConfig;
  private readonly store: Store;
  private readonly keys: Keystore;
  private readonly policy: PolicyEngine;
  private readonly backend: WalletBackend;

  constructor(
    cfg: SignerConfig,
    store: Store,
    keys: Keystore,
    policy: PolicyEngine,
    backend: WalletBackend,
  ) {
    this.cfg = cfg;
    this.store = store;
    this.keys = keys;
    this.policy = policy;
    this.backend = backend;
    keys.onLock = () => { this.wallet = null; };
  }

  // ---------- wallet lifecycle (called ONLY from the signer window) ----------

  hasWallet() { return this.store.getMeta("walletId") !== undefined; }
  isUnlocked() { return this.keys.isUnlocked() && this.wallet !== null; }
  walletInfo() { return this.wallet; }

  async createWallet(passphrase: string): Promise<{ mnemonic: string; info: WalletInfo }> {
    this.keys.setup(passphrase);
    const { mnemonic, ...info } = await this.backend.createWallet(this.keys.encryptionKeyHex());
    this.afterWallet(info);
    return { mnemonic, info }; // shown ONCE in the signer window, never logged, never sent to the MCP side
  }

  async importWallet(passphrase: string, mnemonic: string): Promise<WalletInfo> {
    this.keys.setup(passphrase);
    const info = await this.backend.importWallet(this.keys.encryptionKeyHex(), mnemonic.trim().toLowerCase());
    this.afterWallet(info);
    return info;
  }

  async unlock(passphrase: string) {
    this.keys.unlock(passphrase);
    this.wallet = await this.backend.loadWallet(this.keys.encryptionKeyHex(), this.store.getMeta("walletId")!);
  }

  lock() { this.keys.lock(); }

  async balances(): Promise<Balance[]> {
    if (!this.wallet) throw new Error("wallet locked");
    return this.backend.balances(this.wallet.walletId, this.keys.encryptionKeyHex());
  }

  async exportMnemonic(): Promise<string> {
    if (!this.wallet) throw new Error("wallet locked");
    return this.backend.exportMnemonic(this.wallet.walletId, this.keys.encryptionKeyHex());
  }

  auditTail(limit = 20) { return this.store.recentAudit(limit); }
  recentDrafts(limit = 20) { return this.store.listDrafts(limit); }

  setPolicy(p: Policy) { this.policy.save(p); }
  getPolicy(): Policy { return this.policy.load(); }
  setKillSwitch(on: boolean) { this.policy.save({ ...this.policy.load(), killSwitch: on }); }

  private afterWallet(info: WalletInfo) {
    this.store.setMeta("walletId", info.walletId);
    this.wallet = info;
    if (!this.store.getPolicyRow()) this.policy.save(DEFAULT_POLICY);
  }

  // ---------- proposal path (called by the MCP server) ----------

  async submit(input: DraftInput): Promise<DraftReply> {
    if (!this.isUnlocked()) return { status: "denied", message: "Wallet locked. Ask the user to unlock it in the signer window." };
    try {
      await this.onBeforePropose();
    } catch (e) {
      return { status: "denied", message: `Transport unavailable: ${(e as Error).message}` };
    }
    const id = randomBytes(12).toString("hex");

    // 1. Resolve every field from the signer's own data. Nothing the model claims about decimals or sources is used.
    if (input.chainId !== this.cfg.chainId) return this.reject(id, input, ["wrong_chain"], `This wallet only works on chain ${this.cfg.chainId}.`);
    const token = findToken(this.cfg.chainId, input.token);
    if (!token) return this.reject(id, input, ["unknown_token"], `Token "${input.token}" is not in the pinned token list.`);
    let amountBase: bigint;
    try { amountBase = parseAmount(input.amount, token.decimals); }
    catch (e) { return this.reject(id, input, ["bad_amount"], (e as Error).message); }

    const recipientRef =
      input.action === "shield" && (!input.recipient.trim() || input.recipient.trim().toLowerCase() === "self")
        ? this.wallet!.railgunAddress
        : input.recipient;
    const r = await this.resolveRecipient(recipientRef);
    if ("clarify" in r) return { status: "needs_clarification", message: r.clarify, options: r.options };
    if ("error" in r) return this.reject(id, input, ["bad_recipient"], r.error);

    const now = Date.now();
    const selfShield =
      input.action === "shield" &&
      recipientRef === this.wallet!.railgunAddress &&
      !input.recipientLabel;
    const displayLabel =
      cleanDisplay(input.recipientLabel, 80) ?? (selfShield ? "your shielded address" : undefined);
    const displaySource =
      cleanDisplay(input.resolutionSource, 40) ?? r.displaySource ?? (selfShield ? "wallet" : undefined);
    const draft: ResolvedDraft = {
      id, action: input.action, chainId: this.cfg.chainId,
      tokenSymbol: token.symbol, tokenAddress: token.address, decimals: token.decimals,
      amountBase: amountBase.toString(),
      recipientAddress: r.address, recipientLabel: displayLabel ?? r.label,
      recipientDisplaySource: displaySource, recipientSource: r.source,
      maxFeeBase: "0", maxFeeWei: "0", gasLimit: "0", maxFeePerGas: "0", maxPriorityFeePerGas: "0",
      createdAt: now, expiresAt: now + this.cfg.approvalTimeoutMs,
    };

    // 2. Estimate (fails if the shielded balance is too low). Fee cap = estimate + 20%.
    try {
      const est = await this.backend.estimate(draft, this.wallet!, this.keys.encryptionKeyHex());
      draft.maxFeeBase = ((est.feeBase * 12n) / 10n).toString();
      draft.maxFeeWei = ((est.gasWei * 12n) / 10n).toString();
      draft.gasLimit = est.gas.toString();
      draft.maxFeePerGas = est.maxFeePerGas.toString();
      draft.maxPriorityFeePerGas = est.maxPriorityFeePerGas.toString();
    } catch (e) {
      return this.reject(id, input, ["estimate_failed"], `Could not prepare: ${(e as Error).message}`);
    }

    // 3. Policy.
    const pol = this.policy.evaluate(draft);
    if (pol.decision === "deny") return this.reject(id, input, pol.rules, "Blocked by your limits.", draft);
    if (
      pol.decision === "allow" &&
      this.backend.broadcastMode === "public_wallet" &&
      draft.action === "private_transfer"
    ) {
      pol.decision = "require_approval";
      pol.rules = [...pol.rules, "self_sign_links_public_address"];
    }

    // 4. Reserve the amount now, so parallel drafts cannot slip past the daily cap.
    this.store.reserve(id, draft.tokenSymbol, amountBase);
    const rec: DraftRecord = { draft, hash: approvalHash(draft), status: "pending_approval", rules: pol.rules };
    this.save(rec);
    this.audit(rec, "proposed");

    if (pol.decision === "allow") {
      // Inside a limit the user set in the signer window (board FAQ 4.2): no popup.
      return this.execute(rec, "auto (within user-set limit)");
    }
    this.onApprovalNeeded(id);
    return { id, status: "pending_approval", rules: pol.rules, message: "Waiting for the user to approve in the signer window." };
  }

  status(id: string): DraftReply {
    const rec = this.load(id);
    if (!rec) return { status: "failed", message: "unknown draft" };
    this.expireIfDue(rec);
    return { id, status: rec.status, rules: rec.rules, txHash: rec.txHash, message: rec.status };
  }

  // ---------- approval path (called ONLY from the signer window) ----------

  pending(): ResolvedDraft[] {
    const rows = this.store.db.prepare("SELECT id FROM drafts WHERE status = 'pending_approval'").all() as { id: string }[];
    return rows.map((r) => this.load(r.id)!).filter((rec) => !this.expireIfDue(rec)).map((rec) => rec.draft);
  }

  describe(id: string) {
    const rec = this.load(id);
    if (!rec) return undefined;
    const d = rec.draft;
    const fmt = (b: string) => `${formatAmount(BigInt(b), d.decimals)} ${d.tokenSymbol}`;
    return {
      id, hash: rec.hash, status: rec.status, rules: rec.rules,
      action: d.action,
      chainId: d.chainId,
      title: titleFor(d.action),
      amount: fmt(d.amountBase),
      amountBase: d.amountBase,
      tokenSymbol: d.tokenSymbol,
      decimals: d.decimals,
      maxFee: fmt(d.maxFeeBase),
      maxFeeBase: d.maxFeeBase,
      maxFeeWei: d.maxFeeWei,
      maxGas: `${formatAmount(BigInt(d.maxFeeWei), 18)} ETH`,
      simulation:
        d.action === "shield"
          ? "not simulated; exact allowance and amount are bound by the approval hash"
          : "simulated locally",
      recipientLabel: d.recipientLabel,
      recipientDisplaySource: d.recipientDisplaySource,
      recipientSource: d.recipientSource,
      recipientAddress: d.recipientAddress, // FULL address, never shortened (address poisoning)
      recipientWarning: recipientWarning(d.recipientDisplaySource),
      becomesPublic: disclosure(d),
      expiresAt: d.expiresAt,
    };
  }

  async approve(id: string, shownHash: string): Promise<DraftReply> {
    const rec = this.load(id);
    if (!rec || rec.status !== "pending_approval") return { id, status: "failed", message: "not pending" };
    if (this.expireIfDue(rec)) return { id, status: "expired", message: "approval timed out" };
    // The user approved the screen that showed `shownHash`. It must still match the stored draft.
    if (shownHash !== rec.hash || approvalHash(rec.draft) !== rec.hash) return this.fail(rec, "approval_hash_mismatch");
    return this.execute(rec, "user clicked approve");
  }

  decline(id: string): DraftReply {
    const rec = this.load(id);
    if (!rec || rec.status !== "pending_approval") return { id, status: "failed", message: "not pending" };
    rec.status = "declined";
    this.store.settle(id, "released");
    this.save(rec);
    this.audit(rec, "declined");
    return { id, status: "declined", message: "The user declined." };
  }

  // ---------- execution ----------

  private async execute(rec: DraftRecord, authorisedBy: string): Promise<DraftReply> {
    const d = rec.draft;
    rec.status = "sending";
    this.save(rec);
    this.audit(rec, "authorised", { authorised: `${authorisedBy}; hash ${rec.hash}` });
    try {
      const tx = await this.backend.proveAndPopulate(d, this.wallet!, this.keys.encryptionKeyHex());

      // Hash check: what was built must do exactly what was approved.
      const e = tx.effect;
      const mismatch: string[] = [];
      if (e.action !== d.action) mismatch.push("action");
      if (e.chainId !== d.chainId) mismatch.push("chainId");
      if (e.tokenAddress.toLowerCase() !== d.tokenAddress.toLowerCase()) mismatch.push("token");
      if (e.amountBase !== BigInt(d.amountBase)) mismatch.push("amount");
      if (e.recipientAddress.toLowerCase() !== d.recipientAddress.toLowerCase()) mismatch.push("recipient");
      if (e.feeBase > BigInt(d.maxFeeBase)) mismatch.push("fee_above_cap");
      if (e.gasWei > BigInt(d.maxFeeWei)) mismatch.push("gas_above_cap");
      if (e.contractsTouched.some((c) => c !== "railgun" && c !== d.tokenAddress.toLowerCase())) mismatch.push("unexpected_contract");
      if (mismatch.length) return this.fail(rec, `built_tx_mismatch:${mismatch.join(",")}`);

      for (const pre of tx.pre ?? []) {
        const preSim = await this.backend.simulate({ raw: pre.raw, effect: tx.effect });
        if (!preSim.ok) return this.fail(rec, `pre_simulation_failed:${preSim.reason ?? "revert"}`);
      }
      const sim = await this.backend.simulate(tx);
      if (!sim.ok) return this.fail(rec, `simulation_failed:${sim.reason ?? "revert"}`);

      // Re-check policy right before sending (kill switch may have been flipped meanwhile).
      // Our own reservation is already in the ledger, so exclude it by checking only the hard stops.
      const p = this.policy.load();
      if (p.killSwitch) return this.fail(rec, "kill_switch");

      const sent = await this.backend.broadcast(tx, this.wallet!, this.keys.encryptionKeyHex());
      // The transaction is already on the wire. From here, persistence failures
      // are audit-only: never report a sent payment as failed.
      rec.status = "sent";
      rec.txHash = sent.txHash;
      try {
        this.store.settle(d.id, "spent");
        this.save(rec);
        this.audit(rec, "signed_and_sent", {
          signed: `${titleFor(d.action)} ${formatAmount(e.amountBase, d.decimals)} ${d.tokenSymbol} to ${e.recipientAddress}, fee ${formatAmount(e.feeBase, d.decimals)}, gas ${formatAmount(e.gasWei, 18)} ETH, tx ${sent.txHash} via ${sent.via}`,
          disclosed: disclosure(d, sent.via).join(" | "),
        });
      } catch (error) {
        console.error(
          `[signer] post-send persistence failed for ${d.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return { id: d.id, status: "sent", txHash: sent.txHash, message: "Sent." };
    } catch (err) {
      return this.fail(rec, `error:${(err as Error).message}`);
    }
  }

  // ---------- helpers ----------

  private async resolveRecipient(ref: string): Promise<
    | { address: string; label: string; source: "unverified"; displaySource?: string }
    | { clarify: string; options: string[] }
    | { error: string }
  > {
    const value = ref.trim();
    if (isAddress(value)) {
      return { address: value, label: "unverified address", source: "unverified" };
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
      return { address: resolved, label: value, source: "unverified", displaySource: "ENS" };
    }
    return {
      error:
        "Recipient must be a 0x address, a 0zk address, or an ENS name. " +
        "Contact names are handled by the contact book, not the wallet.",
    };
  }

  private reject(id: string, input: DraftInput, rules: string[], message: string, draft?: ResolvedDraft): DraftReply {
    this.store.audit({ draft_id: id, event: "denied", proposed: JSON.stringify(input), authorised: "no", signed: "nothing", disclosed: "nothing" });
    if (draft) this.save({ draft, hash: approvalHash(draft), status: "denied", rules });
    return { id, status: "denied", rules, message };
  }

  private fail(rec: DraftRecord, reason: string): DraftReply {
    rec.status = "failed";
    rec.rules = [...rec.rules, reason];
    this.store.settle(rec.draft.id, "released");
    this.save(rec);
    this.audit(rec, "failed", { signed: `nothing (${reason})` });
    return { id: rec.draft.id, status: "failed", rules: rec.rules, message: `Stopped: ${reason}` };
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

  private save(rec: DraftRecord) { this.store.saveDraft(rec.draft.id, JSON.stringify(rec), rec.status); }
  private load(id: string): DraftRecord | undefined {
    const row = this.store.getDraft(id);
    return row ? (JSON.parse(row.json) as DraftRecord) : undefined;
  }

  private audit(rec: DraftRecord, event: string, extra: Partial<{ authorised: string; signed: string; disclosed: string }> = {}) {
    const d = rec.draft;
    this.store.audit({
      draft_id: d.id, event,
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
  const text = value?.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max);
  return text || undefined;
}

function titleFor(a: ResolvedDraft["action"]) {
  return a === "private_transfer" ? "Private transfer" : a === "unshield" ? "Unshield (public payment)" : "Shield into Railgun";
}

/** What leaves the device and who sees it, per action. Shown before approval, logged after. */
export function disclosure(d: ResolvedDraft, via: "broadcaster" | "public_wallet" = "public_wallet"): string[] {
  const out: string[] = [];
  if (d.action === "shield") out.push("Public chain: your 0x address, token and amount");
  if (d.action === "unshield") out.push("Public chain: recipient address, token and amount");
  if (d.action === "private_transfer") out.push("Public chain: only that a Railgun transaction happened and its fee");
  out.push(via === "broadcaster" ? "Broadcaster: the proved transaction, fee token and timing" : "Public chain: your 0x address paid the gas");
  out.push("RPC (via Tor): reads only, not your IP");
  return out;
}
