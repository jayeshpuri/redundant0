/**
 * EIP-7702 smart account + MetaMask Delegation Framework tools
 * (Smart Accounts Kit / ERC-7715 "Advanced Permissions" semantics).
 *
 *   wallet_smart_account_status    is this EOA delegated, to what, is the framework configured
 *   wallet_smart_account_upgrade   7702-delegate the EOA to EIP7702StatelessDeleGator (or reset)
 *   wallet_delegation_create       sign a delegation with caveats (spend caps, periods, targets, expiry)
 *   wallet_delegations             list delegations this wallet signed, with on-chain revocation state
 *   wallet_delegation_revoke       DelegationManager.disableDelegation
 *   wallet_delegation_redeem       act as the DELEGATE: redeemDelegations (the delegator's caveats
 *                                  are enforced on-chain; this wallet pays the gas: the "gasless for
 *                                  the delegator" relayer pattern)
 *
 * The framework addresses come from the signed policy (`agent.delegation`).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Contract, TypedDataEncoder, ZeroAddress, formatEther, formatUnits, getAddress, isHexString, parseEther, parseUnits } from "ethers";
import { z } from "zod";

import { auditBase, maybeMask, runtime, safeAudit } from "../state.ts";
import { setCodeApprovalHash } from "../wallet.ts";
import { askHuman, errorText, executeCalls, findToken, priceOf, ready, reply, requests, savedContactAddresses } from "./context.ts";
import { decodeCalldata } from "./decode.ts";
import {
  DELEGATION_MANAGER,
  DELEGATION_TYPES,
  caveatsFor,
  delegationDomain,
  delegationMessage,
  disableCalldata,
  encodePermissionContext,
  newDelegation,
  parseDelegation,
  redeemCalldata,
  serializeDelegation,
  type Delegation,
  type PermissionSpec,
} from "./delegation.ts";
import { agentPolicy } from "./policy-agent.ts";

/**
 * A confirmed 7702 receipt and the account's `getCode` can be read from
 * different views for a moment. Poll briefly before declaring the upgrade
 * failed.
 */
async function delegatedToAfter(
  wallet: NonNullable<typeof runtime.wallet>,
  target: string,
  timeoutMs = 5_000,
): Promise<string | undefined> {
  const deadline = Date.now() + timeoutMs;
  let now = await wallet.delegatedImplementation();
  while ((now ?? ZeroAddress) !== target && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    now = await wallet.delegatedImplementation();
  }
  return now;
}

interface StoredDelegation {
  hash: string;
  chainId: number;
  createdAt: number;
  summary: string;
  delegation: ReturnType<typeof serializeDelegation>;
}

function storeFile(): string {
  return process.env.WALLET_DELEGATIONS_FILE ?? join(runtime.config.walletDir, "delegations.jsonl");
}

function loadDelegations(): StoredDelegation[] {
  const file = storeFile();
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line) as StoredDelegation];
    } catch {
      return [];
    }
  });
}

