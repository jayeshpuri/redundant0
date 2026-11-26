/**
 * Guard/Beast trading modes, allowlists, local prices and the rolling USD
 * outflow limit (MetaMask Agent Wallet parity).
 *
 * Semantics:
 * - malicious (threat check) -> always refused, in every mode.
 * - guard: a network, address or token-recipient outside the allowlists, an
 *   outflow above the rolling limit, or an unpriced outflow -> refused. To go
 *   beyond, the user edits the policy (/policy) or switches to beast mode
 *   (which itself needs approval).
 * - beast: the same findings become warnings shown in the approval window.
 * - Every money-moving or signing action still opens the approval window.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { formatUnits, getAddress } from "ethers";

import type { AgentPolicy, Policy } from "../policy.schema.ts";

export const DEFAULT_AGENT_POLICY: AgentPolicy = {
  mode: "guard",
  allowlists: { addresses: [], tokenRecipients: [] },
  outflow: { windowHours: 24, limitUsd: "0" },
  prices: {},
};

export function agentPolicy(policy: Policy | undefined): AgentPolicy {
  return policy?.agent ?? DEFAULT_AGENT_POLICY;
}

export interface OutflowItem {
  symbol: string;
  /** Base units. */
  amount: bigint;
  decimals: number;
}

export interface AgentCheckInput {
  chainId: number;
  /** Addresses the action sends value to or calls (excluding token contracts in `tokens`). */
  targets: string[];
  /** ERC-20 recipients (transfer/transferFrom targets). */
  tokenRecipients: string[];
  /** Token contracts touched, allowed when they are in the signed policy token list. */
  tokens: string[];
  outflows: OutflowItem[];
  /** Addresses of verified contacts (always allowed). */
  verifiedContacts: string[];
}

export interface AgentCheckResult {
  mode: AgentPolicy["mode"];
  deny: string[];
  warnings: string[];
  outflowUsd: number | undefined;
  windowUsd: number;
  limitUsd: number;
}

const lower = (value: string) => {
  try {
    return getAddress(value).toLowerCase();
  } catch {
    return value.toLowerCase();
  }
};

export function usdValue(item: OutflowItem, prices: Record<string, string>): number | undefined {
  const price = prices[item.symbol.toUpperCase()] ?? prices[item.symbol];
  if (price === undefined) return undefined;
  return Number(formatUnits(item.amount, item.decimals)) * Number(price);
}

export class OutflowLedger {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  entries(): Array<{ ts: number; usd: number; id: string }> {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8")
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          const parsed = JSON.parse(line) as { ts: number; usd: number; id: string };
          return typeof parsed.ts === "number" && typeof parsed.usd === "number" ? [parsed] : [];
        } catch {
          return [];
        }
      });
  }

  windowUsd(windowHours: number, now = Date.now()): number {
    const since = now - windowHours * 3600_000;
    return this.entries()
      .filter((entry) => entry.ts >= since)
      .reduce((sum, entry) => sum + entry.usd, 0);
  }

  record(id: string, usd: number, now = Date.now()): void {
    if (!(usd > 0)) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    appendFileSync(this.file, `${JSON.stringify({ ts: now, usd, id })}\n`, { mode: 0o600 });
  }
}

export function checkAgentPolicy(
  policy: Policy,
  input: AgentCheckInput,
  ledger: OutflowLedger,
  now = Date.now(),
): AgentCheckResult {
  const agent = agentPolicy(policy);
  const findings: string[] = [];
  const denylist = new Set((agent.denylist ?? []).map(lower));
  const deny: string[] = [];

  for (const address of [...input.targets, ...input.tokenRecipients]) {
    if (denylist.has(lower(address))) deny.push(`denylisted_address:${address}`);
  }

  if (!policy.chains.includes(input.chainId)) findings.push(`network_not_allowlisted:${input.chainId}`);

  const allowed = new Set(
    [
      ...agent.allowlists.addresses,
      ...input.verifiedContacts,
      ...policy.tokens.filter((t) => t.chainId === input.chainId).map((t) => t.address),
      // Signed venues (swap routers, vaults) are allowlisted by definition.
      ...(agent.venues ?? []).filter((v) => v.chainId === input.chainId).map((v) => v.address),
      ...(agent.delegation && agent.delegation.chainId === input.chainId ? [agent.delegation.delegationManager] : []),
    ].map(lower),
  );
  for (const target of input.targets) {
    if (!allowed.has(lower(target))) findings.push(`address_not_allowlisted:${target}`);
  }
  for (const token of input.tokens) {
    if (!allowed.has(lower(token))) findings.push(`token_not_in_policy:${token}`);
  }
  const recipients = new Set([...agent.allowlists.tokenRecipients, ...agent.allowlists.addresses, ...input.verifiedContacts].map(lower));
  for (const recipient of input.tokenRecipients) {
    if (!recipients.has(lower(recipient))) findings.push(`token_recipient_not_allowlisted:${recipient}`);
  }

  let outflowUsd: number | undefined = 0;
  for (const item of input.outflows) {
    if (item.amount <= 0n) continue;
    const usd = usdValue(item, agent.prices);
    if (usd === undefined) {
      outflowUsd = undefined;
      findings.push(`unpriced_outflow:${item.symbol}`);
      break;
    }
    outflowUsd += usd;
  }
  const windowUsd = ledger.windowUsd(agent.outflow.windowHours, now);
  const limitUsd = Number(agent.outflow.limitUsd);
  if (outflowUsd !== undefined && outflowUsd > 0 && windowUsd + outflowUsd > limitUsd) {
    findings.push(`outflow_limit:${(windowUsd + outflowUsd).toFixed(2)}>${limitUsd.toFixed(2)}USD/${agent.outflow.windowHours}h`);
  }

  if (agent.mode === "guard") deny.push(...findings);
  return {
    mode: agent.mode,
    deny,
    warnings: agent.mode === "beast" ? findings.map((finding) => `beast_mode:${finding}`) : [],
    outflowUsd,
    windowUsd,
    limitUsd,
  };
}
