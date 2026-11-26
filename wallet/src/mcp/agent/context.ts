/**
 * Shared pipeline for agent-wallet actions.
 *
 * executeCalls(): decode -> threat check -> guard/beast policy -> simulate ->
 * one approval window covering every call -> send each (signed fields
 * re-checked by NormalWallet.sendApproved) -> wait for receipts -> record
 * outflow, audit and the persisted request. Fails closed at every step.
 */
import { join } from "node:path";
import { Interface, formatEther, formatUnits, getAddress, keccak256, concat, type JsonRpcProvider } from "ethers";

import { serializedApproval, type ApprovalResult } from "../approval.ts";
import { tokensForChain } from "../catalogs.ts";
import { loadContacts } from "../contacts.ts";
import { auditBase, maybeMask, refreshPolicy, runtime, safeAudit } from "../state.ts";
import type { NormalWallet, PreparedPayment } from "../wallet.ts";
import { paymentIntentHash } from "../wallet.ts";
import { AccountStore } from "./accounts.ts";
import { decodeCalldata, type DecodedCall } from "./decode.ts";
import { batchCalldata } from "./delegation.ts";
import { agentPolicy, checkAgentPolicy, OutflowLedger, usdValue, type OutflowItem } from "./policy-agent.ts";
import { RequestStore, type AgentRequest, type RequestKind } from "./requests.ts";
import { describeChanges, simulateCall } from "./simulate.ts";
import { assessCall, type ThreatResult } from "./threat.ts";

export const requests = new RequestStore(process.env.WALLET_REQUESTS_FILE ?? join(runtime.config.walletDir, "requests.jsonl"));
export const outflow = new OutflowLedger(process.env.WALLET_OUTFLOW_FILE ?? join(runtime.config.walletDir, "outflow.jsonl"));
export const accounts = new AccountStore(runtime.config);

