import { readFileSync } from "node:fs";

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
import { Signer } from "../shielded/signer.ts";
import { Store } from "../shielded/store.ts";
import {
  assertTransport,
  checkTransport,
  type TransportStatus,
} from "../shielded/tor.ts";
import type { WalletBackend } from "../shielded/wallet/backend.ts";
import { MockBackend } from "../shielded/wallet/mock.ts";

export type ShieldedAction = "shield" | "private_transfer" | "unshield";

interface ShieldedRuntime {
  cfg: SignerConfig;
  signer: Signer;
  transport?: TransportStatus;
}

let runtimePromise: Promise<ShieldedRuntime> | undefined;

function reply(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function resolutionMessage(resolution: Awaited<ReturnType<typeof resolveRecipient>>): string {
  if (resolution.warnings.includes("ens_unresolved")) {
    return `ENS name "${resolution.input}" could not be resolved.`;
  }
  if (resolution.warnings.includes("ens_unresolved_contact")) {
    return `A saved contact for "${resolution.input}" has an ENS name that could not be resolved.`;
  }
  if (resolution.candidates.length > 1) {
    return `More than one contact matches "${resolution.input}". Which one?`;
  }
  return `No contact called "${resolution.input}". Use a 0zk address, an ENS name, or a saved contact.`;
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
    const { RailgunBackend } = await import("../shielded/wallet/railgun.ts");
    backend = new RailgunBackend({
      dir: cfg.dir,
      chainId: cfg.chainId,
      rpcUrls: cfg.rpcUrls,
      simRpc: cfg.simRpc,
      poiNodes: cfg.poiNodes,
      debug: cfg.railgunDebug,
    });
  }
  await backend.start();

  const signer = new Signer(cfg, store, keys, policy, backend);
  let lastExitProof = transport?.exit === "tor" ? Date.now() : 0;
  let lastEndpoint = cfg.torSocks;
  const passphraseFile = process.env.WALLET_SIGNER_PASSPHRASE_FILE;
  if (passphraseFile) {
    if (process.env.WALLET_SIGNER_DEMO !== "1") {
      throw new Error(
        "WALLET_SIGNER_PASSPHRASE_FILE is demo-only. Set WALLET_SIGNER_DEMO=1 for test funds, " +
          "or run `npm run wallet:setup -- create/import` and unlock manually.",
      );
    }
    if (keys.isInitialised() && signer.hasWallet()) {
      const passphrase = readFileSync(passphraseFile, "utf8").trim();
      if (passphrase) await signer.unlock(passphrase);
    }
  }
  const runtime: ShieldedRuntime = { cfg, signer, transport };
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

function getShielded(): Promise<ShieldedRuntime> {
  if (process.env.WALLET_SIGNER_ENABLED !== "1") {
    return Promise.reject(
      new Error(
        "Shielded signer is disabled. Start the private demo with `bash megatron/scripts/demo-private.sh start`, " +
          "or set WALLET_SIGNER_ENABLED=1 with Tor and a local verifying RPC.",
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
    verification: d.recipientWarning ? "unverified" : "user_confirmed",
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
    ],
    timeoutMs: runtime.cfg.approvalTimeoutMs,
  }).catch((error: unknown) => ({
    allowed: false as const,
    reason: "window_error" as const,
    details: error instanceof Error ? error.message : String(error),
  }));

  if (approval.allowed) {
    await runtime.signer.approve(id, d.hash);
  } else {
    runtime.signer.decline(id);
  }
}

async function privacyStatus() {
  try {
    const runtime = await getShielded();
    return reply({
      configured: true,
      enabled: true,
      inProcess: true,
      hasWallet: runtime.signer.hasWallet(),
      unlocked: runtime.signer.isUnlocked(),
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
  args: { token: string; amount: string; recipient?: string; chainId?: number },
) {
  const recipient = args.recipient?.trim() || (action === "shield" ? "self" : "");
  if (!recipient) {
    return reply(
      {
        status: "failed",
        reasons: ["recipient_required"],
        message:
          action === "unshield"
            ? "unshield needs a public 0x recipient."
            : "private_transfer needs a 0zk recipient, an ENS name, or a saved contact.",
      },
      true,
    );
  }

  try {
    const shielded = await getShielded();
    let target = recipient;
    if (action !== "shield" || recipient !== "self") {
      const contacts = loadContacts(mcpRuntime.config.contactbookFile);
      const resolution = await resolveRecipient(recipient, {
        contacts,
        chainId: shielded.cfg.chainId,
        resolveEns: mcpRuntime.wallet?.resolveName.bind(mcpRuntime.wallet),
        allowNames: true,
        allowRailgun: action !== "unshield",
      });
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
      return reply(await shielded.signer.submit(input));
    }
    const input: DraftInput = {
      action,
      token: args.token,
      amount: args.amount,
      recipient: target,
      chainId: args.chainId ?? shielded.cfg.chainId,
    };
    return reply(await shielded.signer.submit(input));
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

async function draftStatus(id: string) {
  try {
    const runtime = await getShielded();
    return reply(runtime.signer.status(id));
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

export function registerShieldedTools(server: McpServer): void {
  server.registerTool(
    "privacy_status",
    {
      description:
        "Inspect the shielded Railgun signer: verify whether the private signer is enabled, locked or unlocked, whether the Tor privacy transport is active, and whether POI (Proof of Innocence) is ready.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger whenever the user asks about private transactions, Railgun zero-knowledge mode, Tor anonymity, or BEFORE initiating any shielded operation (`shield`, `private_transfer`, `unshield`).\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Diagnostic Check: Always check `privacy_status` before attempting shielded actions to prevent avoidable failures.\n" +
        "2. State Inspection: Check `enabled`, `unlocked`, `transport.tor`, and `poi`.\n" +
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
        "4. Follow-up Polling: Extract the returned draft `id` and poll `private_draft_status` until the shielding deposit settles.",
      inputSchema: {
        token: z
          .string()
          .describe(
            "Token symbol to shield (e.g., 'USDC', 'WETH'). " +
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
      },
    },
    async (args) => submitDraft("shield", args),
  );

  server.registerTool(
    "private_transfer",
    {
      description:
        "Execute a zero-knowledge private transfer of shielded tokens entirely within the Railgun privacy pool to a 0zk address, ENS handle, or saved contact.\n\n" +
        "WHEN TO USE:\n" +
        "- Trigger when the user wants to send tokens privately, anonymously, or without revealing sender/recipient on-chain (e.g., 'send 10 USDC privately to Bob', 'private transfer to 0zk...').\n\n" +
        "AGENT THOUGHT PROCESS:\n" +
        "1. Prerequisite: Funds must ALREADY be inside the shielded pool. If the user only has public funds, they must `shield` first.\n" +
        "2. Recipient: Must be a Railgun 0zk address, an ENS name, or a saved contact with a 0zk address. Verify with `resolve_recipient` or `list_contacts` if unsure.\n" +
        "3. Check Signer: Ensure `privacy_status` shows signer is unlocked.\n" +
        "4. ZK Proof & Confirmation: Publishes only a zero-knowledge proof. New or over-limit recipients trigger a local confirmation prompt. Payment approvals are automatically queued so the agent does not need to repeat requests unless specified.\n" +
        "5. Mandatory Polling: Extract returned draft `id` and poll `private_draft_status` until proof generation and broadcasting complete.",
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
            "Recipient 0zk Railgun address, ENS handle, or saved contact name. " +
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
        "2. Recipient: Must be a public 0x address or ENS name (NOT a 0zk address).\n" +
        "3. Approval Requirement: Always requires human confirmation because it de-anonymizes funds upon exit. Payment approvals are automatically queued so the agent does not need to repeat requests unless specified.\n" +
        "4. Follow-up: Extract the draft `id` and poll `private_draft_status` until completion.",
      inputSchema: {
        token: z
          .string()
          .describe(
            "Token symbol to unshield (e.g., 'USDC'). " +
            "Thought process: Must be currently held in the shielded pool."
          ),
        amount: z
          .string()
          .describe("Decimal amount to unshield (e.g., '15')."),
        recipient: z
          .string()
          .optional()
          .describe(
            "Public EVM 0x address (or ENS name) that receives the unshielded funds. " +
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
      },
    },
    async (args) => submitDraft("unshield", args),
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
        "2. Lifecycle Tracking: Follow draft through `pending_approval` -> `approved` -> `generating_proof` -> `sent` (or terminal failures like `declined`, `failed`, `expired`).\n" +
        "3. User Communication: Inform the user when proof generation begins (this can take several seconds for ZK SNARKs) and report the final result upon completion.",
      inputSchema: {
        id: z
          .string()
          .regex(/^[0-9a-f]{24}$/, "draft id is 24 lowercase hex characters")
          .describe(
            "24-character hexadecimal draft ID returned by shield, private_transfer, or unshield. " +
            "Thought process: Poll this ID until status reaches a terminal state (sent, declined, failed, expired)."
          ),
      },
    },
    async ({ id }) => draftStatus(id),
  );
}