function saveDelegation(entry: StoredDelegation) {
  const file = storeFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

export function delegationHash(d: Delegation): string {
  return TypedDataEncoder.from(DELEGATION_TYPES).hashStruct("Delegation", delegationMessage(d));
}

function framework() {
  const state = ready();
  if ("error" in state) return { error: state.error } as const;
  const cfg = agentPolicy(state.policy.policy).delegation;
  if (!cfg || cfg.chainId !== state.wallet.chainId) {
    return { error: `no Delegation Framework for chain ${state.wallet.chainId} in the signed policy (agent.delegation)` } as const;
  }
  return { ...state, cfg } as const;
}

const PermissionInput = z.object({
  type: z.enum(["native-token-allowance", "native-token-periodic", "erc20-token-allowance", "erc20-token-periodic"]),
  amount: z.string().regex(/^\d+(?:\.\d+)?$/).describe("Cap in token units (total for *-allowance, per period for *-periodic)."),
  token: z.string().max(42).optional().describe("ERC-20 symbol or address (erc20-* types)."),
  periodHours: z.number().positive().max(24 * 366).optional().describe("Period length for *-periodic, default 24."),
});

export function registerSmartAccountTools(server: McpServer): void {
  server.registerTool(
    "wallet_smart_account_status",
    {
      description: "Whether the active account is an EIP-7702 smart account (and delegated to the signed EIP7702StatelessDeleGator), plus the configured Delegation Framework. Read-only.",
      inputSchema: {},
    },
    async () => {
      const wallet = runtime.wallet;
      if (!wallet?.connected) return reply({ error: runtime.startupError ?? wallet?.error }, true);
      const cfg = agentPolicy(runtime.policy?.policy).delegation;
      const implementation = await wallet.delegatedImplementation();
      return reply({
        account: wallet.address,
        delegatedTo: implementation ?? null,
        smartAccount: Boolean(implementation && cfg && implementation === getAddress(cfg.statelessDeleGator)),
        framework: cfg && cfg.chainId === wallet.chainId
          ? { delegationManager: cfg.delegationManager, statelessDeleGator: cfg.statelessDeleGator, enforcers: Object.keys(cfg.enforcers) }
          : null,
        enables: ["atomic batches (approve + action in one tx)", "delegations with on-chain spending caps"],
      });
    },
  );

  server.registerTool(
    "wallet_smart_account_upgrade",
    {
      description:
        "EIP-7702: turn the active EOA into a smart account by delegating its code to the signed EIP7702StatelessDeleGator (same address, same key), or `reset` to remove it. Enables atomic batching and delegations. Opens an approval window. Only when the user asks.",
      inputSchema: { action: z.enum(["upgrade", "reset"]).default("upgrade"), intent: z.string().max(200).optional() },
    },
    async ({ action, intent }) => {
      const fw = framework();
      if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
      const { wallet, cfg } = fw;
      const target = action === "upgrade" ? getAddress(cfg.statelessDeleGator) : ZeroAddress;
      const current = await wallet.delegatedImplementation();
      if ((current ?? ZeroAddress) === target) return reply({ state: "applied", note: action === "upgrade" ? "already a smart account" : "already a plain EOA" });
      const request = requests.create({
        kind: "smart_account", chainId: wallet.chainId, account: wallet.address, intent,
        summary: action === "upgrade" ? `Upgrade ${wallet.address} to an EIP-7702 smart account` : `Remove smart-account code from ${wallet.address}`,
        reasons: ["account_code_change_requires_approval"], warnings: [],
      });
      const approvedHash = setCodeApprovalHash(wallet.address, target, wallet.chainId);
      const approval = await askHuman({
        title: action === "upgrade" ? "Upgrade to a smart account (EIP-7702)" : "Remove smart-account code",
        lines: [
          request.summary,
          action === "upgrade" ? `Code: MetaMask EIP7702StatelessDeleGator at ${target} (from your signed policy)` : "Your account becomes a plain EOA again.",
          "Your address and key stay the same. Delegations you signed only work while upgraded.",
        ],
        counterparty: target, counterpartyLabel: action === "upgrade" ? "EIP7702StatelessDeleGator" : "reset",
        chainId: wallet.chainId, networkName: wallet.activeNetwork.name, payloadHash: approvedHash,
        reasons: request.reasons, warnings: [],
      });
      if (!approval.allowed) return reply(requests.update(request.pollingId, { state: "declined", error: approval.reason }), true);
      try {
        const hash = await wallet.setCode(target, approvedHash);
        requests.update(request.pollingId, { state: "submitted", txHashes: [hash] });
        const receipt = await wallet.waitForReceipt(hash, runtime.config.approvalTimeoutMs);
        if (receipt.status !== "confirmed") throw new Error(`upgrade transaction ${receipt.status}`);
        const now = await delegatedToAfter(wallet, target);
        if ((now ?? ZeroAddress) !== target) throw new Error(`account code is ${now ?? "empty"} after the ${action}`);
        safeAudit({ ...auditBase(request.pollingId), event: "account_change", proposal: { action: `7702_${action}`, implementation: target }, txHash: hash });
        return reply(requests.update(request.pollingId, { state: "confirmed", result: { delegatedTo: now ?? null } }));
      } catch (error) {
        return reply(requests.update(request.pollingId, { state: "failed", error: errorText(error) }), true);
      }
    },
  );

  server.registerTool(
    "wallet_delegation_create",
    {
      description:
        "Sign a delegation that lets another account (e.g. a sub-agent) spend from this smart account within on-chain caveats (MetaMask Advanced Permissions / ERC-7715 types): native or ERC-20, total allowance or per-period, optional allowed targets/methods, expiry and call limit. Needs a smart account (wallet_smart_account_upgrade). Opens an approval window. Returns the signed delegation to hand to the delegate.",
      inputSchema: {
        delegate: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
        permission: PermissionInput,
        allowedTargets: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).max(10).optional(),
        allowedMethods: z.array(z.string().max(120)).max(10).optional().describe("Selectors (0x12345678) or signatures like 'transfer(address,uint256)'."),
        expiresInHours: z.number().positive().max(24 * 366).optional(),
        maxCalls: z.number().int().positive().max(1_000_000).optional(),
        intent: z.string().max(200).optional(),
      },
    },
    async ({ delegate, permission, allowedTargets, allowedMethods, expiresInHours, maxCalls, intent }) => {
      const fw = framework();
      if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
      const { wallet, policy, cfg } = fw;
      if ((await wallet.delegatedImplementation()) !== getAddress(cfg.statelessDeleGator)) {
        return reply({ state: "denied", error: "this account is not a smart account yet; run wallet_smart_account_upgrade first" }, true);
      }
      const agent = agentPolicy(policy.policy);
      const native = permission.type.startsWith("native");
      const token = native ? undefined : findToken(wallet.chainId, permission.token ?? "");
      if (!native && !token) return reply({ state: "denied", error: `unknown token "${permission.token ?? ""}"` }, true);
      const symbol = native ? wallet.activeNetwork.nativeSymbol : token!.symbol;
      const decimals = native ? 18 : token!.decimals;
      let amount: bigint;
      try {
        amount = native ? parseEther(permission.amount) : parseUnits(permission.amount, decimals);
      } catch {
        return reply({ state: "denied", error: `amount has more than ${decimals} decimals` }, true);
      }
      // Periods and expiry use chain time: the enforcers compare against block.timestamp.
      const chainNow = Number((await wallet.readProvider().getBlock("latest"))?.timestamp ?? Math.floor(Date.now() / 1000));
      const spec: PermissionSpec = {
        type: permission.type, amount, token: token?.address,
        periodSeconds: Math.round((permission.periodHours ?? 24) * 3600),
        startTimestamp: chainNow,
        allowedTargets, allowedMethods,
        validUntil: expiresInHours ? Math.floor(chainNow + expiresInHours * 3600) : undefined,
        maxCalls,
      };
      let caveats;
      try {
        caveats = caveatsFor(spec, cfg, chainNow);
      } catch (error) {
        return reply({ state: "denied", error: errorText(error) }, true);
      }

      // Guard mode: the delegate must be allowlisted and the grant must fit the outflow budget.
      const findings: string[] = [];
      const known = new Set([...agent.allowlists.addresses, ...savedContactAddresses()].map((a) => a.toLowerCase()));
      if (!known.has(delegate.toLowerCase())) findings.push(`delegate_not_allowlisted:${delegate}`);
      const price = priceOf(symbol);
      const usd = price === undefined ? undefined : Number(formatUnits(amount, decimals)) * price;
      if (usd === undefined) findings.push(`unpriced_grant:${symbol}`);
      else if (usd > Number(agent.outflow.limitUsd)) findings.push(`grant_above_outflow_limit:${usd.toFixed(2)}>${agent.outflow.limitUsd}USD`);
      if (!expiresInHours && permission.type.endsWith("allowance")) findings.push("no_expiry");
      const deny = agent.mode === "guard" ? findings.filter((f) => f !== "no_expiry") : [];
      const warnings = agent.mode === "beast" ? findings : findings.filter((f) => f === "no_expiry");

      const periodText = permission.type.endsWith("periodic") ? ` per ${permission.periodHours ?? 24}h` : " in total";
      const summary = `Let ${delegate} spend up to ${permission.amount} ${symbol}${periodText} from ${wallet.address}`;
      if (deny.length) {
        const request = requests.create({ kind: "delegation", chainId: wallet.chainId, account: wallet.address, intent, summary, reasons: deny, warnings, state: "denied" });
        return reply(request, true);
      }
      const delegation = newDelegation(wallet.address, delegate, caveats);
      const domain = delegationDomain(wallet.chainId, cfg.delegationManager);
      const hash = delegationHash(delegation);
      const request = requests.create({ kind: "delegation", chainId: wallet.chainId, account: wallet.address, intent, summary, reasons: ["delegation_grants_spending"], warnings });
      const approval = await askHuman({
        title: "Grant a spending permission (delegation)",
        lines: [
          ...(intent ? [`Intent (from the agent): ${intent}`] : []),
          summary,
          ...(allowedTargets?.length ? [`Only to: ${allowedTargets.join(", ")}`] : []),
          ...(allowedMethods?.length ? [`Only functions: ${allowedMethods.join(", ")}`] : []),
          expiresInHours ? `Expires: ${new Date(Date.now() + expiresInHours * 3600_000).toISOString()}` : "Expires: never (revoke with wallet_delegation_revoke)",
          ...(maxCalls ? [`At most ${maxCalls} redemption(s)`] : []),
          usd !== undefined ? `Worth up to $${usd.toFixed(2)}${periodText}` : "Unpriced",
          "Enforced on-chain by MetaMask caveat enforcers; you can revoke it at any time.",
        ],
        amount: permission.amount, symbol, counterparty: delegate, counterpartyLabel: "delegate",
        chainId: wallet.chainId, networkName: wallet.activeNetwork.name,
        payloadHash: TypedDataEncoder.hash(domain, DELEGATION_TYPES, delegationMessage(delegation)),
        reasons: request.reasons, warnings,
      });
      if (!approval.allowed) return reply(requests.update(request.pollingId, { state: "declined", error: approval.reason }), true);
      delegation.signature = await wallet.signTypedData(domain, DELEGATION_TYPES, delegationMessage(delegation));
      saveDelegation({ hash, chainId: wallet.chainId, createdAt: Date.now(), summary, delegation: serializeDelegation(delegation) });
      safeAudit({ ...auditBase(request.pollingId), event: "agent_signed", proposal: { kind: "delegation", delegate, hash, type: permission.type } });
      return reply({
        ...requests.update(request.pollingId, { state: "signed", result: { delegationHash: hash, delegate } }),
        delegationHash: hash,
        delegation: serializeDelegation(delegation),
        permissionContext: encodePermissionContext([delegation]),
        delegationManager: cfg.delegationManager,
        howToUse: "The delegate calls DelegationManager.redeemDelegations([permissionContext], [singleMode], [packed(target, value, callData)]), e.g. with wallet_delegation_redeem.",
      });
    },
  );

  server.registerTool(
    "wallet_delegations",
    { description: "Delegations this wallet signed, with their caveats and whether they are revoked on-chain. Read-only.", inputSchema: {} },
    async () => {
      const fw = framework();
      if ("error" in fw) return reply({ error: fw.error }, true);
      const manager = new Contract(fw.cfg.delegationManager, DELEGATION_MANAGER, fw.wallet.readProvider());
      const out = [];
      for (const entry of loadDelegations().filter((d) => d.chainId === fw.wallet.chainId)) {
        const disabled = (await manager.disabledDelegations(entry.hash).catch(() => undefined)) as boolean | undefined;
        out.push({ hash: entry.hash, summary: entry.summary, delegate: maybeMask(entry.delegation.delegate), createdAt: new Date(entry.createdAt).toISOString(), revoked: disabled ?? null });
      }
      return reply({ delegations: out });
    },
  );

  server.registerTool(
    "wallet_delegation_revoke",
    {
      description: "Revoke a delegation this wallet signed (DelegationManager.disableDelegation). Opens an approval window.",
      inputSchema: { hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/), intent: z.string().max(200).optional() },
    },
    async ({ hash, intent }) => {
      const fw = framework();
      if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
      const entry = loadDelegations().find((d) => d.hash.toLowerCase() === hash.toLowerCase());
      if (!entry) return reply({ state: "denied", error: "unknown delegation hash (see wallet_delegations)" }, true);
      const delegation = parseDelegation(entry.delegation);
      if (delegation.delegator !== fw.wallet.address) return reply({ state: "denied", error: "only the delegator account can revoke it; switch accounts first" }, true);
      const result = await executeCalls({
        kind: "delegation",
        title: "Revoke a delegation",
        intent,
        summary: `Revoke: ${entry.summary}`,
        calls: [{ to: getAddress(fw.cfg.delegationManager), value: 0n, data: disableCalldata(delegation), label: "disableDelegation" }],
        outflows: [],
      });
      return reply(result.request, !result.ok);
    },
  );

  server.registerTool(
    "wallet_delegation_redeem",
    {
      description:
        "Use a delegation granted TO this wallet: call a target as the delegator, within the delegator's on-chain caveats (DelegationManager.redeemDelegations). This wallet pays the gas. Opens an approval window.",
      inputSchema: {
        delegation: z.string().min(2).max(32_768).describe("The signed delegation JSON from wallet_delegation_create."),
        to: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
        value: z.string().regex(/^\d+(?:\.\d{1,18})?$/).default("0").describe("Native value in ETH units sent from the delegator."),
        data: z.string().max(65_536).default("0x"),
        intent: z.string().max(200).optional(),
      },
    },
    async ({ delegation: raw, to, value, data, intent }) => {
      const fw = framework();
      if ("error" in fw) return reply({ state: "denied", error: fw.error }, true);
      let delegation: Delegation;
      try {
        delegation = parseDelegation(JSON.parse(raw));
      } catch (error) {
        return reply({ state: "denied", error: `malformed delegation: ${errorText(error)}` }, true);
      }
      if (delegation.delegate !== fw.wallet.address) return reply({ state: "denied", error: `this delegation is for ${delegation.delegate}, not the active account` }, true);
      if (!isHexString(data)) return reply({ state: "denied", error: "data must be 0x hex" }, true);
      const wei = parseEther(value);
      const inner = decodeCalldata(data);
      const result = await executeCalls({
        kind: "delegation",
        title: "Use a delegation",
        intent,
        summary: `As delegate of ${delegation.delegator}: ${inner.summary} [to ${getAddress(to)}${wei > 0n ? `, ${formatEther(wei)} ETH` : ""}]`,
        calls: [{ to: getAddress(fw.cfg.delegationManager), value: 0n, data: redeemCalldata([delegation], to, wei, data), label: "redeemDelegations" }],
        outflows: [], // funds leave the delegator, capped by its caveats on-chain
        extraLines: [`Funds come from ${delegation.delegator}; its caveats are checked on-chain and revert the call if exceeded.`],
      });
      return reply(result.request, !result.ok);
    },
  );
}