export function reply(value: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Wallet + verified policy, or a reason to refuse. */
export function ready(): { wallet: NormalWallet; policy: NonNullable<ReturnType<typeof refreshPolicy>> } | { error: string } {
  const wallet = runtime.wallet;
  if (!wallet) return { error: runtime.startupError ?? "wallet unavailable" };
  if (!wallet.connected) return { error: wallet.error ?? "wallet is not connected to an RPC" };
  const policy = refreshPolicy();
  if (!policy) return { error: `no valid signed policy (${runtime.policyError ?? "missing"}); every action is refused` };
  return { wallet, policy };
}

export function verifiedContactAddresses(): string[] {
  try {
    return loadContacts(runtime.config.contactbookFile)
      .filter((contact) => contact.verification === "user_confirmed" && /^0x[0-9a-fA-F]{40}$/.test(contact.address))
      .map((contact) => contact.address);
  } catch {
    return [];
  }
}

export interface TokenRef {
  symbol: string;
  address: string;
  decimals: number;
  inPolicy: boolean;
}

/** Policy tokens first, then the catalog; native is "native". */
export function knownTokens(chainId: number): TokenRef[] {
  const policyTokens = (runtime.policy?.policy.tokens ?? []).filter((token) => token.chainId === chainId);
  const out: TokenRef[] = policyTokens.map((token) => ({ symbol: token.symbol, address: getAddress(token.address), decimals: token.decimals, inPolicy: true }));
  for (const token of tokensForChain(chainId)) {
    if (!out.some((existing) => existing.address.toLowerCase() === token.address.toLowerCase() || existing.symbol === token.symbol)) {
      out.push({ symbol: token.symbol, address: getAddress(token.address), decimals: token.decimals, inPolicy: false });
    }
  }
  return out;
}

export function findToken(chainId: number, symbolOrAddress: string): TokenRef | undefined {
  const needle = symbolOrAddress.trim();
  return knownTokens(chainId).find(
    (token) => token.symbol.toUpperCase() === needle.toUpperCase() || token.address.toLowerCase() === needle.toLowerCase(),
  );
}

export function symbolOf(chainId: number, address: string): string {
  return findToken(chainId, address)?.symbol ?? maybeMask(address) ?? address;
}

export interface HumanQuestion {
  title: string;
  lines: string[];
  amount?: string;
  symbol?: string;
  counterparty: string;
  counterpartyLabel: string;
  chainId: number;
  networkName: string;
  feeEth?: string;
  simulation?: string;
  payloadHash: string;
  reasons: string[];
  warnings: string[];
}

export async function askHuman(question: HumanQuestion): Promise<ApprovalResult> {
  return serializedApproval({
    approvalMode: runtime.config.approvalMode,
    kind: "agent_action",
    actionTitle: question.title.slice(0, 80),
    actionLines: question.lines.slice(0, 30).map((line) => line.slice(0, 300)),
    amount: question.amount ?? "0",
    tokenSymbol: (question.symbol ?? "ETH").slice(0, 16),
    requestedAt: Date.now(),
    recipient: question.counterparty.slice(0, 120),
    contactName: question.counterpartyLabel.slice(0, 120),
    verification: "unverified",
    chainId: question.chainId,
    networkName: question.networkName.slice(0, 80),
    feeEth: question.feeEth ?? "0",
    feeSymbol: "ETH",
    simulation: question.simulation?.slice(0, 300),
    payloadHash: question.payloadHash,
    policyReasons: question.reasons.slice(0, 20).map((reason) => reason.slice(0, 200)),
    warnings: question.warnings.slice(0, 20).map((warning) => warning.slice(0, 200)),
    timeoutMs: runtime.config.approvalTimeoutMs,
  }).catch((error: unknown) => ({ allowed: false, reason: "window_error" as const, details: errorText(error) }));
}

export interface CallSpec {
  to: string;
  data: string;
  value: bigint;
  /** Set when the call only works after the previous call is mined (e.g. swap after approve). */
  dependsOnPrevious?: boolean;
  /** Gas cap for dependent calls, which cannot be estimated up front. */
  gasLimit?: bigint;
  label?: string;
}

export interface ExecuteOptions {
  kind: RequestKind;
  title: string;
  intent?: string;
  summary: string;
  calls: CallSpec[];
  outflows: OutflowItem[];
  tokenRecipients?: string[];
  /** Extra counterparties that must be allowlisted (approve spender, vault, router). */
  counterparties?: string[];
  extraLines?: string[];
  result?: Record<string, unknown>;
}

export interface ExecuteResult {
  request: AgentRequest;
  ok: boolean;
}

const ERC20_IFACE = new Interface(["function transfer(address to, uint256 amount)", "function transferFrom(address from, address to, uint256 amount)"]);

async function hasCode(provider: JsonRpcProvider, address: string): Promise<boolean> {
  const code = await provider.getCode(address).catch(() => "0x");
  return Boolean(code) && code !== "0x";
}

export async function executeCalls(options: ExecuteOptions): Promise<ExecuteResult> {
  const state = ready();
  if ("error" in state) {
    const request = requests.create({
      kind: options.kind, chainId: runtime.wallet?.chainId ?? 0, account: runtime.wallet?.address ?? "",
      intent: options.intent, summary: options.summary, reasons: ["wallet_unavailable"], warnings: [], state: "denied", error: state.error,
    });
    return { request, ok: false };
  }
  const { wallet, policy } = state;
  const provider = wallet.readProvider();
  const chainId = wallet.chainId;
  const agent = agentPolicy(policy.policy);
  const verified = verifiedContactAddresses();
  const allow = new Set(
    [
      ...agent.allowlists.addresses,
      ...verified,
      ...policy.policy.tokens.filter((t) => t.chainId === chainId).map((t) => t.address),
      ...(agent.venues ?? []).filter((v) => v.chainId === chainId).map((v) => v.address),
      ...(agent.delegation && agent.delegation.chainId === chainId ? [agent.delegation.delegationManager] : []),
    ].map((a) => a.toLowerCase()),
  );
  const deny = new Set((agent.denylist ?? []).map((a) => a.toLowerCase()));

  const decoded: DecodedCall[] = [];
  const threats: ThreatResult[] = [];
  const tokenRecipients = new Set(options.tokenRecipients ?? []);
  const tokens = new Set<string>();
  const targets = new Set<string>(options.counterparties ?? []);
  for (const call of options.calls) {
    const d = decodeCalldata(call.data);
    decoded.push(d);
    const targetHasCode = await hasCode(provider, call.to);
    const spenderHasCode = d.spender ? await hasCode(provider, d.spender) : undefined;
    threats.push(
      assessCall({
        to: call.to, data: call.data, value: call.value, decoded: d, targetHasCode, spenderHasCode,
        isAllowed: (a) => allow.has(a.toLowerCase()),
        isDenied: (a) => deny.has(a.toLowerCase()),
      }),
    );
    if (d.transfer) {
      tokenRecipients.add(d.transfer.to);
      tokens.add(call.to);
    } else if (d.name?.startsWith("ERC20.") || d.name?.startsWith("Permit2.")) {
      tokens.add(call.to);
    } else if (call.data !== "0x" || call.value > 0n) {
      targets.add(call.to);
    }
    if (d.spender) targets.add(d.spender);
  }

  const check = checkAgentPolicy(policy.policy, {
    chainId,
    targets: [...targets],
    tokenRecipients: [...tokenRecipients],
    tokens: [...tokens],
    outflows: options.outflows,
    verifiedContacts: verified,
  }, outflow);

  const malicious = threats.flatMap((threat) => (threat.level === "malicious" ? threat.reasons : []));
  const flagged = threats.flatMap((threat) => (threat.level === "flagged" ? threat.reasons : []));
  const denyReasons = [...malicious.map((reason) => `malicious:${reason}`), ...check.deny];

  // Native value against the signed per-transaction cap.
  for (const call of options.calls) {
    if (call.value > BigInt(policy.policy.perTxCapWei)) denyReasons.push(`native_value_above_per_tx_cap:${formatEther(call.value)}`);
  }

  const base = {
    kind: options.kind, chainId, account: wallet.address, intent: options.intent, summary: options.summary,
    warnings: [...flagged, ...check.warnings],
  };
  if (denyReasons.length) {
    const request = requests.create({ ...base, reasons: denyReasons, state: "denied", error: "refused by threat check or policy" });
    safeAudit({ ...auditBase(request.pollingId), event: "agent_denied", proposal: { kind: options.kind, summary: options.summary }, error: denyReasons.join(",") });
    return { request, ok: false };
  }

  // With an EIP-7702 smart account (the signed EIP7702StatelessDeleGator),
  // several calls go out as ONE atomic self-call in batch mode, so an
  // approval can never be left dangling without its swap/deposit.
  let sendCalls: CallSpec[] = options.calls;
  let batched = false;
  const smart = agent.delegation;
  if (options.calls.length > 1 && smart && smart.chainId === chainId) {
    const implementation = await wallet.delegatedImplementation().catch(() => undefined);
    if (implementation && implementation === getAddress(smart.statelessDeleGator)) {
      sendCalls = [{
        to: wallet.address,
        value: 0n, // inner calls spend the account's own balance
        data: batchCalldata(options.calls.map((call) => ({ to: call.to, value: call.value, data: call.data }))),
        label: `atomic batch of ${options.calls.length} calls`,
      }];
      batched = true;
    }
  }

  // Simulate independent calls and prepare all of them.
  const prepared: PreparedPayment[] = [];
  const simLines: string[] = [];
  let simulationNote = batched ? "whole batch simulated atomically" : "simulated locally";
  for (const [index, call] of sendCalls.entries()) {
    if (call.dependsOnPrevious) {
      simulationNote = "first call simulated; later calls run after it is mined (gas capped)";
      prepared.push(await wallet.prepareCall({ to: call.to, data: call.data, value: call.value, gasLimit: call.gasLimit ?? 300_000n }));
      continue;
    }
    const sim = await simulateCall(provider, { from: wallet.address, to: call.to, data: call.data, value: call.value });
    if (!sim.ok) {
      const request = requests.create({ ...base, reasons: [`simulation_failed:${sim.reason}`], state: "failed", error: sim.reason });
      safeAudit({ ...auditBase(request.pollingId), event: "failure", error: `simulation: ${sim.reason}` });
      return { request, ok: false };
    }
    if (sim.traced) simLines.push(...describeChanges(sim.changes, wallet.address, (asset) => symbolOf(chainId, asset)).map((line) => `call ${index + 1} ${line}`));
    prepared.push(await wallet.prepareCall({ to: call.to, data: call.data, value: call.value, gasLimit: sim.gasEstimate ? (sim.gasEstimate * 12n) / 10n : undefined }));
  }
  const totalFee = prepared.reduce((sum, p) => sum + p.feeWei, 0n);
  if (totalFee > BigInt(policy.policy.feeCapWei) * BigInt(prepared.length)) {
    const request = requests.create({ ...base, reasons: [`fee_above_cap:${formatEther(totalFee)}`], state: "denied" });
    return { request, ok: false };
  }

  const payloadHash = keccak256(concat(prepared.map((p) => p.payloadHash)));
  const request = requests.create({ ...base, reasons: flagged.length ? ["flagged_by_threat_check"] : [], result: options.result });
  safeAudit({ ...auditBase(request.pollingId), event: "agent_request", proposal: { kind: options.kind, summary: options.summary, calls: options.calls.length } });

  const lines = [
    ...(options.intent ? [`Intent (from the agent): ${options.intent}`] : []),
    options.summary,
    ...options.calls.map((call, index) => `call ${index + 1}: ${call.label ? `${call.label} — ` : ""}${decoded[index].summary} [to ${call.to}${call.value > 0n ? `, value ${formatEther(call.value)} ETH` : ""}]`),
    ...simLines,
    check.outflowUsd !== undefined
      ? `Outflow: $${check.outflowUsd.toFixed(2)} (24h window $${check.windowUsd.toFixed(2)} of $${check.limitUsd.toFixed(2)}, ${check.mode} mode)`
      : `Outflow: unpriced (${check.mode} mode)`,
    ...(options.extraLines ?? []),
    ...(batched ? ["Sent as ONE atomic transaction from your smart account (all calls succeed or none do)."] : []),
  ];
  const approval = await askHuman({
    title: options.title,
    lines,
    amount: options.outflows[0] ? formatAmountSafe(options.outflows[0]) : "0",
    symbol: options.outflows[0]?.symbol,
    counterparty: options.calls[options.calls.length - 1]!.to,
    counterpartyLabel: decoded[decoded.length - 1]!.name ?? "contract call",
    chainId,
    networkName: wallet.activeNetwork.name,
    feeEth: formatEther(totalFee),
    simulation: simulationNote,
    payloadHash,
    reasons: request.reasons,
    warnings: request.warnings,
  });
  safeAudit({ ...auditBase(request.pollingId), event: "agent_approval", approval: approval.reason });
  if (!approval.allowed) {
    return { request: requests.update(request.pollingId, { state: "declined", error: approval.details ?? approval.reason }), ok: false };
  }

  // Re-verify the policy at send time (it may have changed while the window was open).
  if (!refreshPolicy()) {
    return { request: requests.update(request.pollingId, { state: "failed", error: "policy became invalid before sending" }), ok: false };
  }
  const hashes: string[] = [];
  for (const [index, call] of sendCalls.entries()) {
    try {
      let tx = prepared[index]!;
      if (call.dependsOnPrevious) {
        // Same target/value/calldata/chain as approved; only gas is re-estimated,
        // capped by the approved limit. Compare the intent hash, not the full
        // approval hash, because the fee data moves between the two prepares.
        const fresh = await wallet.prepareCall({ to: call.to, data: call.data, value: call.value });
        const sameIntent =
          paymentIntentHash(fresh.transactionTo, fresh.transactionValue, fresh.data, fresh.chainId) ===
          paymentIntentHash(tx.transactionTo, tx.transactionValue, tx.data, tx.chainId);
        if (!sameIntent) throw new Error("dependent call changed after approval");
        if (fresh.gasLimit <= tx.gasLimit) tx = fresh;
      }
      const hash = await wallet.sendApproved(tx);
      hashes.push(hash);
      requests.update(request.pollingId, { state: "submitted", txHashes: [...hashes] });
      safeAudit({ ...auditBase(request.pollingId), event: "agent_broadcast", txHash: hash, signedCheck: "match" });
      const receipt = await wallet.waitForReceipt(hash, runtime.config.approvalTimeoutMs);
      if (receipt.status === "reverted") throw new Error(`call ${index + 1} reverted in block ${receipt.blockNumber}`);
      if (receipt.status === "timeout" && index < sendCalls.length - 1) throw new Error(`call ${index + 1} not mined in time; later calls were not sent`);
    } catch (error) {
      safeAudit({ ...auditBase(request.pollingId), event: "failure", error: errorText(error) });
      return { request: requests.update(request.pollingId, { state: "failed", txHashes: hashes, error: errorText(error) }), ok: false };
    }
  }
  if (check.outflowUsd) outflow.record(request.pollingId, check.outflowUsd);
  return {
    request: requests.update(request.pollingId, { state: "confirmed", txHashes: hashes, ...(batched ? { result: { ...(options.result ?? {}), batched: true } } : {}) }),
    ok: true,
  };
}

function formatAmountSafe(item: OutflowItem): string {
  const text = formatUnits(item.amount, item.decimals).replace(/\.0$/, "");
  return /^\d+(?:\.\d{1,18})?$/.test(text) ? text : "0";
}

/** USD value for display (undefined when the token is unpriced). */
export function priceOf(symbol: string): number | undefined {
  const prices = agentPolicy(runtime.policy?.policy).prices;
  return usdValue({ symbol, amount: 10n ** 18n, decimals: 18 }, prices);
}

export function erc20TransferRecipient(data: string): string | undefined {
  try {
    const parsed = ERC20_IFACE.parseTransaction({ data });
    return parsed ? getAddress(parsed.args[parsed.name === "transfer" ? 0 : 1]) : undefined;
  } catch {
    return undefined;
  }
}
