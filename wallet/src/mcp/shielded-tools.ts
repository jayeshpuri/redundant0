import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { serializedApproval } from "./approval.ts";
import type { ApprovalMode } from "./config.ts";
import { loadContacts, resolveRecipient } from "./contacts.ts";
import { runtime as mcpRuntime } from "./state.ts";
import { loadConfig, type SignerConfig } from "../shielded/config.ts";
import type { DraftInput } from "../shielded/intent.ts";
import { Keystore } from "../shielded/keystore.ts";
import { formatAmount } from "../shielded/tokens.ts";
import { PolicyEngine } from "../shielded/policy.ts";
import { Signer, type DraftReply } from "../shielded/signer.ts";
import { Store } from "../shielded/store.ts";
import {
  assertTransport,
  checkTransport,
  type TransportStatus,
} from "../shielded/tor.ts";
import type { WalletBackend } from "../shielded/wallet/backend.ts";
import { MockBackend } from "../shielded/wallet/mock.ts";
import { askSecretPrompt } from "../vault/prompt.ts";
import { newRequestId } from "../vault/service.ts";
import type { WalletSnapshot } from "../bridge.ts";

export type ShieldedAction = "shield" | "private_transfer" | "unshield" | "private_swap";

interface ShieldedRuntime {
  cfg: SignerConfig;
  signer: Signer;
  backend: WalletBackend;
  transport?: TransportStatus;
}

let runtimePromise: Promise<ShieldedRuntime> | undefined;
/** Set once the runtime has started, so address lookups never wait on engine start-up. */
let startedRuntime: ShieldedRuntime | undefined;

export async function shieldedStatusForTui(): Promise<WalletSnapshot["shielded"]> {
  if (process.env.WALLET_SIGNER_ENABLED !== "1") return undefined;
  const chainId = startedRuntime?.cfg.chainId ?? loadConfig().chainId;
  if (!startedRuntime?.signer.isUnlocked()) return { chainId, state: "locked", balances: [] };
  try {
    const balances = (await startedRuntime.signer.balances())
      .map(({ symbol, spendable }) => ({ symbol, amount: spendable }));
    return { chainId, state: "ready", balances };
  } catch {
    return { chainId, state: "unavailable", balances: [] };
  }
}

export interface WalletAddresses {
  /** Private Railgun receive address: share it to get paid privately. */
  private0zk: string | null;
  /** Public 0x of the shielded wallet: pays gas and is where unshield sends by default. */
  shieldedPublic0x: string | null;
}

/**
 * This wallet's private 0zk and shielded-public 0x, without starting the
 * Railgun engine (read from the signer's own store; neither is secret).
 * undefined when the shielded signer is disabled.
 */
export function shieldedAddresses(): WalletAddresses | undefined {
  if (process.env.WALLET_SIGNER_ENABLED !== "1") return undefined;
  if (startedRuntime) {
    return {
      private0zk: startedRuntime.signer.railgunAddress() ?? null,
      shieldedPublic0x: startedRuntime.signer.publicAddress() ?? null,
    };
  }
  try {
    const cfg = loadConfig();
    // Never create the signer directory just to look: no file means no wallet yet.
    if (!existsSync(join(cfg.dir, "signer.db"))) return { private0zk: null, shieldedPublic0x: null };
    const store = new Store(cfg.dir);
    try {
      return {
        private0zk: store.getMeta("railgunAddress") ?? null,
        shieldedPublic0x: store.getMeta("publicAddress") ?? null,
      };
    } finally {
      store.db.close();
    }
  } catch {
    return { private0zk: null, shieldedPublic0x: null };
  }
}

/** Statuses that change without the agent doing anything: approval, proof, broadcast, receipt. */
const IN_FLIGHT = new Set(["pending_approval", "approved", "generating_proof", "sending", "submitted"]);
/** Stay under Pi's 180 s MCP call timeout; the approval itself expires after 120 s by default. */
const WAIT_BUDGET_MS = Number(process.env.WALLET_TOOL_WAIT_MS ?? 165_000);
const WAIT_POLL_MS = 250;

/**
 * Keep the tool call open until the user approves or declines and the draft
 * settles, so the agent can report the outcome in the same reply instead of
 * asking the user whether they approved.
 */
