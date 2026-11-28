import { appendAudit, type AuditEntry } from "./audit.ts";
import { loadConfig } from "./config.ts";
import { Ledger } from "./ledger.ts";
import { loadPolicy, PolicyError, type LoadedPolicy } from "./policy.ts";
import { PiSecretPrompt } from "./secret-channel.ts";
import { NormalWallet } from "./wallet.ts";
import { setSecretPrompt, secretPrompt } from "../vault/prompt.ts";
import { VaultService } from "../vault/service.ts";
import { TtySecretPrompt } from "../vault/tty.ts";

export interface Runtime {
  config: ReturnType<typeof loadConfig>;
  ledger: Ledger;
  vault: VaultService;
  wallet?: NormalWallet;
  startupError?: string;
  policy?: LoadedPolicy;
  policyError?: string;
}

const config = loadConfig();
const vault = new VaultService({ walletDir: config.walletDir });
export const runtime: Runtime = { config, ledger: new Ledger(config.ledgerFile), vault };

/**
 * How this process will ask for the wallet password. Pi's masked prompt when
 * Pi is there, otherwise a controlling terminal. A test process installs its
 * own provider before importing this module, and that one is left alone.
 */
if (!secretPrompt()) {
  const pi = new PiSecretPrompt();
  const tty = new TtySecretPrompt();
  setSecretPrompt({
    name: "pi-or-tty",
    available: () => pi.available() || tty.available(),
    ask: async (request) => {
      if (pi.available()) {
        const result = await pi.ask(request);
        // Only a missing channel falls through to the terminal; a cancel or a
        // timeout is the user's answer and must not be asked again elsewhere.
        if (result.ok || result.reason !== "unavailable") return result;
      }
      if (tty.available()) return tty.ask(request);
      return { ok: false, reason: "unavailable", detail: "no masked prompt is reachable" };
    },
  });
}

// The wallet starts locked, and public state is served while locked: the
// selected address is all that is needed to show balances and build drafts.
// No key, phrase or password is read here, or anywhere outside a signature.
try {
  const selected = vault.selectedAccount();
  if (!vault.initialised()) {
    runtime.startupError =
      "Wallet setup required: no encrypted vault yet. Run `pi-wallet init` to create one, or `pi-wallet restore` to restore a recovery phrase.";
  } else if (!selected) {
    runtime.startupError =
      "Wallet setup required: the vault has no selected account. Run `pi-wallet accounts list` to see what it holds.";
  } else {
    runtime.wallet = await NormalWallet.connect(config, vault, selected.address);
  }
} catch (error) {
  runtime.startupError = error instanceof Error ? error.message : String(error);
}

try {
  runtime.policy = loadPolicy(config);
} catch (error) {
  runtime.policyError =
    error instanceof PolicyError ? `${error.code}: ${error.message}` : String(error);
}

export function shortAddress(address: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(address)
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : address;
}

export function maybeMask(address: string | undefined): string | undefined {
  if (!address) return address;
  return runtime.policy?.policy.disclosure.maskAddressesInToolOutput
    ? shortAddress(address)
    : address;
}

export function safeAudit(entry: AuditEntry): void {
  try {
    appendAudit(runtime.config.auditFile, entry);
  } catch (error) {
    console.error(
      `[pi-wallet-mcp] audit write failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Re-read and re-verify the policy. A tampered file clears runtime.policy. */
export function refreshPolicy(): LoadedPolicy | undefined {
  try {
    runtime.policy = loadPolicy(runtime.config);
    runtime.policyError = undefined;
    return runtime.policy;
  } catch (error) {
    runtime.policy = undefined;
    runtime.policyError =
      error instanceof PolicyError ? `${error.code}: ${error.message}` : String(error);
    return undefined;
  }
}

export function auditBase(id: string): Pick<AuditEntry, "ts" | "id" | "policyHash"> {
  return { ts: Date.now(), id, policyHash: runtime.policy?.hash };
}

export function policySummary(): Record<string, unknown> {
  const loaded = runtime.policy;
  if (!loaded) return { available: false, error: runtime.policyError ?? "policy unavailable" };
  const policy = loaded.policy;
  return {
    available: true,
    version: policy.version,
    hash: loaded.hash,
    chains: policy.chains,
    perTxCapWei: policy.perTxCapWei,
    dailyCapWei: policy.dailyCapWei,
    feeCapWei: policy.feeCapWei,
    autoApproveBelowWei: policy.autoApproveBelowWei,
    disclosure: policy.disclosure,
    tokens: policy.tokens.map((token) => ({
      chainId: token.chainId,
      symbol: token.symbol,
      address: maybeMask(token.address),
      decimals: token.decimals,
      maxPerTx: token.maxPerTx,
      maxDaily: token.maxDaily,
    })),
  };
}
