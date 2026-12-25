import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface TorSetting {
    enabled: boolean;
    source: "saved" | "environment" | "shielded-default" | "default" | "invalid";
    file: string;
    error?: string;
}

interface TorFile {
    version: 1;
    enabled: boolean;
}

export function torPreferenceFile(env: NodeJS.ProcessEnv = process.env): string {
    const walletDir = env.WALLET_DIR ?? join(homedir(), ".pi", "wallet");
    return env.WALLET_TOR_PREFERENCE_FILE ?? join(walletDir, "tor.json");
}

function readSaved(env: NodeJS.ProcessEnv): boolean | undefined {
    const file = torPreferenceFile(env);
    if (!existsSync(file)) return undefined;
    if (process.platform !== "win32" && (statSync(file).mode & 0o077) !== 0) {
        throw new Error(`${file} is group/world-writable or readable; chmod 600 it`);
    }
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<TorFile>;
    if (value.version !== 1 || typeof value.enabled !== "boolean") {
        throw new Error(`${file} is not a valid Tor preference file`);
    }
    return value.enabled;
}

/** Saved user choice wins; invalid saved state fails closed to Tor-on. */
export function torSetting(env: NodeJS.ProcessEnv = process.env): TorSetting {
    const file = torPreferenceFile(env);
    try {
        const saved = readSaved(env);
        if (saved !== undefined) return { enabled: saved, source: "saved", file };
    } catch (error) {
        return {
            enabled: true,
            source: "invalid",
            file,
            error: error instanceof Error ? error.message : String(error),
        };
    }
    if (env.WALLET_TOR === "1" || env.WALLET_TOR === "0") {
        return { enabled: env.WALLET_TOR === "1", source: "environment", file };
    }
    if (
        env.WALLET_SIGNER_ENABLED === "1" &&
        (env.WALLET_SHIELDED_BACKEND ?? "railgun") !== "mock" &&
        env.WALLET_SIGNER_TOR_BREAKGLASS !== "1"
    ) {
        return { enabled: true, source: "shielded-default", file };
    }
    return { enabled: false, source: "default", file };
}

export function saveTorPreference(enabled: boolean, env: NodeJS.ProcessEnv = process.env): string {
    const file = torPreferenceFile(env);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 1, enabled }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
    return file;
}

/** Apply the persisted choice before network-owning extensions initialize. */
export function applyTorPreferenceToProcess(env: NodeJS.ProcessEnv = process.env): TorSetting {
    const setting = torSetting(env);
    // Only a saved choice (or invalid saved state) overrides launch defaults.
    if (setting.source === "saved" || setting.source === "invalid") {
        env.WALLET_TOR = setting.enabled ? "1" : "0";
    }
    if (setting.enabled) {
        const socks = env.WALLET_TOR_SOCKS?.trim() || env.WALLET_SIGNER_TOR_SOCKS?.trim() || "127.0.0.1:9050";
        env.SANDBOX_TOR_SOCKS_ENDPOINT ??= `tor://${socks}`;
    } else {
        delete env.SANDBOX_TOR_SOCKS_ENDPOINT;
    }
    return setting;
}
