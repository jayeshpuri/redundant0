import { homedir } from "node:os";
import { join } from "node:path";

import { DEFAULT_SEPOLIA_RPC_URL, SEPOLIA_CHAIN_ID } from "../chains.ts";

export type ApprovalMode = "auto" | "window" | "tty";

export interface WalletMcpConfig {
  rpcUrl: string;
  chainId: number;
  walletDir: string;
  networksFile: string;
  policyFile: string;
  policyKeyFile: string;
  ledgerFile: string;
  auditFile: string;
  contactbookFile: string;
  draftTtlMs: number;
  approvalTimeoutMs: number;
  approvalMode: ApprovalMode;
  /** Factory defaults only. Runtime limits come from the signed policy. */
  maxEthPerTx: string;
  maxEthPerDay: string;
  maxFeeEth: string;
  /** In-process shielded signer default chain. */
  shieldedChainId: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WalletMcpConfig {
  const walletDir = env.WALLET_DIR ?? join(homedir(), ".pi", "wallet");
  const approvalTimeoutMs = Number(env.WALLET_APPROVAL_TIMEOUT_MS ?? "120000");
  const draftTtlMs = Number(
    env.WALLET_DRAFT_TTL_MS ?? String(approvalTimeoutMs + 60_000),
  );
  const approvalModeRaw = (env.WALLET_APPROVAL_MODE ?? "auto").toLowerCase();
  const approvalMode: ApprovalMode =
    approvalModeRaw === "window" || approvalModeRaw === "tty" ? approvalModeRaw : "auto";

  return {
    rpcUrl: env.EVM_RPC_URL || DEFAULT_SEPOLIA_RPC_URL,
    chainId: Number(env.EVM_CHAIN_ID ?? String(SEPOLIA_CHAIN_ID)),
    walletDir,
    networksFile: env.WALLET_NETWORKS_FILE ?? join(walletDir, "networks.json"),
    policyFile: env.WALLET_POLICY_FILE ?? join(walletDir, "policy.json"),
    policyKeyFile: env.WALLET_POLICY_KEY_FILE ?? join(walletDir, "policy.key"),
    ledgerFile: env.WALLET_LEDGER_FILE ?? join(walletDir, "ledger.jsonl"),
    auditFile: env.WALLET_AUDIT_FILE ?? join(walletDir, "audit.jsonl"),
    contactbookFile:
      env.CONTACTBOOK_FILE ?? join(homedir(), ".pi", "contactbook", "contacts.json"),
    draftTtlMs,
    approvalTimeoutMs,
    approvalMode,
    maxEthPerTx: env.WALLET_MAX_ETH_PER_TX ?? "1",
    maxEthPerDay: env.WALLET_MAX_ETH_PER_DAY ?? "5",
    maxFeeEth: env.WALLET_MAX_FEE_ETH ?? "0.01",
    shieldedChainId: Number(
      env.WALLET_SIGNER_CHAIN_ID ?? env.EVM_CHAIN_ID ?? "11155111",
    ),
  };
}

/**
 * There is deliberately no `readPrivateKey` here any more, and no key file in
 * the config. Every secret this wallet holds lives in the encrypted vault
 * (`wallet/src/vault/`), is decrypted only for the length of one approved
 * signature, and is reached only through `VaultService`. A raw key in a file
 * or an environment variable can be read by anything that can read the
 * process or the disk, with no human in the loop, which is exactly what the
 * vault exists to prevent.
 */
