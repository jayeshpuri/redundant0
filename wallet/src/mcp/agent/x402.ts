/**
 * x402 pay-per-request (MetaMask agent skill `x402_pay.py inspect|pay`).
 *
 * Flow: GET the resource -> HTTP 402 with `accepts` -> pick an `exact`
 * EVM requirement on the active chain whose asset is a token in the signed
 * policy -> policy + threat + outflow checks -> ONE approval window -> sign an
 * EIP-3009 TransferWithAuthorization (EIP-712) -> retry ONCE with the
 * `X-PAYMENT` header -> a facilitator settles on-chain. A payment is never
 * retried automatically.
 */
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Contract, Signature, TypedDataEncoder, formatUnits, getAddress, hexlify, isAddress, randomBytes } from "ethers";
import { z } from "zod";

import { auditBase, maybeMask, runtime, safeAudit } from "../state.ts";
import { askHuman, errorText, findToken, outflow, ready, reply, requests, revealInvisible, savedContactAddresses, signerChanged } from "./context.ts";
import { checkAgentPolicy } from "./policy-agent.ts";

/** x402 network names (v1) and CAIP-2 ids. */
const NETWORKS: Record<string, number> = {
  anvil: 31337,
  localhost: 31337,
  ethereum: 1,
  sepolia: 11155111,
  base: 8453,
  "base-sepolia": 84532,
  polygon: 137,
  "polygon-amoy": 80002,
  arbitrum: 42161,
  optimism: 10,
  avalanche: 43114,
  "avalanche-fuji": 43113,
};

export function chainIdForNetwork(network: string): number | undefined {
  const caip = /^eip155:(\d+)$/.exec(network);
  return caip ? Number(caip[1]) : NETWORKS[network];
}

export interface PaymentRequirement {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  resource?: string;
  description?: string;
  mimeType?: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  asset: string;
  extra?: { name?: string; version?: string };
}

const MAX_BODY = 16_384;

/** https anywhere; plain http only to this machine. */
export function urlAllowed(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return undefined;
    if (url.protocol === "https:") return url;
    if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return url;
    return undefined;
  } catch {
    return undefined;
  }
}