async function waitForOutcome(runtime: ShieldedRuntime, first: DraftReply): Promise<DraftReply> {
  if (!first.id || !IN_FLIGHT.has(first.status)) return first;
  const deadline = Date.now() + WAIT_BUDGET_MS;
  let current = first;
  while (IN_FLIGHT.has(current.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
    current = await runtime.signer.refreshStatus(first.id);
  }
  if (IN_FLIGHT.has(current.status)) {
    return { ...current, message: `${current.message} Still in progress; poll private_draft_status with this id.` };
  }
  return current;
}

async function submitAndMaybeWait(runtime: ShieldedRuntime, input: DraftInput, wait: boolean) {
  const submitted = await runtime.signer.submit(input);
  return reply(wait ? await waitForOutcome(runtime, submitted) : submitted);
}

const waitForFinalSchema = z
  .boolean()
  .optional()
  .describe(
    "Default true: the call stays open until the user approves or declines in Pi and the draft settles, " +
      "then returns the final status. Set false only to get the draft id immediately and poll private_draft_status.",
  );

const WAIT_GUIDANCE =
  "By default the call waits for the user's decision and returns the final status " +
  "(`confirmed`, `declined`, `denied`, `expired`, `failed`). Report that result directly, e.g. done with the txHash or declined; " +
  "never ask the user whether they approved. Only if the status is still in progress, poll `private_draft_status`.";

function reply(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function resolutionMessage(resolution: Awaited<ReturnType<typeof resolveRecipient>>): string {
  if (resolution.warnings.includes("public_address_needs_unshield")) {
    return `"${resolution.input}" is a public 0x address or ENS name. A private send needs a 0zk address. ` +
      "To pay a public address from shielded funds use `unshield` with it as the recipient; from public funds use `prepare_transfer`.";
  }
  if (resolution.warnings.includes("railgun_address_needs_shield_or_private_transfer")) {
    return `"${resolution.input}" is a private 0zk address; unshield pays only public 0x addresses. Use \`private_transfer\` to pay it from shielded funds.`;
  }
  if (resolution.warnings.includes("contact_has_no_0zk_address")) {
    return resolution.candidates.length
      ? `"${resolution.input}" has only a public 0x address saved. Did you mean one of these private (0zk) contacts? Or unshield to their 0x instead.`
      : `"${resolution.input}" has only a public 0x address saved, so it cannot receive a private transfer. Ask for their 0zk address, or unshield to their 0x.`;
  }
  if (resolution.warnings.includes("contact_has_no_0x_address")) {
    return resolution.candidates.length
      ? `"${resolution.input}" has only a private 0zk address saved. Did you mean one of these public (0x) contacts? Or use private_transfer to their 0zk.`
      : `"${resolution.input}" has only a private 0zk address saved; unshield needs a public 0x. Use private_transfer to their 0zk instead.`;
  }
  if (resolution.warnings.includes("ens_unresolved")) {
    return `ENS name "${resolution.input}" could not be resolved.`;
  }
  if (resolution.warnings.includes("ens_unresolved_contact")) {
    return `A saved contact for "${resolution.input}" has an ENS name that could not be resolved.`;
  }
  if (resolution.candidates.length > 1) {
    return `More than one contact matches "${resolution.input}". Which one?`;
  }
  return `No contact called "${resolution.input}". Use a 0zk or 0x address, or a saved contact.`;
}

function approvalMode(): ApprovalMode {
  const raw = (process.env.WALLET_APPROVAL_MODE ?? "auto").toLowerCase();
  return raw === "window" || raw === "tty" ? raw : "auto";
}

async function createRuntime(): Promise<ShieldedRuntime> {
  const cfg = loadConfig();
  const store = new Store(cfg.dir);
  const keys = new Keystore(store, cfg.idleLockMs);
  const policy = new PolicyEngine(store, keys);

  let backend: WalletBackend;
  let transport: TransportStatus | undefined;
  if (process.env.WALLET_SHIELDED_BACKEND === "mock") {
    backend = new MockBackend();
    console.error("[pi-wallet-mcp] shielded backend: mock (no chain, no real keys)");
  } else {
    transport = await assertTransport(cfg);
    console.error(
      `[pi-wallet-mcp] shielded transport: ${transport.mode}/${transport.endpoint} -> ${transport.detail}`,
    );
    const { createRailgunBackend } = await import("../shielded/wallet/factory.ts");
    backend = await createRailgunBackend(cfg);
  }
  await backend.start();

  const signer = new Signer(cfg, store, keys, policy, backend);
  let lastExitProof = transport?.exit === "tor" ? Date.now() : 0;
  let lastEndpoint = cfg.torSocks;
  // No unattended unlock. The signer comes up locked, whatever the
  // environment says; the passphrase is asked for through the masked prompt
  // when a shielded action needs it, and a passphrase file is refused outright
  // so an inherited variable cannot leave a funded wallet unlocked.
  if (process.env.WALLET_SIGNER_PASSPHRASE_FILE || process.env.WALLET_SIGNER_PASSPHRASE) {
    throw new Error(
      "WALLET_SIGNER_PASSPHRASE_FILE and WALLET_SIGNER_PASSPHRASE are no longer read: a passphrase on disk or in the environment unlocks a funded wallet with no one present. Unset them; the wallet asks for the passphrase when it needs it.",
    );
  }
  const runtime: ShieldedRuntime = { cfg, signer, backend, transport };
  startedRuntime = runtime;
  signer.onApprovalNeeded = (id) => {
    void approveDraft(runtime, id).catch((error) => {
      console.error(
        `[pi-wallet-mcp] shielded approval failed for ${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      try {
        runtime.signer.decline(id);
      } catch {
        // The draft may already be terminal; nothing else to release here.
      }
    });
  };
  signer.onBeforePropose = async () => {
    if (!runtime.transport) return;
    const now = Date.now();
    const recheckExit =
      runtime.transport.exit !== "tor" ||
      lastEndpoint !== cfg.torSocks ||
      now - lastExitProof > 5 * 60_000;
    const current = await checkTransport(cfg, { probeExit: recheckExit });
    runtime.transport = current;
    if (recheckExit && current.exit === "tor") {
      lastExitProof = now;
      lastEndpoint = cfg.torSocks;
    }
    if (!current.ready) throw new Error(current.detail);
  };
  return runtime;
}

/** Stops the Railgun engine (and the Waku client, if any). Safe to call twice. */
export async function stopShielded(): Promise<void> {
  const pending = runtimePromise;
  runtimePromise = undefined;
  startedRuntime = undefined;
  if (!pending) return;
  const runtime = await pending.catch(() => undefined);
  await runtime?.backend.stop().catch(() => undefined);
}

function linkabilityWarning(cfg: SignerConfig): string | undefined {
  return cfg.broadcastMode === "public_wallet"
    ? "Broadcaster is not active: private transfers and unshields are self-signed by your public 0x, which links it to them on-chain. Set WALLET_SIGNER_BROADCAST=waku (real networks) to use a Railgun broadcaster."
    : undefined;
}

function getShielded(): Promise<ShieldedRuntime> {
  if (process.env.WALLET_SIGNER_ENABLED !== "1") {
    return Promise.reject(
      new Error(
        "Shielded signer is disabled. Start the wallet with `make demo`, " +
          "or set WALLET_SIGNER_ENABLED=1 with a Sepolia RPC.",
      ),
    );
  }
  runtimePromise ??= createRuntime().catch((error) => {
    runtimePromise = undefined;
    throw error;
  });
  return runtimePromise;
}

async function approveDraft(runtime: ShieldedRuntime, id: string): Promise<void> {
  const d = runtime.signer.describe(id);
  if (!d || d.status !== "pending_approval") return;
  // One-time id: allowing this card lets the wallet ask for the password
  // that authorises exactly this shielded send.
  const requestId = newRequestId();
  const amount = formatAmount(BigInt(d.amountBase), d.decimals);
  const tokenSymbol = d.tokenSymbol;
  const tokenFee = BigInt(d.maxFeeBase) > 0n ? formatAmount(BigInt(d.maxFeeBase), d.decimals) : undefined;
  const gasAmount = formatAmount(BigInt(d.maxFeeWei), 18);
  const approval = await serializedApproval({
    approvalMode: approvalMode(),
    kind: "transfer_erc20",
    amount,
    tokenSymbol,
    requestedAt: d.expiresAt - runtime.cfg.approvalTimeoutMs,
    recipient: d.recipientAddress,
    contactName: d.recipientLabel,
    recipientSource: d.recipientDisplaySource,
    chainId: d.chainId,
    networkName: `Railgun chain ${d.chainId}`,
    feeEth: gasAmount,
    feeSymbol: "ETH",
    tokenFee: tokenFee ? `${tokenFee} ${tokenSymbol}` : undefined,
    simulation: d.simulation,
    payloadHash: d.hash,
    policyReasons: d.rules,
    warnings: [
      ...(d.recipientWarning ? [d.recipientWarning] : []),
      ...(d.rules.includes("self_sign_links_public_address")
        ? ["Self-signed: your public 0x pays gas and is linked to this private send."]
        : []),
      ...(d.native && d.action === "shield" ? ["Wraps native ETH and shields it (held as WETH inside Railgun)."] : []),
      ...(d.native && d.action === "unshield" ? ["Unwraps and pays native ETH to the recipient."] : []),
      ...(d.swap
        ? [
            `Private swap on ${d.swap.router}: receive at least ${d.swap.minOut} (expected ${d.swap.expectedOut}, slippage ${d.swap.slippage}), reshielded to your 0zk.`,
            d.swap.note,
          ]
        : []),
    ],
    timeoutMs: runtime.cfg.approvalTimeoutMs,
    requestIds: [requestId],
  }).catch((error: unknown) => ({
    allowed: false as const,
    reason: "window_error" as const,
    details: error instanceof Error ? error.message : String(error),
  }));

  if (approval.allowed) {
    // The signer may be unlocked for the session (the Railgun engine needs
    // its key resident), but a signature still takes a fresh wallet password:
    // the approval authorises the action, the password proves local control.
    let authorised = false;
    let detail: string | undefined;
    try {
      const password = await askSecretPrompt({
        purpose: "unlock",
        requestId,
        title: "Wallet password to sign this shielded transaction",
        lines: [`${amount} ${tokenSymbol} to ${d.recipientLabel}`, `Approval code: ${d.hash}`],
        timeoutMs: runtime.cfg.approvalTimeoutMs,
      });
      authorised = await mcpRuntime.vault.verifyPassword(password);
      if (!authorised) detail = "That is not the wallet password.";
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    if (!authorised) {
      runtime.signer.decline(id, { reason: "denied", details: detail ?? "password not confirmed; nothing was signed" });
      return;
    }
    await runtime.signer.approve(id, d.hash);
  } else {
    if (approval.reason !== "denied") {
      console.error(`[pi-wallet-mcp] approval window failed for ${id}: ${approval.reason} ${approval.details ?? ""}`);
    }
    runtime.signer.decline(id, { reason: approval.reason, details: approval.details });
  }
}

async function privacyStatus() {
  try {
    const runtime = await getShielded();
    const unlocked = runtime.signer.isUnlocked();
    let poi: unknown;
    if (unlocked) {
      poi = await runtime.signer.poiSummary().catch((error: unknown) => ({
        mode: runtime.cfg.poiMode,
        error: error instanceof Error ? error.message : String(error),
      }));
    } else {
      poi = { mode: runtime.cfg.poiMode, nodes: runtime.cfg.poiNodes, note: "unlock the signer to see pending POI balances" };
    }
    return reply({
      configured: true,
      enabled: true,
      inProcess: true,
      chainId: runtime.cfg.chainId,
      hasWallet: runtime.signer.hasWallet(),
      unlocked,
      // This is a zero-knowledge (Railgun) wallet with two addresses. Show both
      // when the user asks for their address.
      addresses: {
        private0zk: runtime.signer.railgunAddress() ?? null,
        shieldedPublic0x: runtime.signer.publicAddress() ?? null,
      },
      broadcastMode: runtime.cfg.broadcastMode,
      linkability: linkabilityWarning(runtime.cfg),
      poi,
      transport: runtime.transport,
    });
  } catch (error) {
    return reply(
      {
        configured: false,
        enabled: process.env.WALLET_SIGNER_ENABLED === "1",
        error: error instanceof Error ? error.message : String(error),
      },
      true,
    );
  }
}

async function submitDraft(
  action: ShieldedAction,
  args: { token: string; amount: string; recipient?: string; chainId?: number; waitForFinal?: boolean },
) {
  const wait = args.waitForFinal !== false;
  const recipient = args.recipient?.trim() || (action === "shield" ? "self" : "");
  if (!recipient) {
    return reply(
      {
        status: "failed",
        reasons: ["recipient_required"],
        message:
          action === "unshield"
            ? "unshield needs a public 0x recipient."
            : "private_transfer needs a 0zk recipient or a saved contact with a 0zk address.",
      },
      true,
    );
  }

  try {
    const shielded = await getShielded();
    let target = recipient;
    if (action === "unshield" && recipient.toLowerCase() === "self") {
      // The user's own public 0x of this wallet; never a model-supplied value.
      const own = shielded.signer.publicAddress();
      if (!own) {
        return reply(
          {
            status: "failed",
            reasons: ["own_public_address_unknown"],
            message: "The wallet's public 0x is not known until the shielded wallet is unlocked once; check privacy_status.",
          },
          true,
        );
      }
      return await submitAndMaybeWait(
        shielded,
        {
          action,
          token: args.token,
          amount: args.amount,
          recipient: own,
          chainId: args.chainId ?? shielded.cfg.chainId,
          recipientLabel: "your public 0x",
        },
        wait,
      );
    }
    if (action !== "shield" || recipient !== "self") {
      const contacts = loadContacts(mcpRuntime.config.contactbookFile);
      const resolution = await resolveRecipient(recipient, {
        contacts,
        chainId: shielded.cfg.chainId,
        resolveEns: mcpRuntime.wallet?.resolveName.bind(mcpRuntime.wallet),
        allowNames: true,
        allowRailgun: action !== "unshield",
        // unshield pays a public 0x; shield-to-someone and private_transfer pay a 0zk.
        addressKind: action === "unshield" ? "evm" : "railgun",
      });
      const wrongRoute = resolution.warnings.find(
        (warning) =>
          warning === "public_address_needs_unshield" ||
          warning === "railgun_address_needs_shield_or_private_transfer",
      );
      if (wrongRoute) {
        // Not ambiguous: the address is the wrong kind for this tool. Fail
        // closed and name the tool that pays it.
        return reply({ status: "denied", reasons: [wrongRoute], message: resolutionMessage(resolution) });
      }
      if (resolution.needsClarification || !resolution.address) {
        return reply({
          status: "needs_clarification",
          message: resolutionMessage(resolution),
          options: resolution.candidates.map(
            (candidate) => `${candidate.name} (${candidate.address})`,
          ),
        });
      }
      target = resolution.address;
      const label =
        resolution.source === "ens"
          ? resolution.input
          : resolution.contactName !== "Unverified recipient"
            ? resolution.contactName
            : undefined;
      const source = label
        ? resolution.source === "ens"
          ? "ENS"
          : "contact book, MCP"
        : undefined;
      const input: DraftInput = {
        action,
        token: args.token,
        amount: args.amount,
        recipient: target,
        chainId: args.chainId ?? shielded.cfg.chainId,
        ...(label ? { recipientLabel: label } : {}),
        ...(source ? { resolutionSource: source } : {}),
      };
      return await submitAndMaybeWait(shielded, input, wait);
    }
    const input: DraftInput = {
      action,
      token: args.token,
      amount: args.amount,
      recipient: target,
      chainId: args.chainId ?? shielded.cfg.chainId,
    };
    return await submitAndMaybeWait(shielded, input, wait);
  } catch (error) {
    return reply(
      {
        status: "failed",
        reasons: ["shielded_unavailable"],
        message: error instanceof Error ? error.message : String(error),
      },
      true,
    );
  }
}

async function privateBalances() {
  try {
    const runtime = await getShielded();
    if (!runtime.signer.isUnlocked()) {
      return reply({ status: "locked", message: "Ask the user to unlock the shielded signer first." }, true);
    }
    const disclosure = mcpRuntime.policy?.policy.disclosure;
    const balances = await runtime.signer.balances();
    if (disclosure && !disclosure.showBalanceToModel) {
      return reply({
        hidden: true,
        reason: "policy disclosure hides balances from the model (showBalanceToModel: false)",
        tokens: balances.map((b) => b.symbol),
      });
    }
    return reply({
      chainId: runtime.cfg.chainId,
      // spendable: usable now; clearing: shield pending / waiting for POI.
      balances,
      note: "ETH and WETH share one shielded pool (Railgun holds ETH as WETH).",
    });
  } catch (error) {
    return reply(
      {
        status: "failed",
        reasons: ["shielded_unavailable"],
        message: error instanceof Error ? error.message : String(error),
      },
      true,
    );
  }
}

async function privateSwap(args: {
  tokenIn: string;
  tokenOut: string;
  amount: string;
  slippagePct?: number;
  chainId?: number;
  waitForFinal?: boolean;
}) {
  try {
    const shielded = await getShielded();
    return await submitAndMaybeWait(
      shielded,
      {
        action: "private_swap",
        token: args.tokenIn,
        amount: args.amount,
        recipient: "self",
        chainId: args.chainId ?? shielded.cfg.chainId,
        tokenOut: args.tokenOut,
        slippageBps: Math.round((args.slippagePct ?? 0.5) * 100),
      },
      args.waitForFinal !== false,
    );
  } catch (error) {
    return reply(
      { status: "failed", reasons: ["shielded_unavailable"], message: error instanceof Error ? error.message : String(error) },
      true,
    );
  }
}

async function draftStatus(id: string) {
  try {
    const runtime = await getShielded();
    return reply(await runtime.signer.refreshStatus(id));
  } catch (error) {
    return reply(
      {
        status: "failed",
        reasons: ["shielded_unavailable"],
        message: error instanceof Error ? error.message : String(error),
      },
      true,
    );
  }
}

/**
 * Unlock the shielded signer for this session.
 *
 * The Railgun engine needs its encryption key resident to load the wallet and
 * scan balances, so this is the one place where a secret outlives a single
 * operation - and it still requires a visible approval and a passphrase typed
 * into the masked prompt, and it still re-locks on the idle timer. Nothing is
 * signed by unlocking; shielded sends go through their own approval.
 */
async function privacyUnlock() {
  try {
    const runtime = await getShielded();
    if (runtime.signer.isUnlocked()) {
      return reply({ unlocked: true, note: "The shielded signer was already unlocked." });
    }
    if (!runtime.signer.hasWallet()) {
      return reply(
        {
          unlocked: false,
          status: "no_wallet",
          message: "There is no shielded wallet yet. Run `pi-wallet init` or `pi-wallet restore` in a terminal.",
        },
        true,
      );
    }
    const requestId = newRequestId();
    const approval = await serializedApproval({
      approvalMode: approvalMode(),
      kind: "agent_action",
      actionTitle: "Unlock the shielded wallet",
      actionLines: [
        "Loads your Railgun wallet so its private balances can be read.",
        "Nothing is signed or sent by unlocking.",
        `It locks itself again after ${Math.round(runtime.cfg.idleLockMs / 60_000)} minutes of inactivity.`,
        "You will be asked for your wallet password next.",
      ],
      amount: "0",
      tokenSymbol: "ETH",
      requestedAt: Date.now(),
      recipient: runtime.signer.publicAddress() ?? "-",
      contactName: "shielded wallet",
      chainId: runtime.cfg.chainId,
      networkName: `Railgun chain ${runtime.cfg.chainId}`,
      feeEth: "0",
      feeSymbol: "ETH",
      payloadHash: requestId,
      policyReasons: [],
      warnings: [],
      timeoutMs: runtime.cfg.approvalTimeoutMs,
      requestIds: [requestId],
    }).catch((error: unknown) => ({
      allowed: false as const,
      reason: "window_error" as const,
      details: error instanceof Error ? error.message : String(error),
    }));
    if (!approval.allowed) {
      return reply({ unlocked: false, status: "declined", reason: approval.reason }, true);
    }
    const password = await askSecretPrompt({
      purpose: "unlock",
      requestId,
      title: "Wallet password to unlock the shielded wallet",
      lines: ["Loads your Railgun wallet. Nothing is signed."],
      timeoutMs: runtime.cfg.approvalTimeoutMs,
    });
    // The password opens the vault; the vault yields the signer's secret.
    await mcpRuntime.vault.withShieldedSecret(password, (secret) => runtime.signer.unlock(secret));
    return reply({
      unlocked: true,
      addresses: {
        private0zk: runtime.signer.railgunAddress(),
        shieldedPublic0x: runtime.signer.publicAddress(),
      },
    });
  } catch (error) {
    // Never interpolate the passphrase; `error.message` here is either a
    // prompt outcome or the signer's own "wrong passphrase".
    return reply(
      {
        unlocked: false,
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
      },
      true,
    );
  }
}

export function registerShieldedTools(server: McpServer): void {
  server.registerTool(
    "privacy_unlock",
    {
      description:
        "Unlock the shielded Railgun wallet for this session so its private balances can be read and private actions prepared.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger when `privacy_status` reports `unlocked: false` and the user asks for anything shielded.\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. This opens a human approval, then asks the user for their wallet password locally. The agent never sees the password.\n" +
        "2. Nothing is signed or sent by unlocking.\n" +
        "3. The signer locks itself again when idle; call this again if it does.",
      inputSchema: {},
    },
    async () => privacyUnlock(),
  );

  server.registerTool(
    "privacy_status",
    {
      description:
        "Inspect the shielded Railgun signer (this is a zero-knowledge wallet): its addresses (`addresses.private0zk` to receive private transfers, `addresses.shieldedPublic0x`), whether it is enabled and unlocked, the Tor transport, the broadcast mode (`public_wallet` self-signing links your 0x; `broadcaster` does not), and POI (Proof of Innocence) mode plus balances still waiting on POI.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger whenever the user asks about private transactions, Railgun zero-knowledge mode, Tor anonymity, or BEFORE initiating any shielded operation (`shield`, `private_transfer`, `unshield`).\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Diagnostic Check: Always check `privacy_status` before attempting shielded actions to prevent avoidable failures.\n" +
        "2. State Inspection: Check `enabled`, `unlocked`, `broadcastMode`, `linkability`, `transport`, and `poi` (`mode`, `pendingByToken`, `pendingSpentProofs`).\n" +
        "   If `linkability` is set, tell the user that a private send will be linked to their public 0x address.\n" +
        "3. Actionable Guidance: If `unlocked: false`, inform the user that the private signer is locked and needs to be unlocked. If `transport.tor: false`, warn that private operations fail closed without Tor to prevent IP exposure.\n" +
        "4. Safe Operation: Strictly read-only; never exposes keys, seeds, or sensitive tokens.",
    },
    async () => privacyStatus(),
  );

  server.registerTool(
    "shield",
    {
      description:
        "Deposit tokens from the public 0x EVM account into the shielded Railgun zero-knowledge pool, converting public balances into private shielded funds.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger when the user asks to shield tokens, make funds private, or deposit into the Railgun pool (e.g., 'shield 20 USDC', 'make my funds private', 'deposit into Railgun pool').\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Distinguish Action: Shielding moves public 0x funds INTO the private pool. Do not confuse with `private_transfer` (private-to-private) or `unshield` (withdrawing back to public).\n" +
        "2. Parameters: Specify `token` and `amount`. `recipient` defaults to the user's own shielded 0zk address if omitted or set to 'self'.\n" +
        "3. Mandatory Confirmation: Shielding touches public funds, so it ALWAYS opens a local human confirmation prompt. Payment approvals are automatically queued so the agent does not need to repeat requests unless specified.\n" +
        "4. Outcome: " + WAIT_GUIDANCE,
      inputSchema: {
        token: z
          .string()
          .describe(
            "Token symbol to shield (e.g., 'USDC', 'WETH', or 'ETH' to wrap and shield native ETH). " +
            "Thought process: Verify user has public balance of this token before shielding."
          ),
        amount: z
          .string()
          .describe(
            "Decimal amount to deposit into the shielded pool (e.g., '20'). " +
            "Thought process: Ensure amount is formatted as a decimal string."
          ),
        recipient: z
          .string()
          .optional()
          .describe(
            "Optional target 0zk shielded address. Defaults to user's own shielded address ('self') if omitted. " +
            "Thought process: Leave empty or 'self' to fund your own shielded balance."
          ),
        chainId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Target EVM chain ID. Thought process: Defaults to signer's configured chain if omitted."
          ),
        waitForFinal: waitForFinalSchema,
      },
    },
    async (args) => submitDraft("shield", args),
  );

  server.registerTool(
    "private_transfer",
    {
      description:
        "Execute a zero-knowledge private transfer of shielded tokens entirely within the Railgun privacy pool to a 0zk address or a saved contact that has a 0zk address.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger when the user wants to send tokens privately, anonymously, or without revealing sender/recipient on-chain (e.g., 'send 10 USDC privately to Bob', 'private transfer to 0zk...').\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Prerequisite: Funds must ALREADY be inside the shielded pool. If the user only has public funds, they must `shield` first.\n" +
        "2. Recipient: Must be a Railgun 0zk address or a saved contact with a 0zk address (`list_contacts` shows `addressKind`). A 0x address or ENS name cannot receive a private transfer: use `unshield` to pay it from shielded funds. If a name has only a 0x contact, the tool asks and offers 0zk contacts with a similar name (e.g. 'Alice Private').\n" +
        "3. Check Signer: Ensure `privacy_status` shows signer is unlocked.\n" +
        "4. ZK Proof & Confirmation: Publishes only a zero-knowledge proof. New or over-limit recipients trigger a local confirmation prompt. Payment approvals are automatically queued so the agent does not need to repeat requests unless specified.\n" +
        "5. Outcome: " + WAIT_GUIDANCE,
      inputSchema: {
        token: z
          .string()
          .describe(
            "Token symbol to transfer privately from the shielded pool (e.g., 'USDC'). " +
            "Thought process: Token must already be held in shielded balance."
          ),
        amount: z
          .string()
          .describe(
            "Decimal amount to send privately (e.g., '10'). " +
            "Thought process: Ensure within private policy spending limits."
          ),
        recipient: z
          .string()
          .optional()
          .describe(
            "Recipient 0zk Railgun address or saved contact name with a 0zk address. " +
            "Thought process: Must resolve to a valid 0zk address. For public 0x addresses, use prepare_payment or unshield instead."
          ),
        chainId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Target EVM chain ID. Thought process: Defaults to signer's configured chain if omitted."
          ),
        waitForFinal: waitForFinalSchema,
      },
    },
    async (args) => submitDraft("private_transfer", args),
  );

  server.registerTool(
    "unshield",
    {
      description:
        "Withdraw tokens from the private Railgun shielded pool back to a public EVM 0x address. Reveals destination address and amount on-chain.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger when the user asks to unshield funds, withdraw from Railgun, or send private funds to a public Ethereum address (e.g., 'unshield 15 USDC to 0x123...', 'withdraw private funds to my public wallet').\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Privacy Implication: Unshielding exits the privacy pool. It publicizes the recipient address and amount on the blockchain. Warn the user if they intended a private transfer.\n" +
        "2. Recipient: Must be a public 0x address, ENS name, or saved contact with a 0x address (NOT a 0zk address; use `private_transfer` for that). Use 'self' to withdraw to the user's own public 0x.\n" +
        "3. Approval Requirement: Always requires human confirmation because it de-anonymizes funds upon exit. Payment approvals are automatically queued so the agent does not need to repeat requests unless specified.\n" +
        "4. Outcome: " + WAIT_GUIDANCE,
      inputSchema: {
        token: z
          .string()
          .describe(
            "Token symbol to unshield (e.g., 'USDC', 'WETH', or 'ETH' to receive native ETH). " +
            "Thought process: Must be currently held in the shielded pool."
          ),
        amount: z
          .string()
          .describe("Decimal amount to unshield (e.g., '15')."),
        recipient: z
          .string()
          .optional()
          .describe(
            "Public EVM 0x address, ENS name, saved contact, or 'self' (the user's own public 0x) that receives the unshielded funds. " +
            "Thought process: Must be a public 0x address, not a 0zk address."
          ),
        chainId: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Target EVM chain ID. Thought process: Defaults to signer's configured chain if omitted."
          ),
        waitForFinal: waitForFinalSchema,
      },
    },
    async (args) => submitDraft("unshield", args),
  );

  server.registerTool(
    "private_swap",
    {
      description:
        "Swap shielded tokens privately inside Railgun (like Railway): one zero-knowledge transaction unshields to Railgun's RelayAdapt, swaps on the pinned Uniswap V2 router, and reshields the output to your own 0zk. The signer quotes on-chain and the minimum output is part of what the user approves.\n\n" +
        "WHEN TO USE: the user wants to trade shielded funds without moving them to a public address (e.g. 'privately swap 0.01 WETH to USDC').\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Funds must be spendable in the pool (`private_balances`). ETH is held as WETH: swap from or to WETH.\n" +
        "2. Always opens an approval window. While the broadcaster is off it is self-signed and linked to the public 0x.\n" +
        "3. Railgun charges 0.25% to unshield and 0.25% to reshield, on top of the 0.3% pool fee.\n" +
        "4. Outcome: " + WAIT_GUIDANCE,
      inputSchema: {
        tokenIn: z.string().describe("Shielded token to sell, e.g. 'WETH' or 'USDC'."),
        tokenOut: z.string().describe("Token to receive back into the pool, e.g. 'USDC'."),
        amount: z.string().describe("Decimal amount of tokenIn, e.g. '0.01'."),
        slippagePct: z.number().min(0).max(5).optional().describe("Max slippage in percent (0-5), default 0.5."),
        chainId: z.number().int().positive().optional(),
        waitForFinal: waitForFinalSchema,
      },
    },
    async (args) => privateSwap(args),
  );

  server.registerTool(
    "private_balances",
    {
      description:
        "Read shielded Railgun balances per token: `public` (on your 0x), `shielded` total, `spendable` now, and `clearing` (shield pending or waiting for Proof of Innocence).\n\n" +
        "WHEN TO USE:\n" +
        "- The user asks how much they hold privately, or before `private_transfer`/`unshield` to check the spendable amount.\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Needs an unlocked signer (see `privacy_status`).\n" +
        "2. Only `spendable` can be sent; `clearing` becomes spendable after POI.\n" +
        "3. If the result says `hidden`, the policy hides balances from you; do not guess them.\n" +
        "4. Read-only. Scanning can take a while on first use.",
      inputSchema: {},
    },
    async () => privateBalances(),
  );

  server.registerTool(
    "private_draft_status",
    {
      description:
        "Poll the real-time status of a shielded-signer draft created by shield, private_transfer, or unshield until it reaches final resolution.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger immediately after calling `shield`, `private_transfer`, or `unshield`.\n" +
        "- Also use when the user asks about the progress of a private transaction or ZK proof generation.\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. ID Verification: Provide the 24-character hex draft `id`.\n" +
        "2. Lifecycle Tracking: `pending_approval` -> `generating_proof` (with `proofProgress` 0..1) -> `sending` -> `submitted` (broadcast, waiting for the receipt) -> `confirmed`. Terminal failures: `declined`, `denied`, `expired`, `failed` (a reverted receipt adds the rule `reverted_onchain`).\n" +
        "3. User Communication: ZK proof generation can take tens of seconds; report progress, then the final result with `txHash`. Polling a `submitted` draft re-checks its receipt.",
      inputSchema: {
        id: z
          .string()
          .regex(/^[0-9a-f]{24}$/, "draft id is 24 lowercase hex characters")
          .describe(
            "24-character hexadecimal draft ID returned by shield, private_transfer, or unshield. " +
            "Thought process: Poll this ID until status reaches a terminal state (confirmed, declined, denied, failed, expired)."
          ),
      },
    },
    async ({ id }) => draftStatus(id),
  );
}
