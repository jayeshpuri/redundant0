import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { parseEther } from "ethers";
import { dirname } from "node:path";

import { canonicalJson, hmacSha256Hex, safeEqualHex, sha256Hex } from "./canonical.ts";
import { isKnownChain, tokensForChain } from "./catalogs.ts";
import type { WalletMcpConfig } from "./config.ts";
import { loadNetworks } from "./networks.ts";
import { PolicySchema, type Policy } from "./policy.schema.ts";

export interface LoadedPolicy {
    policy: Policy;
    /** SHA-256 of the canonical policy body; recorded in every audit entry. */
    hash: string;
    mac: string;
    path: string;
}

export type PolicyErrorCode =
    | "policy_missing"
    | "policy_unreadable"
    | "policy_schema"
    | "policy_key_missing"
    | "policy_mac"
    | "policy_exists"
    | "policy_known_chain_required"
    | "policy_unknown_chain";

export class PolicyError extends Error {
    readonly code: PolicyErrorCode;

    constructor(code: PolicyErrorCode, message: string) {
        super(message);
        this.name = "PolicyError";
        this.code = code;
    }
}

export function policyHash(policy: Policy): string {
    return sha256Hex(canonicalJson(policy));
}

export function loadPolicy(config: WalletMcpConfig): LoadedPolicy {
    if (!existsSync(config.policyFile)) {
        throw new PolicyError(
            "policy_missing",
            `No signed policy at ${config.policyFile}. Run packages/wallet/scripts/mcp/init-policy.ts.`,
        );
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(config.policyFile, "utf8"));
    } catch (error) {
        throw new PolicyError(
            "policy_unreadable",
            `Cannot parse ${config.policyFile}: ${error instanceof Error ? error.message : String(error)}`,
        );
    }

    if (!isRecord(parsed) || typeof parsed.mac !== "string" || !isRecord(parsed.policy)) {
        throw new PolicyError("policy_schema", "Policy file must contain { policy, mac }");
    }

    const result = PolicySchema.safeParse(parsed.policy);
    if (!result.success) {
        throw new PolicyError(
            "policy_schema",
            `Policy schema rejected: ${result.error.issues
                .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
                .join("; ")}`,
        );
    }

    // Chain gate: every chain in the policy must be a known network OR one the
    // user explicitly configured in networks.json (custom networks are
    // addable from /networks). Anything else - a typo, a planted chain -
    // fails closed.
    const configured = new Set(loadNetworks(config).networks.map((network) => network.chainId));
    const unknownChains = [
        ...result.data.chains,
        ...result.data.tokens.map((token) => token.chainId),
        ...(result.data.agent?.venues ?? []).map((venue) => venue.chainId),
        ...(result.data.agent?.delegation ? [result.data.agent.delegation.chainId] : []),
    ].filter((chainId) => !isKnownChain(chainId) && !configured.has(chainId));
    if (unknownChains.length) {
        throw new PolicyError(
            "policy_unknown_chain",
            `Policy allows non-known chain(s) ${[...new Set(unknownChains)].join(", ")}; this wallet only uses known networks and chains explicitly configured in networks.json.`,
        );
    }

    if (!existsSync(config.policyKeyFile)) {
        throw new PolicyError(
            "policy_key_missing",
            `No policy key at ${config.policyKeyFile}; cannot verify the policy.`,
        );
    }
    const key = readKey(config);
    const expected = hmacSha256Hex(key, canonicalJson(result.data));
    if (!safeEqualHex(expected, parsed.mac)) {
        throw new PolicyError("policy_mac", "Policy MAC does not match; refusing every payment.");
    }

    return {
        policy: result.data,
        hash: sha256Hex(canonicalJson(result.data)),
        mac: parsed.mac,
        path: config.policyFile,
    };
}

export function savePolicy(config: WalletMcpConfig, policy: Policy): LoadedPolicy {
    const result = PolicySchema.safeParse(policy);
    if (!result.success) {
        throw new PolicyError(
            "policy_schema",
            `Refusing to save an invalid policy: ${result.error.issues
                .map((issue) => issue.path.join("."))
                .join(", ")}`,
        );
    }

    const key = ensurePolicyKey(config);
    const body = canonicalJson(result.data);
    const mac = hmacSha256Hex(key, body);
    const wrapper = `${JSON.stringify({ mac, policy: result.data }, null, 2)}\n`;

    mkdirSync(config.walletDir, { recursive: true, mode: 0o700 });
    writeAtomic(config.policyFile, wrapper);
    return {
        policy: result.data,
        hash: sha256Hex(body),
        mac,
        path: config.policyFile,
    };
}

export interface InitPolicyOptions {
    force?: boolean;
    policy?: Partial<Policy>;
}

export function initPolicy(config: WalletMcpConfig, options: InitPolicyOptions = {}): LoadedPolicy {
    if (existsSync(config.policyFile) && !options.force) {
        throw new PolicyError("policy_exists", `${config.policyFile} already exists; pass --force to replace it.`);
    }

    const configuredChains = [...new Set(loadNetworks(config).networks.map((network) => network.chainId))];
    // The default policy follows networks.json exactly: known chains and the
    // custom networks the user deliberately added.
    const chains = configuredChains;
    if (chains.length === 0) {
        throw new PolicyError(
            "policy_known_chain_required",
            `No network in ${config.networksFile}; add one (via /networks or by editing the file) before creating a default policy.`,
        );
    }
    const defaults: Policy = {
        version: 1,
        chains,
        perTxCapWei: parseEther(config.maxEthPerTx).toString(),
        dailyCapWei: parseEther(config.maxEthPerDay).toString(),
        feeCapWei: parseEther(config.maxFeeEth).toString(),
        // Common tokens are present but disabled (zero caps) until the user raises
        // the caps and re-signs the policy.
        tokens: chains.flatMap((chainId) =>
            tokensForChain(chainId).map((token) => ({
                chainId,
                address: token.address,
                symbol: token.symbol,
                decimals: token.decimals,
                maxPerTx: "0",
                maxDaily: "0",
            })),
        ),
        autoApproveBelowWei: "0",
        sessions: [],
        disclosure: {
            showBalanceToModel: true,
            showHistoryToModel: false,
            maskAddressesInToolOutput: false,
            fetchAvatars: false,
        },
    };

    return savePolicy(config, { ...defaults, ...options.policy });
}

function readKey(config: WalletMcpConfig): Buffer {
    const value = readFileSync(config.policyKeyFile, "utf8").trim();
    if (!/^[0-9a-f]{64}$/i.test(value)) {
        throw new PolicyError(
            "policy_key_missing",
            `${config.policyKeyFile} must contain 32 bytes of hex (64 characters).`,
        );
    }
    return Buffer.from(value, "hex");
}

function ensurePolicyKey(config: WalletMcpConfig): Buffer {
    if (existsSync(config.policyKeyFile)) return readKey(config);
    mkdirSync(config.walletDir, { recursive: true, mode: 0o700 });
    const key = randomBytes(32);
    writeAtomic(config.policyKeyFile, `${key.toString("hex")}\n`);
    return key;
}

function writeAtomic(file: string, contents: string): void {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temp, contents, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
    chmodSync(file, 0o600);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
