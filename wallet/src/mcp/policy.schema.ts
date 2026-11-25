import { z } from "zod";

const Wei = z.string().regex(/^\d+$/, "wei must be a non-negative integer string");
const Address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "expected a 0x address");

const TokenSchema = z
  .object({
    chainId: z.number().int().positive(),
    address: Address,
    symbol: z.string().min(1).max(16),
    decimals: z.number().int().min(0).max(36),
    maxPerTx: Wei,
    maxDaily: Wei,
  })
  .strict();

const SessionSchema = z
  .object({
    id: z.string().min(1).max(64),
    actions: z.array(z.enum(["transfer_eth", "transfer_erc20"])).min(1),
    token: z.string().min(1).max(16).default("ETH"),
    chainId: z.number().int().positive().optional(),
    capWei: Wei,
    perTxCapWei: Wei,
    startsAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
    revokedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

const DisclosureSchema = z
  .object({
    showBalanceToModel: z.boolean(),
    showHistoryToModel: z.boolean(),
    maskAddressesInToolOutput: z.boolean(),
    fetchAvatars: z.boolean().optional(),
  })
  .strict();

const Decimal = z.string().regex(/^\d+(?:\.\d+)?$/, "expected a non-negative decimal string");

/**
 * Agent-wallet controls (MetaMask Agent Wallet parity). Optional so policies
 * signed before it existed still verify; absent means guard mode with no
 * allowlist, no prices, and a 0 USD outflow budget (see agent/policy-agent.ts).
 */
export const AgentPolicySchema = z
  .object({
    /** guard: allowlists + rolling outflow are enforced. beast: they become warnings. */
    mode: z.enum(["guard", "beast"]),
    allowlists: z
      .object({
        /** Contracts/EOAs the agent may call or pay. Verified contacts are always allowed. */
        addresses: z.array(Address),
        /** Extra ERC-20 recipients (e.g. an exchange deposit address). */
        tokenRecipients: z.array(Address),
      })
      .strict(),
    outflow: z
      .object({
        windowHours: z.number().int().min(1).max(168),
        limitUsd: Decimal,
      })
      .strict(),
    /** Local, signed price table: USD per whole token, keyed by symbol. No external API. */
    prices: z.record(z.string().min(1).max(16), Decimal),
    /** Addresses that are always refused (local threat list). */
    // Optional, never defaulted: the MAC covers the parsed body, so defaults would break external signers.
    denylist: z.array(Address).optional(),
    /**
     * Swap routers and yield vaults the agent may use, signed by the human so
     * the model can never substitute its own router. uniswap_v2: Router02
     * interface (the local devnet AMM or a real V2 router). erc4626: a vault.
     */
    venues: z
      .array(
        z
          .object({
            chainId: z.number().int().positive(),
            kind: z.enum(["uniswap_v2", "erc4626"]),
            name: z.string().min(1).max(40),
            address: Address,
          })
          .strict(),
      )
      .optional(),
    /**
     * MetaMask Delegation Framework deployment (DelegationManager,
     * EIP7702StatelessDeleGator, caveat enforcers) the wallet may upgrade to
     * and sign delegations for. Signed so the model cannot swap in its own.
     */
    delegation: z
      .object({
        chainId: z.number().int().positive(),
        delegationManager: Address,
        statelessDeleGator: Address,
        enforcers: z.record(z.string().min(1).max(64), Address),
      })
      .strict()
      .optional(),
  })
  .strict();

export type AgentPolicy = z.infer<typeof AgentPolicySchema>;

export const PolicySchema = z
  .object({
    version: z.literal(1),
    chains: z.array(z.number().int().positive()).min(1),
    perTxCapWei: Wei,
    dailyCapWei: Wei,
    feeCapWei: Wei,
    tokens: z.array(TokenSchema),
    autoApproveBelowWei: Wei,
    contacts: z.object({ allowUnverified: z.boolean() }).strict(),
    sessions: z.array(SessionSchema),
    disclosure: DisclosureSchema,
    agent: AgentPolicySchema.optional(),
  })
  .strict()
  .superRefine((policy, ctx) => {
    if (policy.chains.length <= 1) return;
    policy.sessions.forEach((session, index) => {
      if (session.chainId === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["sessions", index, "chainId"],
          message: "chainId is required when the policy allows multiple chains",
        });
      }
    });
  });

export type Policy = z.infer<typeof PolicySchema>;
export type PolicyToken = z.infer<typeof TokenSchema>;
export type PolicySession = z.infer<typeof SessionSchema>;
export type Disclosure = z.infer<typeof DisclosureSchema>;

export type PolicyAction = "allow" | "clarify" | "deny";

export interface PolicyDecision {
  action: PolicyAction;
  reasons: string[];
}

export interface PaymentProposal {
  kind: "transfer_eth" | "transfer_erc20";
  token: string;
  amountWei: bigint;
  recipient: string;
  sessionId?: string;
}

