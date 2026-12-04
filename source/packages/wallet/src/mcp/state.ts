import { appendAudit, type AuditEntry } from "./audit.ts";
import { readSelectedAddress } from "./agent/accounts.ts";
import { loadConfig } from "./config.ts";
import { Ledger } from "./ledger.ts";
import { loadPolicy, PolicyError, type LoadedPolicy } from "./policy.ts";
import { keyUnlocker } from "./unlock.ts";
import { NormalWallet } from "./wallet.ts";

export interface Runtime {
    config: ReturnType<typeof loadConfig>;
    ledger: Ledger;
    wallet?: NormalWallet;
    startupError?: string;
    policy?: LoadedPolicy;
    policyError?: string;
}

const config = loadConfig();
export const runtime: Runtime = { config, ledger: new Ledger(config.ledgerFile) };

try {
    // The selected account's public address (wallets.json, else the key file).
    // No key is decrypted here: every signature asks the user for the wallet
    // password they chose (unlock.ts), so the server starts locked.
    const address = readSelectedAddress(config);
    if (!address) {
        runtime.startupError = "No wallet key or account yet. Run `make demo` (or `pi-wallet init`) to create one.";
    } else {
        runtime.wallet = await NormalWallet.connect(
            config,
            { address, unlock: keyUnlocker(config) },
            { deferConfiguredRpc: process.env.WALLET_DEFER_RPC === "1" },
        );
    }
} catch (error) {
    runtime.startupError = error instanceof Error ? error.message : String(error);
}

try {
    runtime.policy = loadPolicy(config);
} catch (error) {
    runtime.policyError = error instanceof PolicyError ? `${error.code}: ${error.message}` : String(error);
}

export function shortAddress(address: string): string {
    return /^0x[0-9a-fA-F]{40}$/.test(address) ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export function maybeMask(address: string | undefined): string | undefined {
    if (!address) return address;
    return runtime.policy?.policy.disclosure.maskAddressesInToolOutput ? shortAddress(address) : address;
}

export function safeAudit(entry: AuditEntry): void {
    try {
        appendAudit(runtime.config.auditFile, entry);
    } catch (error) {
        console.error(`[pi-wallet-mcp] audit write failed: ${error instanceof Error ? error.message : String(error)}`);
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
        runtime.policyError = error instanceof PolicyError ? `${error.code}: ${error.message}` : String(error);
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