async function readBody(response: Response): Promise<string> {
  const text = await response.text();
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}… (truncated)` : text;
}

function parseRequirements(body: string): { x402Version?: number; accepts: PaymentRequirement[]; error?: string } {
  try {
    const parsed = JSON.parse(body) as { x402Version?: number; accepts?: unknown; error?: string };
    const accepts = Array.isArray(parsed.accepts) ? (parsed.accepts as PaymentRequirement[]) : [];
    return { x402Version: parsed.x402Version, accepts, error: parsed.error };
  } catch {
    return { accepts: [] };
  }
}

const DOMAIN_READS = [
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
];

export interface ResolvedDomain {
  domain: { name: string; version: string; chainId: number; verifyingContract: string };
  /** How the domain was confirmed against the token contract, if at all. */
  verifiedBy: "eip712Domain" | "DOMAIN_SEPARATOR" | undefined;
  deny: string[];
  warnings: string[];
}

/**
 * The EIP-712 domain for the token's TransferWithAuthorization. chainId and
 * verifyingContract are always ours (active chain, policy token). Name and
 * version come from the token contract when it exposes them; the seller's
 * `extra` is only a fallback, and it must agree with the chain when both exist.
 */
export async function resolveTokenDomain(
  read: { name?: () => Promise<string>; version?: () => Promise<string>; separator?: () => Promise<string>; eip712Domain?: () => Promise<{ name: string; version: string; chainId: bigint; verifyingContract: string }> },
  token: { address: string; symbol: string },
  chainId: number,
  extra: PaymentRequirement["extra"],
): Promise<ResolvedDomain> {
  const deny: string[] = [];
  const warnings: string[] = [];
  const settle = async <T>(run?: () => Promise<T>) => (run ? run().then((value) => value, () => undefined) : undefined);
  const [onName, onVersion, separator, eip5267] = await Promise.all([settle(read.name), settle(read.version), settle(read.separator), settle(read.eip712Domain)]);
  const chainName = eip5267?.name ?? onName;
  const chainVersion = eip5267?.version ?? onVersion;
  if (extra?.name !== undefined && chainName !== undefined && extra.name !== chainName) deny.push(`x402_domain_name_mismatch:${chainName}`);
  if (extra?.version !== undefined && chainVersion !== undefined && extra.version !== chainVersion) deny.push(`x402_domain_version_mismatch:${chainVersion}`);
  const domain = {
    name: chainName ?? extra?.name ?? token.symbol,
    version: chainVersion ?? extra?.version ?? "2",
    chainId,
    verifyingContract: getAddress(token.address),
  };
  let verifiedBy: ResolvedDomain["verifiedBy"];
  if (eip5267) {
    if (BigInt(eip5267.chainId) !== BigInt(chainId) || getAddress(eip5267.verifyingContract) !== domain.verifyingContract) deny.push("x402_domain_contract_mismatch");
    else verifiedBy = "eip712Domain";
  }
  if (separator !== undefined) {
    if (separator.toLowerCase() !== TypedDataEncoder.hashDomain(domain).toLowerCase()) deny.push("x402_domain_separator_mismatch");
    else verifiedBy = "DOMAIN_SEPARATOR";
  }
  if (!verifiedBy) warnings.push("x402_domain_unverified (token exposes neither eip712Domain nor DOMAIN_SEPARATOR)");
  return { domain, verifiedBy, deny, warnings };
}

function describe(requirement: PaymentRequirement, activeChainId: number) {
  const chainId = chainIdForNetwork(requirement.network);
  const token = chainId ? findToken(chainId, requirement.asset) : undefined;
  const supported =
    requirement.scheme === "exact" && chainId === activeChainId && Boolean(token?.inPolicy) && isAddress(requirement.payTo) && /^\d+$/.test(requirement.maxAmountRequired);
  return {
    scheme: requirement.scheme,
    network: requirement.network,
    chainId,
    asset: token?.symbol ?? requirement.asset,
    amount: token && /^\d+$/.test(requirement.maxAmountRequired) ? formatUnits(BigInt(requirement.maxAmountRequired), token.decimals) : requirement.maxAmountRequired,
    payTo: requirement.payTo,
    description: requirement.description?.slice(0, 200),
    supported,
    whyNot: supported
      ? undefined
      : requirement.scheme !== "exact"
        ? "only the exact scheme is supported"
        : chainId !== activeChainId
          ? `network ${requirement.network} is not the active chain ${activeChainId}`
          : !token?.inPolicy
            ? "asset is not a token in the signed policy"
            : "malformed requirement",
  };
}

export function registerX402Tools(server: McpServer): void {
  server.registerTool(
    "wallet_x402_inspect",
    {
      description:
        "Check whether a URL needs an x402 payment and what it costs (MetaMask x402 `inspect`). Fetches the URL once without paying. https only (http allowed for localhost). Read-only.",
      inputSchema: { url: z.string().url().max(2048), method: z.enum(["GET", "POST"]).default("GET") },
    },
    async ({ url, method }) => {
      const wallet = runtime.wallet;
      const target = urlAllowed(url);
      if (!target) return reply({ error: "URL must be https (or http on localhost) without credentials" }, true);
      try {
        const response = await fetch(target, { method, redirect: "error", signal: AbortSignal.timeout(15_000) });
        const body = await readBody(response);
        if (response.status !== 402) return reply({ paymentRequired: false, status: response.status, body: body.slice(0, 2000) });
        const parsed = parseRequirements(body);
        return reply({
          paymentRequired: true,
          x402Version: parsed.x402Version,
          error: parsed.error,
          accepts: parsed.accepts.map((r) => describe(r, wallet?.chainId ?? 0)),
        });
      } catch (error) {
        return reply({ error: `fetch failed: ${errorText(error)}` }, true);
      }
    },
  );

  server.registerTool(
    "wallet_x402_pay",
    {
      description:
        "Pay for an x402-protected URL and return the response (MetaMask x402 `pay`). Signs an EIP-3009 transfer authorization for the exact price after an approval window, then retries the request once. Counts toward the outflow limit. NEVER call this twice for the same purchase: a failed payment is reported, not retried.",
      inputSchema: {
        url: z.string().url().max(2048),
        method: z.enum(["GET", "POST"]).default("GET"),
        body: z.string().max(16_384).optional().describe("Request body for POST (sent as-is, JSON content type)."),
        maxAmount: z.string().regex(/^\d+(?:\.\d+)?$/).optional().describe("Refuse if the price is above this (in token units)."),
        intent: z.string().max(200).optional(),
      },
    },
    async ({ url, method, body, maxAmount, intent }) => {
      const state = ready();
      if ("error" in state) return reply({ state: "denied", error: state.error }, true);
      const { wallet, policy } = state;
      const target = urlAllowed(url);
      if (!target) return reply({ state: "denied", error: "URL must be https (or http on localhost) without credentials" }, true);
      const init: RequestInit = {
        method,
        redirect: "error",
        headers: body ? { "content-type": "application/json" } : undefined,
        body: method === "POST" ? body : undefined,
      };

      let first: Response;
      try {
        first = await fetch(target, { ...init, signal: AbortSignal.timeout(15_000) });
      } catch (error) {
        return reply({ state: "failed", error: `fetch failed: ${errorText(error)}` }, true);
      }
      const firstBody = await readBody(first);
      if (first.status !== 402) return reply({ paymentRequired: false, status: first.status, body: firstBody });
      const { accepts } = parseRequirements(firstBody);
      const requirement = accepts.find((r) => describe(r, wallet.chainId).supported);
      if (!requirement) {
        return reply({ state: "denied", error: "no payment option this wallet can use", accepts: accepts.map((r) => describe(r, wallet.chainId)) }, true);
      }
      const token = findToken(wallet.chainId, requirement.asset)!;
      const amount = BigInt(requirement.maxAmountRequired);
      const payTo = getAddress(requirement.payTo);
      const human = formatUnits(amount, token.decimals);
      const policyToken = policy.policy.tokens.find((t) => t.chainId === wallet.chainId && t.address.toLowerCase() === token.address.toLowerCase());

      const reasons: string[] = [];
      if (maxAmount && Number(human) > Number(maxAmount)) reasons.push(`price_above_max:${human}>${maxAmount}`);
      if (policyToken && amount > BigInt(policyToken.maxPerTx)) reasons.push(`token_per_tx_cap:${human}`);
      const contract = new Contract(token.address, DOMAIN_READS, wallet.readProvider());
      const resolved = await resolveTokenDomain(
        {
          name: () => contract.name() as Promise<string>,
          version: () => contract.version() as Promise<string>,
          separator: () => contract.DOMAIN_SEPARATOR() as Promise<string>,
          eip712Domain: async () => {
            const r = await contract.eip712Domain();
            return { name: String(r.name), version: String(r.version), chainId: BigInt(r.chainId), verifyingContract: String(r.verifyingContract) };
          },
        },
        token,
        wallet.chainId,
        requirement.extra,
      );
      reasons.push(...resolved.deny);
      // No await between the outflow check and its reservation.
      const check = checkAgentPolicy(policy.policy, {
        chainId: wallet.chainId, targets: [], tokenRecipients: [payTo], tokens: [token.address],
        outflows: [{ symbol: token.symbol, amount, decimals: token.decimals }], savedContacts: savedContactAddresses(),
      }, outflow);
      reasons.push(...check.deny);
      const summary = `Pay ${human} ${token.symbol} for ${target.origin}${target.pathname}`;
      const base = { kind: "x402" as const, chainId: wallet.chainId, account: wallet.address, intent, summary, warnings: [...check.warnings, ...resolved.warnings] };
      if (reasons.length) {
        const request = requests.create({ ...base, reasons, state: "denied" });
        safeAudit({ ...auditBase(request.pollingId), event: "agent_denied", error: reasons.join(",") });
        return reply(request, true);
      }
      const reservation = `x402:${randomUUID()}`;
      outflow.reserve(reservation, check.outflowUsd ?? 0);
      try {

        const now = Math.floor(Date.now() / 1000);
        const authorization = {
          from: wallet.address,
          to: payTo,
          value: amount.toString(),
          validAfter: String(now - 600),
          validBefore: String(now + Math.min(Math.max(requirement.maxTimeoutSeconds ?? 60, 10), 600)),
          nonce: hexlify(randomBytes(32)),
        };
        const domain = resolved.domain;
        const types = {
          TransferWithAuthorization: [
            { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
          ],
        };

        const request = requests.create({ ...base, reasons: [], result: { url: `${target.origin}${target.pathname}`, nonce: authorization.nonce } });
        const approval = await askHuman({
          title: `Pay ${human} ${token.symbol} (x402)`,
          lines: [
            ...(intent ? [`Intent (from the agent): ${intent}`] : []),
            `Resource: ${target.origin}${target.pathname}`,
            ...(requirement.description ? [`Seller says: ${requirement.description.slice(0, 200)}`] : []),
            `Pay to: ${payTo}`,
            `Amount: exactly ${human} ${token.symbol}; the authorization expires at ${new Date(Number(authorization.validBefore) * 1000).toISOString()}`,
            check.outflowUsd !== undefined ? `Outflow: $${check.outflowUsd.toFixed(2)} (24h $${check.windowUsd.toFixed(2)} of $${check.limitUsd.toFixed(2)})` : "Outflow: unpriced",
            "You sign EIP-712 TransferWithAuthorization (EIP-3009), every field:",
            `  domain: name "${revealInvisible(domain.name)}", version "${revealInvisible(domain.version)}", chainId ${domain.chainId}, verifyingContract ${domain.verifyingContract}`,
            `  domain check: ${resolved.verifiedBy ? `matches the token's on-chain ${resolved.verifiedBy}` : "UNVERIFIED (the token does not expose its domain)"}`,
            `  from ${authorization.from} to ${authorization.to} value ${authorization.value} (base units)`,
            `  validAfter ${authorization.validAfter} validBefore ${authorization.validBefore}`,
            `  nonce ${authorization.nonce}`,
            "Not retried automatically if it fails.",
          ],
          amount: human, symbol: token.symbol, counterparty: payTo, counterpartyLabel: target.hostname,
          chainId: wallet.chainId, networkName: wallet.activeNetwork.name,
          payloadHash: TypedDataEncoder.hash(domain, types, authorization), reasons: [], warnings: base.warnings,
        });
        if (!approval.allowed) return reply(requests.update(request.pollingId, { state: "declined", error: approval.details ?? approval.reason }), true);
        const moved = signerChanged(wallet, authorization.from);
        if (moved) return reply(requests.update(request.pollingId, { state: "failed", error: moved }), true);

        const signature = await wallet.signTypedData(domain, types, authorization);
        Signature.from(signature); // throws on a malformed signature before it leaves the process
        const header = Buffer.from(
          JSON.stringify({ x402Version: 1, scheme: "exact", network: requirement.network, payload: { signature, authorization } }),
        ).toString("base64");
        safeAudit({ ...auditBase(request.pollingId), event: "agent_signed", proposal: { kind: "x402", payTo, amount: human, symbol: token.symbol } });

        let second: Response;
        try {
          second = await fetch(target, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), "X-PAYMENT": header }, signal: AbortSignal.timeout(60_000) });
        } catch (error) {
          // The authorization may still be settled until validBefore. Never resend it.
          outflow.record(request.pollingId, check.outflowUsd ?? 0);
          return reply(requests.update(request.pollingId, { state: "failed", error: `paid request failed: ${errorText(error)}; the signed authorization may still settle until it expires` }), true);
        }
        const paidBody = await readBody(second);
        let settlement: Record<string, unknown> | undefined;
        const rawSettlement = second.headers.get("x-payment-response");
        if (rawSettlement) {
          try {
            settlement = JSON.parse(Buffer.from(rawSettlement, "base64").toString("utf8")) as Record<string, unknown>;
          } catch {
            settlement = { unparsed: rawSettlement.slice(0, 200) };
          }
        }
        const txHash = typeof settlement?.transaction === "string" ? settlement.transaction : undefined;
        if (second.ok) {
          outflow.record(request.pollingId, check.outflowUsd ?? 0);
          const updated = requests.update(request.pollingId, {
            state: "confirmed", txHashes: txHash ? [txHash] : [],
            result: { url: `${target.origin}${target.pathname}`, nonce: authorization.nonce, amount: human, symbol: token.symbol, payTo: maybeMask(payTo) },
          });
          return reply({ ...updated, status: second.status, settlement, body: paidBody });
        }
        if (txHash) outflow.record(request.pollingId, check.outflowUsd ?? 0);
        return reply({ ...requests.update(request.pollingId, { state: "failed", txHashes: txHash ? [txHash] : [], error: `server answered ${second.status} after payment` }), status: second.status, settlement, body: paidBody.slice(0, 2000) }, true);
      } finally {
        outflow.release(reservation);
      }
    },
  );
}