export interface EvaluationContext {
  chainId: number;
  feeWei: bigint;
  recipientConfirmed: boolean;
  spentTodayWei: bigint;
  reservedWei: bigint;
  sessionSpentWei: bigint;
  sessionReservedWei: bigint;
  now: number;
}

/**
 * Deterministic, side-effect-free policy evaluation.
 *
 * Check order is fixed on purpose: chain, token, amount, per-tx, daily, fee,
 * session, counterparty, disclosure. Every deny returns machine-readable
 * reasons so the model can re-ask the user instead of guessing.
 */
export function evaluatePolicy(
  proposal: PaymentProposal,
  policy: Policy,
  ctx: EvaluationContext,
): PolicyDecision {
  const deny: string[] = [];
  const ask: string[] = [];

  if (!policy.chains.includes(ctx.chainId)) deny.push("chain_not_allowed");

  const token =
    proposal.kind === "transfer_erc20"
      ? policy.tokens.find(
          (entry) =>
            entry.chainId === ctx.chainId &&
            entry.symbol.toUpperCase() === proposal.token.toUpperCase(),
        )
      : undefined;
  if (proposal.kind === "transfer_erc20" && !token) deny.push("token_not_allowed");

  if (proposal.amountWei <= 0n) deny.push("bad_amount");

  const perTxCap =
    proposal.kind === "transfer_eth"
      ? BigInt(policy.perTxCapWei)
      : token
        ? BigInt(token.maxPerTx)
        : 0n;
  if (token && BigInt(token.maxPerTx) === 0n) {
    deny.push("token_disabled");
  } else if (proposal.amountWei > perTxCap) {
    deny.push("per_tx_cap");
  }

  const dailyCap =
    proposal.kind === "transfer_eth"
      ? BigInt(policy.dailyCapWei)
      : token
        ? BigInt(token.maxDaily)
        : 0n;
  if (ctx.spentTodayWei + ctx.reservedWei + proposal.amountWei > dailyCap) {
    deny.push("daily_cap");
  }

  if (ctx.feeWei > BigInt(policy.feeCapWei)) deny.push("fee_cap");

  const session = proposal.sessionId
    ? policy.sessions.find((entry) => entry.id === proposal.sessionId)
    : undefined;
  const liveSession =
    session !== undefined &&
    isSessionLive(
      session,
      proposal.kind,
      proposal.token,
      ctx.chainId,
      policy.chains[0]!,
      ctx.now,
    )
      ? session
      : undefined;

  if (proposal.sessionId && !liveSession) deny.push("session_invalid");
  if (liveSession) {
    if (proposal.amountWei > BigInt(liveSession.perTxCapWei)) deny.push("session_per_tx_cap");
    if (
      ctx.sessionSpentWei + ctx.sessionReservedWei + proposal.amountWei >
      BigInt(liveSession.capWei)
    ) {
      deny.push("session_cap");
    }
    if (proposal.amountWei > autoApproveThreshold(policy, proposal, token)) {
      ask.push("above_auto_approve");
    }
  } else {
    ask.push("human_approval_required");
  }

  if (!ctx.recipientConfirmed) {
    if (!policy.contacts.allowUnverified) deny.push("unverified_recipient_blocked");
    else ask.push("unverified_recipient");
  }

  if (deny.length > 0) return { action: "deny", reasons: deny };
  if (ask.length > 0) return { action: "clarify", reasons: ask };
  return { action: "allow", reasons: [] };
}

/**
 * `autoApproveBelowWei` is a wei-denominated amount (18 decimals). ERC-20
 * proposals carry `amountWei` in the token's own base units, so the threshold
 * must be rebased onto the token's decimals before comparing. Without this a
 * demo value of `0.1` wei (1e17) would auto-approve every 6-decimal USDC
 * transfer up to the token cap instead of 0.1 USDC.
 */
function autoApproveThreshold(
  policy: Policy,
  proposal: PaymentProposal,
  token: PolicyToken | undefined,
): bigint {
  const base = BigInt(policy.autoApproveBelowWei);
  if (proposal.kind === "transfer_eth") return base;
  const decimals = token?.decimals ?? 18;
  if (decimals === 18) return base;
  if (decimals > 18) return base * 10n ** BigInt(decimals - 18);
  return base / 10n ** BigInt(18 - decimals);
}

function isSessionLive(
  session: PolicySession,
  kind: PaymentProposal["kind"],
  token: string,
  chainId: number,
  fallbackChainId: number,
  now: number,
): boolean {
  return (
    session.revokedAt === undefined &&
    session.startsAt <= now &&
    session.expiresAt > now &&
    session.actions.includes(kind) &&
    session.token.toUpperCase() === token.toUpperCase() &&
    (session.chainId ?? fallbackChainId) === chainId
  );
}
